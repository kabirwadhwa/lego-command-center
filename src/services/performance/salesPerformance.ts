/**
 * Sales performance over all channels, crossed with inventory and purchase cost.
 *
 * - Sales value leaves out shipping charged to the buyer. That money is assumed
 *   to be spent on shipping, because the real shipping cost is mostly unknown.
 * - Profit is before VAT and only covers sales whose cost is known. An unknown
 *   cost is never counted as zero; the coverage is reported instead.
 * - Cancelled sales and sheet sales that are also in a marketplace file do not count.
 */

import prisma from "@/lib/prisma";
import { MarketplaceType } from "@prisma/client";
import { isSold, readTitle } from "@/services/catawiki/ordersFile";
import { UNMATCHED_SHEET_SALE } from "@/services/catawiki/catawikiSales";

export const DAY = 24 * 3600 * 1000;

export interface PerfItem {
  productId: string;
  setNumber: string;
  name: string;
  quantity: number;
  revenue: number;
  unitCost: number | null;
}

export interface PerfSale {
  channel: string;
  date: Date;
  gross: number;
  shippingCharged: number;
  shippingCost: number;
  discount: number;
  fees: number | null;
  net: number | null;
  /** False when part of the sale is not matched to a product. */
  complete: boolean;
  items: PerfItem[];
}

export interface Totals {
  sales: number;
  units: number;
  value: number;
  fees: number;
  feesUnknown: number;
  profit: number;
  /** Sales value of the sales whose cost is known: profit and margin are about these. */
  valueWithCost: number;
  cost: number;
}

const emptyTotals = (): Totals => ({ sales: 0, units: 0, value: 0, fees: 0, feesUnknown: 0, profit: 0, valueWithCost: 0, cost: 0 });

export function saleFigures(s: PerfSale) {
  const value = s.gross - s.shippingCharged;
  const known = s.complete && s.items.length > 0 && s.items.every((i) => i.unitCost !== null && i.unitCost > 0);
  const cost = known ? s.items.reduce((a, i) => a + i.quantity * i.unitCost!, 0) : null;
  // What is left of the money received. Shipping income pays for shipping, unless the real cost is already taken off.
  const kept = (s.net ?? s.gross - (s.fees ?? 0) - s.shippingCost) - (s.shippingCost > 0 ? 0 : s.shippingCharged);
  return { value, cost, profit: cost === null ? null : kept - cost, units: s.items.reduce((a, i) => a + i.quantity, 0) || 1 };
}

function add(t: Totals, s: PerfSale) {
  const f = saleFigures(s);
  t.sales++;
  t.units += f.units;
  t.value += f.value;
  if (s.fees === null) t.feesUnknown++;
  else t.fees += s.fees;
  if (f.profit !== null) {
    t.profit += f.profit;
    t.cost += f.cost!;
    t.valueWithCost += f.value;
  }
}

export interface ProductRow {
  productId: string;
  setNumber: string;
  name: string;
  units: number;
  value: number;
  profit: number | null;
  lastSale: Date;
}

const monthKey = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Europe/Brussels" });

