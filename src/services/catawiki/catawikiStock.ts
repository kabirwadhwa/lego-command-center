/**
 * What Catawiki sales do to our stock.
 *
 * A set leaves our company stock as soon as its auction is won, and comes back when the buyer
 * never pays or the sale is cancelled. Every object remembers what it did, so uploading a file
 * twice changes nothing. Units the Google Sheet already took off through a lot are left alone,
 * and used sets never lower the stock of sealed ones.
 *
 * A large change, such as the first upload, waits until a person approves the list.
 */

import { MarketplaceType, Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { settlePlacements } from "@/services/locationService";
import {
  LIVE_CHANGE,
  StockProblem,
  canonicalAccount,
  checkStockDiscrepancies,
  lockStockSources,
  lockedQuantity,
  markLiveChange,
  moveCompanyStock,
} from "@/services/marketplace/shopifyStock";
import { isSold, matchSets } from "./ordersFile";

type Tx = Prisma.TransactionClient;

/** More units than this in one go need a person's approval. */
export const APPROVAL_UNITS = 25;
/** Shopify changes are followed since this release; earlier hand edits there were never applied to our stock. */
const LIVE_SINCE = new Date("2026-12-27T01:12:31Z");
/** How long before that a sale can be and still explain a hand edit on Shopify. */
const RECENT_MS = 7 * 24 * 3600_000;
/** A Shopify order is known a minute after its stock change: wait before calling a change a hand edit. */
const SETTLE_MS = 10 * 60_000;

type Units = Record<string, number>;

/** Stored on CatawikiObject.stock. All units are per product variant. */
interface Effect {
  sets: string; // what was sold, to notice when a person corrects the set
  want: Units; // units to take off, without those the sheet already took
  took: Units; // units really taken off
  shop: Units; // units somebody already took off on Shopify by hand
}

export interface PlanLine {
  productVariantId: string;
  setNumber: string;
  name: string;
  sold: number;
  stock: number;
  change: number;
  short: number;
}

export interface StockResult {
  /** Units that left or came back. */
  moved: number;
  /** Units waiting for approval; nothing was changed. */
  waiting: number;
  /** Units that were sold while the tool had none left. */
  short: number;
}

/** Sold and not returned. A parcel lost in the mail does not come back either. */
const gone = (o: { status: string; cancellationReason: string | null }) =>
  isSold(o.status) || o.status === "WAITING_PAYMENT" || (o.status === "CANCELLED" && /lost in mail/i.test(o.cancellationReason ?? ""));

const add = (u: Units, id: string, n: number) => {
  if (n !== 0) u[id] = (u[id] ?? 0) + n;
};
const total = (u: Units) => Object.values(u).reduce((a, n) => a + n, 0);

async function plan(tx: Tx) {
  const [objects, products, sheetSales, company] = await Promise.all([
    tx.catawikiObject.findMany({ orderBy: [{ auctionEnd: "asc" }, { objectNumber: "asc" }] }),
    tx.product.findMany({ select: { setNumber: true, name: true, variants: { select: { id: true, condition: true } } } }),
    tx.sale.findMany({
      where: { externalOrderId: { startsWith: "SHEET:" }, duplicateOf: { startsWith: "CW:" } },
      select: { duplicateOf: true, items: { select: { productVariantId: true, quantity: true, unitCostAtSale: true } } },
    }),
    canonicalAccount(tx, "COMPANY", "Vervliet Enterprises"),
  ]);
  const bySet = new Map(products.filter((p) => p.variants.length).map((p) => [p.setNumber.replace(/-1$/, ""), p]));
  const info = new Map(products.flatMap((p) => p.variants.map((v) => [v.id, p] as const)));
  const inSheet = new Map(sheetSales.map((s) => [s.duplicateOf!.slice(3), s.items]));

  const stock = new Map<string, number>();
  for (const b of await tx.inventoryBalance.findMany({ where: { inventoryAccountId: company.id } })) stock.set(b.productVariantId, b.quantity);
  const before = new Map(stock);
  const move = (id: string, n: number) => stock.set(id, (stock.get(id) ?? 0) + n);

  const read = objects.map((o) => {
    const { title, units, found } = matchSets(o, bySet);
    const lines = found.flatMap((p) => {
      const used = title.condition === "USED";
      const v = used
        ? p.variants.find((x) => x.condition.startsWith("USED"))
        : (p.variants.find((x) => x.condition === "NEW_SEALED") ?? p.variants.find((x) => !x.condition.startsWith("USED")));
      return v ? [{ id: v.id, all: p.variants.map((x) => x.id) }] : [];
    });
    const sets = gone(o) ? lines.map((l) => `${l.id}:${units}`).join(",") : "";
    return { o, lines, units, sets, old: o.stock as unknown as Effect | null };
  });

  const updates = new Map<string, Effect | null>();
  const current = (r: (typeof read)[number]) => (updates.has(r.o.objectNumber) ? updates.get(r.o.objectNumber)! : r.old);

  // 1. Sales that fell through, or whose set was corrected: put back what they took.
  for (const r of read) {
    if (!r.old || r.old.sets === r.sets) continue;
    for (const [id, n] of Object.entries(r.old.took)) if (info.has(id)) move(id, n);
    updates.set(r.o.objectNumber, null);
  }

  // 2. New sales.
  const sold: Units = {};
  const shorts: Units = {};
  for (const r of read) {
    if (!r.sets || current(r)) continue;
    const e: Effect = { sets: r.sets, want: {}, took: {}, shop: {} };
    for (const l of r.lines) {
      // Only a sheet sale with a known lot, and so a cost, lowered the sheet's own number.
      const bySheet = (inSheet.get(r.o.objectNumber) ?? [])
        .filter((i) => l.all.includes(i.productVariantId) && i.unitCostAtSale !== null)
        .reduce((a, i) => a + i.quantity, 0);
      const want = Math.max(0, r.units - bySheet);
      const took = Math.min(want, Math.max(0, stock.get(l.id) ?? 0));
      add(e.want, l.id, want);
      add(e.took, l.id, took);
      add(sold, l.id, want);
      add(shorts, l.id, want - took);
      move(l.id, -took);
    }
    updates.set(r.o.objectNumber, e);
  }

  // 3. Somebody may lower Shopify by hand for a set that sold on Catawiki. That already lowered
  //    our stock, so the same unit must not count twice, whichever of the two came first.
  const recent = read.filter((r) => r.o.auctionEnd.getTime() >= LIVE_SINCE.getTime() - RECENT_MS && total(current(r)?.took ?? {}) > 0);
  const ids = [...new Set(recent.flatMap((r) => Object.keys(current(r)!.took)))];
  if (ids.length) {
    const byHand = new Map<string, number>();
    const count = (id: string, n: number) => byHand.set(id, (byHand.get(id) ?? 0) + n);
    for (const t of await tx.inventoryTransaction.groupBy({
      by: ["productVariantId"],
      where: {
        productVariantId: { in: ids },
        channel: MarketplaceType.SHOPIFY,
        quantity: { lt: 0 },
        notes: { startsWith: LIVE_CHANGE },
        createdAt: { gte: LIVE_SINCE, lt: new Date(Date.now() - SETTLE_MS) },
      },
      _sum: { quantity: true },
    })) count(t.productVariantId, -(t._sum.quantity ?? 0));
    for (const i of await tx.saleItem.groupBy({
      by: ["productVariantId"],
      where: { productVariantId: { in: ids }, sale: { marketplaceId: MarketplaceType.SHOPIFY, externalOrderId: { startsWith: "gid://" }, saleDate: { gte: LIVE_SINCE } } },
      _sum: { quantity: true },
    })) count(i.productVariantId, -(i._sum.quantity ?? 0));
    for (const r of read) for (const [id, n] of Object.entries(current(r)?.shop ?? {})) count(id, -n);
    for (const r of recent) {
      const e = structuredClone(current(r)!);
      for (const [id, took] of Object.entries(e.took)) {
        const n = Math.min(took, Math.max(0, byHand.get(id) ?? 0));
        if (n === 0) continue;
        e.took[id] = took - n;
        add(e.shop, id, n);
        count(id, -n);
        move(id, n);
        updates.set(r.o.objectNumber, e);
      }
    }
  }

  const lines: PlanLine[] = [];
  for (const id of new Set([...stock.keys(), ...Object.keys(sold)])) {
    const change = (stock.get(id) ?? 0) - (before.get(id) ?? 0);
    const short = shorts[id] ?? 0;
    if (change === 0 && short === 0) continue;
    const p = info.get(id);
    lines.push({ productVariantId: id, setNumber: p?.setNumber ?? "?", name: p?.name ?? "Unknown set", sold: sold[id] ?? 0, stock: before.get(id) ?? 0, change, short });
  }
  lines.sort((a, b) => a.change - b.change || b.short - a.short || a.setNumber.localeCompare(b.setNumber));
  return { company, updates, lines };
}

export const outgoingUnits = (lines: PlanLine[]) => lines.reduce((a, l) => a + Math.max(0, -l.change), 0);

/** The list a person has to approve; empty when nothing waits. */
export async function waitingCatawikiStock(): Promise<PlanLine[]> {
  const { lines } = await prisma.$transaction((tx) => plan(tx), { timeout: 60_000, maxWait: 30_000 });
  return outgoingUnits(lines) > APPROVAL_UNITS ? lines : [];
}

export async function updateCatawikiStock(opts: { approvedBy?: string } = {}): Promise<StockResult> {
  const { result, problems } = await prisma.$transaction(
    async (tx) => {
      await lockStockSources(tx);
      const { company, updates, lines } = await plan(tx);
      const short = lines.reduce((a, l) => a + l.short, 0);
      if (outgoingUnits(lines) > APPROVAL_UNITS && !opts.approvedBy) return { result: { moved: 0, waiting: outgoingUnits(lines), short }, problems: [] };

      const moving = lines.filter((l) => l.change !== 0);
      for (const l of moving) {
        await lockedQuantity(tx, l.productVariantId, company.id);
        await moveCompanyStock(tx, {
          productVariantId: l.productVariantId,
          companyId: company.id,
          change: l.change,
          channel: MarketplaceType.CATAWIKI,
          actorName: opts.approvedBy ?? "Catawiki",
          reason: l.change < 0 ? "Catawiki sales" : "Catawiki sales that did not go through",
        });
      }
      for (const [objectNumber, e] of updates) {
        await tx.catawikiObject.update({ where: { objectNumber }, data: { stock: e ? (e as unknown as Prisma.InputJsonValue) : Prisma.DbNull } });
      }
      await settlePlacements(tx, moving.map((l) => l.productVariantId));
      // An approved list already showed what could not come off.
      const problems: StockProblem[] = opts.approvedBy
        ? []
        : lines
            .filter((l) => l.short > 0)
            .map((l) => ({ productVariantId: l.productVariantId, text: `Catawiki sold ${l.sold}, but the tool only had ${l.stock}. Please count this set.` }));
      return { result: { moved: moving.reduce((a, l) => a + Math.abs(l.change), 0), waiting: 0, short }, problems };
    },
    { timeout: 180_000, maxWait: 60_000 }
  );
  if (result.moved || problems.length) {
    await markLiveChange();
    await checkStockDiscrepancies(problems).catch((err) => console.error("[stock check]", err));
  }
  return result;
}

/** Sold on Catawiki while the tool had none left: these sets need a count. */
export async function shortCatawikiSets(): Promise<{ setNumber: string; name: string; units: number }[]> {
  const units: Units = {};
  for (const o of await prisma.catawikiObject.findMany({ where: { NOT: { stock: { equals: Prisma.DbNull } } }, select: { stock: true } })) {
    const e = o.stock as unknown as Effect;
    for (const [id, want] of Object.entries(e.want)) add(units, id, want - (e.took[id] ?? 0) - (e.shop[id] ?? 0));
  }
  const variants = await prisma.productVariant.findMany({ where: { id: { in: Object.keys(units) } }, select: { id: true, product: { select: { setNumber: true, name: true } } } });
  return variants.map((v) => ({ setNumber: v.product.setNumber, name: v.product.name, units: units[v.id] })).sort((a, b) => b.units - a.units);
}
