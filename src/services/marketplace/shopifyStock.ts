/**
 * How the Google Sheet and the online channels together decide our stock.
 * Catawiki sales follow the same pending rule (services/marketplace/channelStock.ts).
 *
 * The two count different things: the sheet counts everything we own, Shopify only
 * what is for sale online. So Shopify's number is never copied over ours. Instead
 * every CHANGE on Shopify is applied to our stock at once and remembered as
 * "pending" until the sheet shows it too:
 *  - sheet unchanged for that set  -> Shopify is the most recent, its change stays
 *  - sheet changed for that set    -> the sheet is the most recent, its number wins
 */

import { ActorType, AlertSeverity, AlertType, InventoryTransactionType, MarketplaceType, Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { settlePlacements } from "@/services/locationService";
import { sendPush } from "@/services/notifications/pushService";
import { formatDate } from "@/lib/dates";

type Tx = Prisma.TransactionClient;

/** Start of every alert written here; other code writes the same alert type. */
export const STOCK_ALERT = "Stock check: ";
const SOLVED = " (solved)";
/** Marks an alert about something that happened, which stays until a person closes it. */
const EVENT = "Please check. ";
/** The team gets this long to record a Shopify change in the sheet. */
const SHEET_GRACE_MS = 24 * 3600_000;
/** From here on, sets the sheet still has to catch up on share one alert. */
const MAX_BEHIND = 10;
const SHEET_BEHIND = `${STOCK_ALERT}Google Sheet is behind. `;

/** Sheet sync and Shopify changes never run at the same moment, not even on two servers. */
export async function lockStockSources(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(727401)`;
}

/** While this row exists (its `lastSyncAt` is the start), people change our stock by hand and nothing else does. */
export const PAUSE_ID = "stock-pause";
export const SHEET_PAUSED = "Automatic stock changes are paused, so the Google Sheet is not read. Nothing was changed.";

/**
 * Since when stock is only changed by hand, or null. Orders are still read. What a shop or the sheet
 * reports meanwhile is never applied later: the person who changed the stock already counted it.
 */
export async function stockPausedSince(db: Tx | typeof prisma = prisma): Promise<Date | null> {
  return (await db.integrationSync.findUnique({ where: { id: PAUSE_ID } }))?.lastSyncAt ?? null;
}

export async function canonicalAccount(tx: Tx, type: "COMPANY" | "PERSONAL", fallbackName: string) {
  const accounts = await tx.inventoryAccount.findMany({ where: { type, status: "ACTIVE" }, orderBy: { createdAt: "asc" } });
  if (accounts.length === 0) {
    return tx.inventoryAccount.create({ data: { name: fallbackName, type, status: "ACTIVE" } });
  }
  if (accounts.length === 1) return accounts[0];
  // Several accounts of the same type (demo seed + import seed): use the one holding the most stock.
  const sums = await tx.inventoryBalance.groupBy({
    by: ["inventoryAccountId"],
    where: { inventoryAccountId: { in: accounts.map((a) => a.id) } },
    _sum: { quantity: true },
  });
  const qty = new Map(sums.map((s) => [s.inventoryAccountId, s._sum.quantity ?? 0]));
  return [...accounts].sort((a, b) => (qty.get(b.id) ?? 0) - (qty.get(a.id) ?? 0))[0];
}

/* ------------------------------------------------------------------ */
/* Rules (pure)                                                        */
/* ------------------------------------------------------------------ */

/**
 * What a change on Shopify does to our stock.
 * Lower: the same units leave our stock.
 * Higher: first undoes units Shopify took out before (cancelled order). Beyond that it is
 * usually stock we already own being put online, so it only fills up to Shopify's number.
 */
export function stockEffect(ours: number, delta: number, pending: number, shopQty: number): { change: number; short: number } {
  if (delta < 0) {
    const change = -Math.min(-delta, Math.max(0, ours));
    return { change, short: change - delta };
  }
  const undo = Math.min(delta, Math.max(0, -pending));
  const fill = Math.min(delta - undo, Math.max(0, shopQty - (ours + undo)));
  return { change: undo + fill, short: 0 };
}

/** What stays of the pending Shopify change once the sheet says `next` instead of `prev`. */
export function carryPending(prev: number, next: number, pending: number): { carry: number; conflict: boolean } {
  const moved = next - prev;
  if (pending === 0) return { carry: 0, conflict: false };
  if (moved === 0) return { carry: pending, conflict: false };
  if (Math.sign(moved) !== Math.sign(pending)) return { carry: 0, conflict: true };
  // Same direction: the sheet is catching up, fully or in part.
  return { carry: Math.abs(moved) >= Math.abs(pending) ? 0 : pending - moved, conflict: false };
}

/**
 * The same with boxes that were scanned as arrived. Those wait for a purchase in the sheet; the rest
 * (sales and shop changes) waits for the sheet's stock to move. `bought`: units of new purchases.
 */
export function carryScanned(
  prev: number,
  next: number,
  bought: number,
  pending: { units: number; arrived: number }
): { carry: number; arrived: number; conflict: boolean } {
  const other = pending.units - pending.arrived;
  const matched = Math.min(pending.arrived, bought);
  // A new purchase in the sheet says nothing about units that were sold online: those stay off.
  const fresh = other < 0 ? bought - matched : 0;
  const { carry, conflict } = carryPending(prev, next - matched - fresh, other);
  const arrived = pending.arrived - matched;
  return { carry: carry + arrived, arrived, conflict };
}

/* ------------------------------------------------------------------ */
/* Applying Shopify changes                                            */
/* ------------------------------------------------------------------ */

export interface ShopifyStockChange {
  productVariantId: string;
  from: number;
  to: number;
}

/** Starts the note of every stock change that was read from Shopify. */
export const LIVE_CHANGE = "Shopify stock ";

/** Our company stock of a set, locked until the transaction ends. */
export async function lockedQuantity(tx: Tx, productVariantId: string, companyId: string): Promise<number> {
  const key = { productVariantId_inventoryAccountId: { productVariantId, inventoryAccountId: companyId } };
  await tx.inventoryBalance.upsert({ where: key, create: { productVariantId, inventoryAccountId: companyId, quantity: 0 }, update: {} });
  await tx.$queryRaw`
    SELECT 1 FROM "InventoryBalance"
    WHERE "productVariantId" = ${productVariantId} AND "inventoryAccountId" = ${companyId} FOR UPDATE`;
  return (await tx.inventoryBalance.findUniqueOrThrow({ where: key })).quantity;
}

/**
 * Moves company stock for something that happened on a sales channel or was scanned (`userId`), logs
 * it, and remembers it as pending until the sheet shows it. `arrived`: boxes that came in, or an
 * arrival that is undone. The caller holds lockStockSources and settles the placements.
 */
export async function moveCompanyStock(
  tx: Tx,
  m: { productVariantId: string; companyId: string; change: number; channel?: MarketplaceType; userId?: string; actorName: string; reason: string; arrived?: boolean }
) {
  const { productVariantId, change } = m;
  const key = { productVariantId_inventoryAccountId: { productVariantId, inventoryAccountId: m.companyId } };
  const balance = await tx.inventoryBalance.findUniqueOrThrow({ where: key });
  const quantity = balance.quantity + change;
  const cost = scaleCost(balance.quantity, balance.knownCostQuantity, Number(balance.knownCostTotal), quantity);
  await tx.inventoryBalance.update({
    where: key,
    data: {
      quantity,
      knownCostQuantity: cost.kq,
      knownCostTotal: new Prisma.Decimal(cost.kt.toFixed(2)),
      averageCost: cost.kq > 0 ? new Prisma.Decimal((cost.kt / cost.kq).toFixed(2)) : null,
      lastUpdated: new Date(),
    },
  });
  await tx.inventoryTransaction.create({
    data: {
      productVariantId,
      inventoryAccountId: m.companyId,
      type: m.userId ? InventoryTransactionType.MANUAL_ADJUSTMENT : InventoryTransactionType.IMPORT,
      quantity: change,
      channel: m.channel,
      actorType: m.userId ? ActorType.USER : ActorType.MARKETPLACE,
      actorId: m.userId ?? m.channel ?? "SYSTEM",
      actorName: m.actorName,
      notes: `${m.reason}: ${balance.quantity} → ${quantity}`,
    },
  });
  const pending = await tx.shopifyStockPending.findUnique({ where: { productVariantId } });
  const units = (pending?.units ?? 0) + change;
  const arrived = Math.max(0, (pending?.arrived ?? 0) + (m.arrived ? change : 0));
  if (units === 0 && arrived === 0) await tx.shopifyStockPending.deleteMany({ where: { productVariantId } });
  else await tx.shopifyStockPending.upsert({ where: { productVariantId }, create: { productVariantId, units, arrived }, update: { units, arrived } });
}

/** Applies Shopify stock changes. Call inside a transaction that holds lockStockSources. */
export async function applyShopifyStockChanges(tx: Tx, changes: ShopifyStockChange[], reason?: string): Promise<{ applied: number; problems: StockProblem[] }> {
  // One set can be listed several times on Shopify (conditions, old listings): count them together.
  const byVariant = new Map<string, number>();
  for (const c of changes) byVariant.set(c.productVariantId, (byVariant.get(c.productVariantId) ?? 0) + c.to - c.from);
  const moved = [...byVariant].filter(([, delta]) => delta !== 0);
  if (moved.length === 0 || (await stockPausedSince(tx))) return { applied: 0, problems: [] };

  const company = await canonicalAccount(tx, "COMPANY", "Vervliet Enterprises");
  const problems: StockProblem[] = [];
  let applied = 0;
  const stockChange = new Map<string, number>();

  for (const [productVariantId, delta] of moved) {
    const [shop, pendingRow] = await Promise.all([
      tx.shopifyStoreVariant.aggregate({ where: { productVariantId }, _sum: { quantity: true } }),
      tx.shopifyStockPending.findUnique({ where: { productVariantId } }),
    ]);
    const shopQty = shop._sum.quantity ?? 0;
    const pending = pendingRow?.units ?? 0;
    const before = await lockedQuantity(tx, productVariantId, company.id);

    const { change, short } = stockEffect(before, delta, pending, shopQty);
    if (short > 0) {
      problems.push({
        productVariantId,
        text: `Shopify took out ${-delta}, but the tool only had ${before}. Please count this set.`,
      });
    }
    if (change === 0) continue;

    await moveCompanyStock(tx, {
      productVariantId,
      companyId: company.id,
      change,
      channel: MarketplaceType.SHOPIFY,
      actorName: "Shopify",
      reason: reason ?? `${LIVE_CHANGE}${shopQty - delta} → ${shopQty}`,
    });
    stockChange.set(productVariantId, change);
    applied++;
  }
  await settlePlacements(tx, [...stockChange.keys()], stockChange);
  return { applied, problems };
}

/** Row the release migration adds: Shopify sales from its date on were never taken off our stock. */
export const CATCH_UP_ID = "shopify-catch-up";

/**
 * Once, at the first read after a release: takes off the Shopify sales the sheet never recorded,
 * from the marker's `lastSyncAt` up to its `lastOrderSyncAt`. Without that end it runs up to
 * `before`, when that read started: later orders arrive as normal stock changes.
 */
export async function catchUpShopifySales(before: Date): Promise<StockProblem[]> {
  return prisma.$transaction(
    async (tx) => {
      await lockStockSources(tx);
      const marker = await tx.integrationSync.findUnique({ where: { id: CATCH_UP_ID } });
      if (!marker?.lastSyncAt) return [];
      const until = marker.lastOrderSyncAt ?? before;
      const sold = await tx.saleItem.groupBy({
        by: ["productVariantId"],
        where: {
          sale: {
            marketplaceId: MarketplaceType.SHOPIFY,
            externalOrderId: { startsWith: "gid://" },
            status: "COMPLETED",
            duplicateOf: null,
            saleDate: { gte: marker.lastSyncAt, lt: until },
            NOT: { notes: { contains: " · REFUNDED · " } },
          },
        },
        _sum: { quantity: true },
      });
      const { problems } = await applyShopifyStockChanges(
        tx,
        sold.map((s) => ({ productVariantId: s.productVariantId, from: s._sum.quantity ?? 0, to: 0 })),
        `Shopify sales from ${formatDate(marker.lastSyncAt)} to ${formatDate(until)} that the Google Sheet does not have`
      );
      await tx.integrationSync.delete({ where: { id: CATCH_UP_ID } });
      return problems;
    },
    { timeout: 120_000, maxWait: 60_000 }
  );
}

/** Units with a known cost leave in proportion; units added without a purchase have no known cost. */
export function scaleCost(fromQty: number, kq: number, kt: number, toQty: number): { kq: number; kt: number } {
  if (toQty >= fromQty || kq <= 0 || fromQty <= 0) return { kq: Math.min(kq, Math.max(0, toQty)), kt: toQty > 0 ? kt : 0 };
  const nextKq = kq >= fromQty ? toQty : Math.min(toQty, Math.round((kq * toQty) / fromQty));
  return { kq: nextKq, kt: (kt * nextKq) / kq };
}

/* ------------------------------------------------------------------ */
/* Alerts                                                              */
/* ------------------------------------------------------------------ */

export interface StockProblem {
  productVariantId: string;
  text: string;
}

/**
 * Compares Shopify, the sheet and the tool, keeps one open alert per set and closes alerts that
 * no longer apply. `problems` are one-time events to report as well. New alerts go to the phones
 * in one message.
 */
export async function checkStockDiscrepancies(problems: StockProblem[] = []): Promise<number> {
  const [shop, balances, pending, sheet] = await Promise.all([
    prisma.shopifyStoreVariant.groupBy({
      by: ["productVariantId"],
      where: { productVariantId: { not: null }, status: "ACTIVE" },
      _sum: { quantity: true },
    }),
    prisma.inventoryBalance.groupBy({ by: ["productVariantId"], where: { inventoryAccount: { type: "COMPANY" } }, _sum: { quantity: true } }),
    prisma.shopifyStockPending.findMany(),
    prisma.sheetSync.findUnique({ where: { id: "default" } }),
  ]);
  const ours = new Map(balances.map((b) => [b.productVariantId, b._sum.quantity ?? 0]));
  const found = new Map<string, string[]>();
  const add = (id: string, text: string) => found.set(id, [...(found.get(id) ?? []), text]);

  for (const s of shop) {
    const online = s._sum.quantity ?? 0;
    const have = ours.get(s.productVariantId!) ?? 0;
    if (online > have) add(s.productVariantId!, `Shopify offers ${online}, the tool has ${have}.`);
  }
  const behind = pending.filter((p) => sheet?.lastStatus === "OK" && sheet.lastSyncAt && sheet.lastSyncAt.getTime() - p.since.getTime() > SHEET_GRACE_MS);
  if (behind.length <= MAX_BEHIND) {
    for (const p of behind) {
      add(p.productVariantId, `Sales or changes of ${p.units > 0 ? "+" : ""}${p.units} since ${formatDate(p.since)}, but the Google Sheet still has the old number.`);
    }
  }

  const eventIds = [...new Set(problems.map((p) => p.productVariantId))];
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: [...found.keys(), ...eventIds] } },
    select: { id: true, product: { select: { setNumber: true, name: true } } },
  });
  const label = new Map(variants.map((v) => [v.id, `${v.product.setNumber} ${v.product.name}`]));

  const previous = await prisma.alert.findMany({
    where: { type: AlertType.RECONCILIATION_DISCREPANCY, message: { startsWith: STOCK_ALERT }, NOT: { message: { endsWith: SOLVED } } },
    orderBy: { createdAt: "desc" },
  });
  // Newest standing alert per set, open or closed by a person.
  const standing = new Map<string, (typeof previous)[number]>();
  for (const a of previous) if (a.productVariantId && !a.message.includes(EVENT) && !standing.has(a.productVariantId)) standing.set(a.productVariantId, a);

  const fresh: string[] = [];

  // A sheet that is far behind is one problem, not one per set.
  const summary = previous.find((a) => !a.productVariantId && a.message.startsWith(SHEET_BEHIND));
  if (behind.length > MAX_BEHIND) {
    const units = behind.reduce((a, p) => a + Math.abs(p.units), 0);
    const message = `${SHEET_BEHIND}${units} units of ${behind.length} sets were sold or changed, but the Google Sheet still has the old numbers. The tool already counts them.`;
    if (!summary) {
      await prisma.alert.create({ data: { type: AlertType.RECONCILIATION_DISCREPANCY, severity: AlertSeverity.WARNING, message } });
      fresh.push(message.slice(STOCK_ALERT.length));
    } else if (!summary.resolved && summary.message !== message) await prisma.alert.update({ where: { id: summary.id }, data: { message } });
  } else if (summary) {
    await prisma.alert.update({ where: { id: summary.id }, data: { message: summary.message + SOLVED, resolved: true, resolvedAt: summary.resolvedAt ?? new Date() } });
  }

  for (const [id, texts] of found) {
    const message = `${STOCK_ALERT}${label.get(id) ?? "Unknown set"}. ${texts.join(" ")}`;
    const last = standing.get(id);
    if (last?.message === message) continue; // still open, or a person closed exactly this one
    if (last && !last.resolved) await prisma.alert.update({ where: { id: last.id }, data: { message } });
    else {
      await prisma.alert.create({
        data: { productVariantId: id, type: AlertType.RECONCILIATION_DISCREPANCY, severity: AlertSeverity.WARNING, message },
      });
      fresh.push(`${label.get(id) ?? "Unknown set"}. ${texts.join(" ")}`);
    }
  }
  for (const [id, a] of standing) {
    if (found.has(id)) continue;
    await prisma.alert.update({
      where: { id: a.id },
      data: { message: a.message + SOLVED, resolved: true, resolvedAt: a.resolvedAt ?? new Date() },
    });
  }
  for (const p of problems) {
    const text = `${label.get(p.productVariantId) ?? "Unknown set"}. ${p.text}`;
    await prisma.alert.create({
      data: {
        productVariantId: p.productVariantId,
        type: AlertType.RECONCILIATION_DISCREPANCY,
        severity: AlertSeverity.WARNING,
        message: `${STOCK_ALERT}${EVENT}${text}`,
      },
    });
    fresh.push(text);
  }

  if (fresh.length) {
    await sendPush({
      title: fresh.length === 1 ? "Stock does not match" : `Stock does not match for ${fresh.length} sets`,
      body: fresh.slice(0, 3).join("\n") + (fresh.length > 3 ? `\nand ${fresh.length - 3} more` : ""),
      tag: "stock-check",
      url: "/alerts",
    });
  }
  return fresh.length;
}

/** Tells open pages that there is something new to show. */
export async function markLiveChange() {
  const now = new Date();
  await prisma.integrationSync.upsert({ where: { id: "live" }, create: { id: "live", lastSyncAt: now }, update: { lastSyncAt: now } });
}