export function summarise(sales: PerfSale[]) {
  const total = emptyTotals();
  const channels = new Map<string, Totals>();
  const months = new Map<string, Record<string, number>>();
  const products = new Map<string, ProductRow & { unknown: boolean }>();
  for (const s of sales) {
    add(total, s);
    if (!channels.has(s.channel)) channels.set(s.channel, emptyTotals());
    add(channels.get(s.channel)!, s);
    const f = saleFigures(s);
    const month = monthKey.format(s.date).slice(0, 7);
    const m = months.get(month) ?? {};
    m[s.channel] = (m[s.channel] ?? 0) + f.value;
    months.set(month, m);

    const itemsRevenue = s.items.reduce((a, i) => a + i.revenue, 0);
    for (const i of s.items) {
      const p = products.get(i.productId) ?? { ...i, units: 0, value: 0, profit: 0, lastSale: s.date, unknown: false };
      const share = itemsRevenue > 0 ? i.revenue / itemsRevenue : 1 / s.items.length;
      p.units += i.quantity;
      p.value += i.revenue;
      if (f.profit === null) p.unknown = true;
      else p.profit = (p.profit ?? 0) + (f.profit + f.cost!) * share - i.quantity * i.unitCost!;
      if (s.date > p.lastSale) p.lastSale = s.date;
      products.set(i.productId, p);
    }
  }
  return {
    total,
    channels: [...channels].map(([channel, t]) => ({ channel, ...t })).sort((a, b) => b.value - a.value),
    months: fillMonths(months),
    products: [...products.values()]
      .map((p): ProductRow => ({
        productId: p.productId,
        setNumber: p.setNumber,
        name: p.name,
        units: p.units,
        value: p.value,
        profit: p.unknown ? null : p.profit,
        lastSale: p.lastSale,
      }))
      .sort((a, b) => b.value - a.value),
  };
}

/** Months without a sale stay visible. */
function fillMonths(months: Map<string, Record<string, number>>) {
  const keys = [...months.keys()].sort();
  const out: { month: string; values: Record<string, number> }[] = [];
  if (!keys.length) return out;
  let [y, m] = keys[0].split("-").map(Number);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ month: key, values: months.get(key) ?? {} });
    if (key >= keys[keys.length - 1]) return out;
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

export async function loadSales(opts: { from?: Date | null; to?: Date; channel?: string | null } = {}): Promise<PerfSale[]> {
  const channel = opts.channel
    ? { marketplaceId: opts.channel === "OFFLINE" ? null : (opts.channel as MarketplaceType) }
    : {};
  const rows = await prisma.sale.findMany({
    where: { status: "COMPLETED", duplicateOf: null, ...channel, saleDate: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lt: opts.to } : {}) } },
    include: { items: { include: { productVariant: { select: { product: { select: { id: true, setNumber: true, name: true } } } } } } },
  });
  return rows.map((s) => ({
    channel: s.marketplaceId ?? "OFFLINE",
    date: s.saleDate,
    gross: Number(s.grossRevenue),
    shippingCharged: Number(s.shippingRevenue),
    shippingCost: Number(s.shippingCost),
    discount: Number(s.discount),
    fees: s.marketplaceFees === null ? null : Number(s.marketplaceFees),
    net: s.netRevenue === null ? null : Number(s.netRevenue),
    complete: !s.notes?.includes("not in catalogue: "),
    items: s.items.map((i) => ({
      productId: i.productVariant.product.id,
      setNumber: i.productVariant.product.setNumber,
      name: i.productVariant.product.name,
      quantity: i.quantity,
      revenue: Number(i.lineRevenue),
      unitCost: i.unitCostAtSale === null ? null : Number(i.unitCostAtSale),
    })),
  }));
}

export interface StockLevel {
  setNumber: string;
  name: string;
  quantity: number;
  value: number;
}

/** Units on hand and their purchase value per product. */
export async function loadStock(): Promise<Map<string, StockLevel>> {
  const rows = await prisma.inventoryBalance.findMany({
    where: { quantity: { gt: 0 } },
    select: { quantity: true, averageCost: true, productVariant: { select: { product: { select: { id: true, setNumber: true, name: true } } } } },
  });
  const out = new Map<string, StockLevel>();
  for (const r of rows) {
    const p = r.productVariant.product;
    const s = out.get(p.id) ?? { setNumber: p.setNumber, name: p.name, quantity: 0, value: 0 };
    s.quantity += r.quantity;
    s.value += r.quantity * Number(r.averageCost ?? 0);
    out.set(p.id, s);
  }
  return out;
}

