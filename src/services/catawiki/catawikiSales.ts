/**
 * Catawiki sales from the seller's Orders export.
 *
 *   file -> CatawikiObject (one row per object, updated on every upload)
 *        -> Sale / SaleItem (rebuilt from those rows, matched to our products)
 *
 * Files from several Catawiki accounts can be uploaded one after the other.
 * Sales the sheet also has are linked, so they count once. What a sale does to our
 * stock is decided in channelStock.ts.
 */

import { randomUUID } from "crypto";
import { ActorType, Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { sendPush } from "@/services/notifications/pushService";
import { StockResult, updateChannelStock } from "@/services/marketplace/channelStock";
import { CatawikiRow, isSold, matchSets, parseManualSets } from "./ordersFile";

const DAY = 24 * 3600 * 1000;
const PREFIX = "CW:";
const SHEET_MATCH_DAYS = 14;
const dec = (n: number) => new Prisma.Decimal(n.toFixed(2));
const eur = (n: number) => `€${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface CatawikiChanges {
  first: boolean;
  newSales: number;
  toShip: number;
  delivered: number;
  waiting: number;
  unpaid: number;
  cancelled: number;
  paidOut: number;
  paidOutAmount: number;
}

type Before = { status: string; paidOut: boolean };

/** What is different from the last upload. On an account's first one only the open work counts. */
export function compareUpload(rows: CatawikiRow[], before: Map<string, Before>): CatawikiChanges {
  const first = !rows.some((r) => before.has(r.objectNumber));
  const c: CatawikiChanges = { first, newSales: 0, toShip: 0, delivered: 0, waiting: 0, unpaid: 0, cancelled: 0, paidOut: 0, paidOutAmount: 0 };
  for (const r of rows) {
    const old = before.get(r.objectNumber);
    const became = (...s: string[]) => s.includes(r.status) && !(old && s.includes(old.status));
    if (became("READY_TO_SHIP")) c.toShip++;
    if (became("WAITING_PAYMENT")) c.waiting++;
    if (isSold(r.status) && !(old && isSold(old.status))) c.newSales++;
    if (first) continue;
    if (became("DELIVERED", "PICKED_UP")) c.delivered++;
    if (became("UNPAID")) c.unpaid++;
    if (became("CANCELLED")) c.cancelled++;
    if (r.paidOut && !old?.paidOut) {
      c.paidOut++;
      c.paidOutAmount += r.payout ?? 0;
    }
  }
  return c;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function changesMessage(c: CatawikiChanges): { title: string; body: string } | null {
  const parts = [
    c.toShip ? n(c.toShip, "order to ship", "orders to ship") : null,
    !c.first && c.newSales > c.toShip ? n(c.newSales, "new sale", "new sales") : null,
    c.delivered ? `${c.delivered} delivered` : null,
    c.waiting ? n(c.waiting, "buyer still has to pay", "buyers still have to pay") : null,
    c.unpaid ? n(c.unpaid, "buyer never paid", "buyers never paid") : null,
    c.cancelled ? `${c.cancelled} cancelled` : null,
    c.paidOut ? `${eur(c.paidOutAmount)} paid out` : null,
  ].filter((p): p is string => !!p);
  if (parts.length === 0) return null;
  return { title: `Catawiki: ${parts[0]}`, body: parts.slice(1).join(" · ") || "Open the tool for the details." };
}

export async function importCatawikiOrders(input: {
  rows: CatawikiRow[];
  fileName: string;
  exportedAt: string | null;
  actorId: string;
  actorName: string;
}): Promise<{ changes: CatawikiChanges; pushed: number; rebuild: RebuildResult; stock: StockResult }> {
  const { rows } = input;
  const exportedAt = input.exportedAt ? new Date(input.exportedAt) : null;

  const changes = await prisma.$transaction(
    async (tx) => {
      await lock(tx);
      // Only against the same objects: another account's file can well be older.
      if (exportedAt && (await tx.catawikiObject.count({ where: { objectNumber: { in: rows.map((r) => r.objectNumber) }, fileTime: { gt: exportedAt } } }))) {
        throw new Error("This file is older than the last one you uploaded. Export a new one from Catawiki.");
      }
      const existing = await tx.catawikiObject.findMany({ select: { objectNumber: true, status: true, paidOut: true } });
      const diff = compareUpload(rows, new Map(existing.map((o) => [o.objectNumber, o])));

      for (let i = 0; i < rows.length; i += 200) {
        const values = rows.slice(i, i + 200).map((r) => {
          const d = (s: string | null) => (s ? new Date(s) : null);
          return Prisma.sql`(${r.objectNumber}, ${r.title}, ${r.auction}, ${d(r.auctionEnd)}::timestamp, ${r.orderNumber}, ${d(r.orderDate)}::timestamp, ${r.status}, ${r.cancellationReason}, ${r.country}, ${dec(r.bid)}::decimal, ${dec(r.shipping)}::decimal, ${r.commission === null ? null : dec(r.commission)}::decimal, ${r.payout === null ? null : dec(r.payout)}::decimal, ${d(r.payoutPlanned)}::timestamp, ${d(r.payoutDate)}::timestamp, ${r.paidOut}, ${exportedAt}::timestamp, NOW())`;
        });
        await tx.$executeRaw`
          INSERT INTO "CatawikiObject" ("objectNumber", "title", "auction", "auctionEnd", "orderNumber", "orderDate", "status", "cancellationReason", "country", "bid", "shipping", "commission", "payout", "payoutPlanned", "payoutDate", "paidOut", "fileTime", "updatedAt")
          VALUES ${Prisma.join(values)}
          ON CONFLICT ("objectNumber") DO UPDATE SET
            "title" = EXCLUDED."title", "auction" = EXCLUDED."auction", "auctionEnd" = EXCLUDED."auctionEnd",
            "orderNumber" = EXCLUDED."orderNumber", "orderDate" = EXCLUDED."orderDate", "status" = EXCLUDED."status",
            "cancellationReason" = EXCLUDED."cancellationReason", "country" = EXCLUDED."country", "bid" = EXCLUDED."bid",
            "shipping" = EXCLUDED."shipping", "commission" = EXCLUDED."commission", "payout" = EXCLUDED."payout",
            "payoutPlanned" = EXCLUDED."payoutPlanned", "payoutDate" = EXCLUDED."payoutDate", "paidOut" = EXCLUDED."paidOut", "fileTime" = COALESCE(EXCLUDED."fileTime", "CatawikiObject"."fileTime"),
            "updatedAt" = NOW()`;
      }

      const ends = rows.map((r) => new Date(r.auctionEnd).getTime());
      await tx.catawikiImport.create({
        data: {
          fileName: input.fileName.slice(0, 200),
          exportedAt,
          periodFrom: new Date(Math.min(...ends)),
          periodTo: new Date(Math.max(...ends)),
          objects: rows.length,
          changes: { ...diff },
          actorName: input.actorName,
        },
      });
      await tx.auditLog.create({
        data: {
          actorType: ActorType.USER,
          actorId: input.actorId,
          actorName: input.actorName,
          action: "CATAWIKI_IMPORT",
          details: `Catawiki Orders file: ${rows.length} objects, ${diff.newSales} new sales.`,
        },
      });
      return diff;
    },
    { timeout: 60_000, maxWait: 20_000 }
  );

  const rebuild = await rebuildCatawikiSales();
  const stock = await updateChannelStock();
  const message = changesMessage(changes);
  const pushed = message ? await sendPush({ ...message, tag: "catawiki-upload" }) : 0;
  return { changes, pushed, rebuild, stock };
}

/** One Catawiki change at a time: an upload and a sheet sync can meet. */
const lock = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(727401)`;

/* ------------------------------------------------------------------ */
/* Matching to products, cost and sheet sales                          */
/* ------------------------------------------------------------------ */

export interface RebuildResult {
  sales: number;
  matched: number;
  withCost: number;
  linkedToSheet: number;
}

/** Average cost of the lots bought before the sale (any lot when none was dated before it). */
export function averageCost(lots: { date: Date; quantity: number; unitCost: number }[], soldAt: Date): number | null {
  const priced = lots.filter((l) => l.unitCost > 0 && l.quantity > 0);
  const before = priced.filter((l) => l.date <= soldAt);
  const use = before.length ? before : priced;
  const qty = use.reduce((a, l) => a + l.quantity, 0);
  return qty > 0 ? use.reduce((a, l) => a + l.quantity * l.unitCost, 0) / qty : null;
}

interface SheetSale {
  id: string;
  notes: string;
  saleDate: Date;
  items: { productVariantId: string; quantity: number; unitSalePrice: number; unitCost: number | null; inventoryAccountId: string }[];
}

interface Candidate {
  objectNumber: string;
  orderNumber: string | null;
  sold: boolean;
  soldAt: Date;
  bid: number;
  shipping: number;
  units: number;
  variantIds: string[]; // every variant of the matched sets
}

/** Pairs sheet sales with Catawiki objects: by order number, else by set, amount and date. Each is used once. */
export function pairSheetSales(sheet: SheetSale[], objects: Candidate[]): Map<string, SheetSale> {
  const pairs = new Map<string, SheetSale>();
  const used = new Set<string>();
  const numbers = new Map(sheet.map((s) => [s.id, new Set(s.notes.match(/\d{6,}/g) ?? [])]));
  for (const o of objects) {
    const s = sheet.find((x) => !used.has(x.id) && (numbers.get(x.id)!.has(o.objectNumber) || (!!o.orderNumber && numbers.get(x.id)!.has(o.orderNumber))));
    if (s) {
      pairs.set(o.objectNumber, s);
      used.add(s.id);
    }
  }
  const options: { o: Candidate; s: SheetSale; score: number }[] = [];
  for (const o of objects) {
    if (pairs.has(o.objectNumber)) continue;
    for (const s of sheet) {
      if (used.has(s.id) || s.items.length !== 1) continue;
      const [i] = s.items;
      const days = Math.abs(s.saleDate.getTime() - o.soldAt.getTime()) / DAY;
      if (days > SHEET_MATCH_DAYS || !o.variantIds.includes(i.productVariantId) || i.quantity !== o.units) continue;
      const total = i.unitSalePrice * i.quantity;
      const exact = [o.bid, o.bid + o.shipping].some((p) => Math.abs(p - total) <= 1);
      if (!exact && total > 0) continue; // the sheet leaves some prices empty
      options.push({ o, s, score: days + (exact ? 0 : 100) + (o.sold ? 0 : 1000) });
    }
  }
  // A cancelled order only gets a sheet sale that no real sale claims. Ties are settled the same way every time.
  options.sort((a, b) => a.score - b.score || a.o.objectNumber.localeCompare(b.o.objectNumber) || a.s.id.localeCompare(b.s.id));
  for (const { o, s } of options) {
    if (pairs.has(o.objectNumber) || used.has(s.id)) continue;
    pairs.set(o.objectNumber, s);
    used.add(s.id);
  }
  return pairs;
}

/** Rebuilds every Catawiki sale from the stored objects. Safe to run at any time. */
export async function rebuildCatawikiSales(): Promise<RebuildResult> {
  return prisma.$transaction(
    async (tx) => {
      await lock(tx);
      const objects = await tx.catawikiObject.findMany({ where: { orderDate: { not: null } }, orderBy: { orderDate: "asc" } });
      const imports = await tx.catawikiImport.findMany({ select: { periodFrom: true, periodTo: true } });

      const products = await tx.product.findMany({
        select: { setNumber: true, variants: { select: { id: true, condition: true, sku: true } } },
      });
      const bySet = new Map(products.filter((p) => p.variants.length).map((p) => [p.setNumber.replace(/-1$/, ""), p]));
      const company = await tx.inventoryAccount.findFirst({ where: { type: "COMPANY", status: "ACTIVE" }, orderBy: { createdAt: "asc" } });

      const lots = new Map<string, { date: Date; quantity: number; unitCost: number }[]>();
      for (const l of await tx.purchaseItem.findMany({
        select: { productVariantId: true, quantity: true, unitCost: true, purchase: { select: { purchaseDate: true } } },
      })) {
        if (!lots.has(l.productVariantId)) lots.set(l.productVariantId, []);
        lots.get(l.productVariantId)!.push({ date: l.purchase.purchaseDate, quantity: l.quantity, unitCost: Number(l.unitCost) });
      }

      const sheet: SheetSale[] = (
        await tx.sale.findMany({ where: { marketplaceId: "CATAWIKI", externalOrderId: { startsWith: "SHEET:" } }, include: { items: true } })
      ).map((s) => ({
        id: s.id,
        notes: s.notes ?? "",
        saleDate: s.saleDate,
        items: s.items.map((i) => ({
          productVariantId: i.productVariantId,
          quantity: i.quantity,
          unitSalePrice: Number(i.unitSalePrice),
          unitCost: i.unitCostAtSale === null ? null : Number(i.unitCostAtSale),
          inventoryAccountId: i.inventoryAccountId,
        })),
      }));

      const read = objects.map((o) => {
        return { o, ...matchSets(o, bySet) };
      });
      const pairs = pairSheetSales(
        sheet,
        read.map(({ o, units, found }) => ({
          objectNumber: o.objectNumber,
          orderNumber: o.orderNumber,
          sold: isSold(o.status),
          soldAt: o.orderDate!,
          bid: Number(o.bid),
          shipping: Number(o.shipping),
          units,
          variantIds: found.length === 1 ? found[0].variants.map((v) => v.id) : [],
        }))
      );

      const result: RebuildResult = { sales: 0, matched: 0, withCost: 0, linkedToSheet: pairs.size };
      const sales: Prisma.SaleCreateManyInput[] = [];
      const items: Prisma.SaleItemCreateManyInput[] = [];
      for (const { o, title, units, found } of read) {
        const id = randomUUID();
        const bid = Number(o.bid);
        const gross = bid + Number(o.shipping);
        const payout = o.payout === null ? null : Number(o.payout);
        const sold = isSold(o.status);
        const pair = pairs.get(o.objectNumber);

        const lines = found.map((p) => {
          const wanted = title.condition === "USED" ? "USED_COMPLETE" : "NEW_SEALED";
          const variant = p.variants.find((v) => v.condition === wanted) ?? p.variants.find((v) => v.condition === "NEW_SEALED") ?? p.variants[0];
          // A used set must not be costed at the price of new ones, so without a used lot its cost stays unknown.
          const sameState = p.variants.filter((v) => v.condition.startsWith("USED") === (title.condition === "USED"));
          const cost = averageCost(sameState.flatMap((v) => lots.get(v.id) ?? []), o.orderDate!);
          return { variant, cost };
        });
        // The sheet knows which lot was sold, so its cost is better than an average.
        const sheetItem = pair?.items.length === 1 && lines.length === 1 ? pair.items[0] : null;
        if (sheetItem?.unitCost) lines[0].cost = sheetItem.unitCost;

        // Bundles have one price: share it by cost, or equally when a cost is missing.
        const totalCost = lines.every((l) => l.cost !== null) ? lines.reduce((a, l) => a + l.cost!, 0) : 0;
        lines.forEach((l) => {
          if (!company) return;
          const revenue = bid * (totalCost > 0 ? l.cost! / totalCost : 1 / lines.length);
          items.push({
            saleId: id,
            productVariantId: l.variant.id,
            inventoryAccountId: sheetItem?.inventoryAccountId ?? company.id,
            quantity: units,
            unitSalePrice: dec(revenue / units),
            unitCostAtSale: l.cost === null ? null : dec(l.cost),
            lineRevenue: dec(revenue),
          });
        });

        sales.push({
          id,
          marketplaceId: "CATAWIKI",
          externalOrderId: `${PREFIX}${o.objectNumber}`,
          saleDate: o.orderDate!,
          status: sold ? "COMPLETED" : "CANCELLED",
          grossRevenue: dec(gross),
          shippingRevenue: dec(Number(o.shipping)),
          // What Catawiki really kept, which can differ from the listed commission.
          marketplaceFees: payout === null ? (o.commission ?? null) : dec(gross - payout),
          netRevenue: payout === null ? null : dec(payout),
          notes: [`Catawiki order ${o.orderNumber ?? "?"}`, o.status.replace(/_/g, " "), lines.length ? o.title : `not in catalogue: ${o.title}`].join(" · "),
        });
        if (sold) {
          result.sales++;
          if (lines.length) result.matched++;
          if (lines.length && lines.every((l) => l.cost !== null)) result.withCost++;
        }
      }

      const mine = { marketplaceId: "CATAWIKI" as const, externalOrderId: { startsWith: PREFIX } };
      await tx.saleItem.deleteMany({ where: { sale: mine } });
      await tx.sale.deleteMany({ where: mine });
      for (let i = 0; i < sales.length; i += 500) await tx.sale.createMany({ data: sales.slice(i, i + 500) });
      for (let i = 0; i < items.length; i += 500) await tx.saleItem.createMany({ data: items.slice(i, i + 500) });

      // Sheet sales that must not count again: the linked ones, and any other Catawiki
      // sale dated inside a period the file covers completely.
      await tx.sale.updateMany({ where: { marketplaceId: "CATAWIKI", duplicateOf: { not: null } }, data: { duplicateOf: null } });
      const linked = new Map([...pairs].map(([objectNumber, s]) => [s.id, `${PREFIX}${objectNumber}`]));
      for (const [id, duplicateOf] of linked) await tx.sale.update({ where: { id }, data: { duplicateOf } });
      const covered = sheet.filter(
        (s) => !linked.has(s.id) && imports.some((i) => s.saleDate >= startOfDay(i.periodFrom) && s.saleDate <= i.periodTo)
      );
      if (covered.length) await tx.sale.updateMany({ where: { id: { in: covered.map((s) => s.id) } }, data: { duplicateOf: UNMATCHED_SHEET_SALE } });
      return result;
    },
    { timeout: 120_000, maxWait: 30_000 }
  );
}

/** Marks a sheet sale in a covered period that no Catawiki object matches. */
export const UNMATCHED_SHEET_SALE = "CW:NOT_FOUND";

const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function setCatawikiSets(objectNumber: string, input: string): Promise<{ missing: string[] }> {
  const sets = parseManualSets(input);
  const known = await prisma.product.findMany({ where: { setNumber: { in: sets.flatMap((s) => [s, `${s}-1`]) } }, select: { setNumber: true } });
  const have = new Set(known.map((p) => p.setNumber.replace(/-1$/, "")));
  const missing = sets.filter((s) => !have.has(s));
  if (missing.length === 0) {
    await prisma.catawikiObject.update({ where: { objectNumber }, data: { manualSets: sets.length ? sets.join(", ") : null } });
    await rebuildCatawikiSales();
    await updateChannelStock();
  }
  return { missing };
}