/** Catawiki against the inventory and the sheet: what does not add up. */
export async function loadCatawikiChecks(stock: Map<string, StockLevel>) {
  const [objects, sales, sheetOnly, lastImport, products] = await Promise.all([
    prisma.catawikiObject.findMany({ orderBy: { auctionEnd: "desc" } }),
    prisma.sale.findMany({
      where: { marketplaceId: "CATAWIKI", externalOrderId: { startsWith: "CW:" } },
      select: { externalOrderId: true, items: { select: { quantity: true, unitCostAtSale: true, productVariant: { select: { product: { select: { id: true, setNumber: true, name: true } } } } } } },
    }),
    prisma.sale.findMany({ where: { duplicateOf: { startsWith: "CW:" } }, select: { duplicateOf: true } }),
    prisma.catawikiImport.findFirst({ orderBy: { createdAt: "desc" } }),
    prisma.product.findMany({ select: { setNumber: true } }),
  ]);
  const known = new Set(products.map((p) => p.setNumber.replace(/-1$/, "")));
  const itemsOf = new Map(sales.map((s) => [s.externalOrderId!.slice(3), s.items]));
  const inSheet = new Set(sheetOnly.map((s) => s.duplicateOf!.slice(3)));

  const sold = objects.filter((o) => isSold(o.status) && o.orderDate);
  const unmatched = sold
    .filter((o) => !itemsOf.get(o.objectNumber)?.length)
    .map((o) => ({ objectNumber: o.objectNumber, title: o.title, bid: Number(o.bid), sets: readTitle(o.title, (s) => known.has(s)).sets }));

  const missing = new Map<string, { setNumber: string; name: string; sold: number; stock: number }>();
  let notInSheet = 0;
  for (const o of sold) {
    if (inSheet.has(o.objectNumber)) continue;
    notInSheet++;
    for (const i of itemsOf.get(o.objectNumber) ?? []) {
      const p = i.productVariant.product;
      const left = stock.get(p.id)?.quantity ?? 0;
      if (left <= 0) continue;
      const m = missing.get(p.id) ?? { setNumber: p.setNumber, name: p.name, sold: 0, stock: left };
      m.sold += i.quantity;
      missing.set(p.id, m);
    }
  }

  // Usually the price of a whole box, or of a different version, typed as the price of one set.
  const costToCheck = sold.flatMap((o) => {
    const items = itemsOf.get(o.objectNumber) ?? [];
    const cost = items.reduce((a, i) => a + i.quantity * Number(i.unitCostAtSale ?? 0), 0);
    return cost > 2 * Number(o.bid) ? [{ objectNumber: o.objectNumber, title: o.title, bid: Number(o.bid), cost }] : [];
  });

  const closed = objects.filter((o) => o.status !== "WAITING_PAYMENT");
  const waiting = objects.filter((o) => o.status === "WAITING_PAYMENT");
  const due = sold.filter((o) => !o.paidOut);
  const sum = (list: typeof objects, f: (o: (typeof objects)[0]) => unknown) => list.reduce((a, o) => a + Number(f(o) ?? 0), 0);
  return {
    lastImport,
    objects: objects.length,
    sold: sold.length,
    toShip: objects.filter((o) => o.status === "READY_TO_SHIP"),
    waiting,
    waitingValue: sum(waiting, (o) => o.bid),
    unpaid: objects.filter((o) => o.status === "UNPAID").length,
    unpaidRate: closed.length ? objects.filter((o) => o.status === "UNPAID").length / closed.length : 0,
    payoutDue: sum(due, (o) => o.payout),
    payoutDueCount: due.length,
    unmatched,
    costToCheck: costToCheck.sort((a, b) => b.cost - b.bid - (a.cost - a.bid)),
    noCost: sold.filter((o) => itemsOf.get(o.objectNumber)?.some((i) => i.unitCostAtSale === null)).length,
    notInSheet,
    linkedToSheet: [...inSheet].filter((s) => s !== UNMATCHED_SHEET_SALE.slice(3)).length,
    sheetNotFound: sheetOnly.filter((s) => s.duplicateOf === UNMATCHED_SHEET_SALE).length,
    stockToCheck: [...missing.values()].sort((a, b) => b.sold - a.sold || b.stock - a.stock),
  };
}
