/**
 * Sales performance over all channels, crossed with inventory and purchase cost.
 *
 * - Sales value leaves out shipping charged to the buyer. That money is assumed
 *   to be spent on shipping, because the real shipping cost is mostly unknown.
 * - Refunds are taken off; sales that were refunded completely do not count.
 * - Profit is after channel fees and VAT, and only covers sales whose cost is known. An
 *   unknown cost is never counted as zero; the coverage is reported instead.
 * - VAT is an estimate at the Belgian rate: on the whole price, or only on the difference with the
 *   purchase price for sets bought under the margin scheme. Private stock carries no VAT.
 * - ROI is profit divided by what the sold sets cost.
 * - Cancelled sales and sheet sales that are also in a marketplace file do not count.
 */

import prisma from "@/lib/prisma";
import { MarketplaceType, Prisma } from "@prisma/client";
import { isSold, readTitle } from "@/services/catawiki/ordersFile";
import { UNMATCHED_SHEET_SALE } from "@/services/catawiki/catawikiSales";
import { CostLot, costOf, loadCostLots } from "./lotCosts";

export const DAY = 24 * 3600 * 1000;
export const VAT_RATE = 0.21;

export interface PerfItem {
  productId: string;
  setNumber: string;
  name: string;
  quantity: number;
  revenue: number;
  unitCost: number | null;
  /** Part of the cost bought under the margin scheme, 0 to 1. */
  marginShare?: number;
  /** Private stock: no VAT on the sale. */
  personal?: boolean;
}

export interface PerfSale {
  channel: string;
  date: Date;
  gross: number;
  shippingCharged: number;
  shippingCost: number;
  discount: number;
  refunded?: number;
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
  vat: number;
  /** Money left after fees, shipping and VAT, before the sets are paid. */
  kept: number;
  profit: number;
  /** Sales value of the sales whose cost is known: profit and margin are about these. */
  valueWithCost: number;
  cost: number;
}

const emptyTotals = (): Totals => ({ sales: 0, units: 0, value: 0, fees: 0, feesUnknown: 0, vat: 0, kept: 0, profit: 0, valueWithCost: 0, cost: 0 });

/** Profit per euro paid. */
export const roi = (t: { profit: number; cost: number }) => (t.cost > 0 ? t.profit / t.cost : null);

export const costKnown = (s: PerfSale) => s.complete && s.items.length > 0 && s.items.every((i) => i.unitCost !== null && i.unitCost > 0);

export function saleFigures(s: PerfSale) {
  const refunded = s.refunded ?? 0;
  const value = Math.max(0, s.gross - s.shippingCharged - refunded);
  const itemsRevenue = s.items.reduce((a, i) => a + i.revenue, 0);
  const items = s.items.map((i) => {
    const share = itemsRevenue > 0 ? i.revenue / itemsRevenue : 1 / s.items.length;
    const cost = i.unitCost === null || i.unitCost <= 0 ? null : i.quantity * i.unitCost;
    const taxed = i.personal ? 0 : Math.max(0, value * share - (cost ?? 0) * (i.marginShare ?? 0));
    return { share, cost, vat: (taxed * VAT_RATE) / (1 + VAT_RATE) };
  });
  const vat = items.length ? items.reduce((a, i) => a + i.vat, 0) : (value * VAT_RATE) / (1 + VAT_RATE);
  // Shipping income pays for shipping, unless the real cost is already taken off.
  const received = (s.net ?? s.gross - (s.fees ?? 0) - s.shippingCost) - refunded - (s.shippingCost > 0 ? 0 : s.shippingCharged);
  const kept = received - vat;
  const cost = costKnown(s) ? items.reduce((a, i) => a + i.cost!, 0) : null;
  return { value, vat, kept, cost, profit: cost === null ? null : kept - cost, units: s.items.reduce((a, i) => a + i.quantity, 0) || 1, items, received };
}

function add(t: Totals, s: PerfSale) {
  const f = saleFigures(s);
  t.sales++;
  t.units += f.units;
  t.value += f.value;
  t.vat += f.vat;
  t.kept += f.kept;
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
  /** Units sold in sales with a known cost: cost and profit are about these. */
  unitsWithCost: number;
  cost: number | null;
  profit: number | null;
  lastSale: Date;
}

const monthKey = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Europe/Brussels" });

export function summarise(sales: PerfSale[]) {
  const total = emptyTotals();
  const channels = new Map<string, Totals>();
  const months = new Map<string, Record<string, number>>();
  const products = new Map<string, ProductRow>();
  for (const s of sales) {
    add(total, s);
    if (!channels.has(s.channel)) channels.set(s.channel, emptyTotals());
    add(channels.get(s.channel)!, s);
    const f = saleFigures(s);
    const month = monthKey.format(s.date).slice(0, 7);
    const m = months.get(month) ?? {};
    m[s.channel] = (m[s.channel] ?? 0) + f.value;
    months.set(month, m);

    s.items.forEach((i, n) => {
      const p = products.get(i.productId) ?? { ...i, units: 0, value: 0, unitsWithCost: 0, cost: null, profit: null, lastSale: s.date };
      const { share, cost, vat } = f.items[n];
      p.units += i.quantity;
      p.value += f.value * share;
      if (f.profit !== null) {
        p.unitsWithCost += i.quantity;
        p.cost = (p.cost ?? 0) + cost!;
        p.profit = (p.profit ?? 0) + f.received * share - vat - cost!;
      }
      if (s.date > p.lastSale) p.lastSale = s.date;
      products.set(i.productId, p);
    });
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
        unitsWithCost: p.unitsWithCost,
        cost: p.cost,
        profit: p.profit,
        lastSale: p.lastSale,
      }))
      .sort((a, b) => b.value - a.value),
  };
}

/** Money in and out per month, for months in the period. */
export function moneyByMonth(sales: PerfSale[], bought: { date: Date; cost: number }[]) {
  const months = new Map<string, Record<string, number>>();
  const put = (date: Date, key: string, amount: number) => {
    const month = monthKey.format(date).slice(0, 7);
    const m = months.get(month) ?? {};
    m[key] = (m[key] ?? 0) + amount;
    months.set(month, m);
  };
  for (const s of sales) put(s.date, "IN", saleFigures(s).value);
  for (const b of bought) put(b.date, "OUT", b.cost);
  return fillMonths(months);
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

export const SALE_WITH_ITEMS = {
  items: {
    include: {
      inventoryAccount: true,
      productVariant: { include: { product: true } },
    },
  },
} satisfies Prisma.SaleInclude;
type SaleRow = Prisma.SaleGetPayload<{ include: typeof SALE_WITH_ITEMS }>;

/** One stored sale with its refund and purchase cost. */
export function toPerfSale(s: SaleRow, lots: Map<string, CostLot[]>): PerfSale {
  return {
    channel: s.marketplaceId ?? "OFFLINE",
    date: s.saleDate,
    gross: Number(s.grossRevenue),
    shippingCharged: Number(s.shippingRevenue),
    shippingCost: Number(s.shippingCost),
    discount: Number(s.discount),
    refunded: Number(/(?:^| · )refunded €(\d+(?:\.\d+)?)/.exec(s.notes ?? "")?.[1] ?? 0),
    fees: s.marketplaceFees === null ? null : Number(s.marketplaceFees),
    net: s.netRevenue === null ? null : Number(s.netRevenue),
    complete: !s.notes?.includes("not in catalogue: "),
    items: s.items.map((i) => {
      const known = i.unitCostAtSale === null ? null : Number(i.unitCostAtSale);
      const mine = lots.get(i.productVariantId) ?? [];
      // Catawiki sales got their cost when they were matched. One without a cost is usually a used set,
      // which must not get the price of a new one. The other channels never store a cost.
      const { unitCost, marginShare } = known === null && s.marketplaceId === "CATAWIKI" ? { unitCost: null, marginShare: 0 } : costOf(mine, s.saleDate, known);
      return {
        productId: i.productVariant.product.id,
        setNumber: i.productVariant.product.setNumber,
        name: i.productVariant.product.name,
        quantity: i.quantity,
        revenue: Number(i.lineRevenue),
        unitCost,
        marginShare,
        personal: i.inventoryAccount.type === "PERSONAL",
      };
    }),
  };
}

/** Refunded completely, or never paid: no money came in. */
export const noMoney = (s: PerfSale, notes: string | null) =>
  ((s.refunded ?? 0) > 0 && s.gross - s.shippingCharged - s.refunded! < 0.01) || / · (VOIDED|EXPIRED)(?: · |$)/.test(notes ?? "");

export async function loadSales(opts: { from?: Date | null; to?: Date; channel?: string | null } = {}): Promise<PerfSale[]> {
  const channel = opts.channel
    ? { marketplaceId: opts.channel === "OFFLINE" ? null : (opts.channel as MarketplaceType) }
    : {};
  const [rows, lots] = await Promise.all([
    prisma.sale.findMany({
      where: { status: "COMPLETED", duplicateOf: null, ...channel, saleDate: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lt: opts.to } : {}) } },
      include: SALE_WITH_ITEMS,
    }),
    loadCostLots(),
  ]);
  return rows.flatMap((row) => {
    const sale = toPerfSale(row, lots);
    return noMoney(sale, row.notes) ? [] : [sale];
  });
}

export interface StockLevel {
  setNumber: string;
  name: string;
  quantity: number;
  value: number;
}

/** Units on hand per product, and what was paid for them (units without a known cost add nothing). */
export async function loadStock(): Promise<Map<string, StockLevel>> {
  const rows = await prisma.inventoryBalance.findMany({
    where: { quantity: { gt: 0 } },
    select: { quantity: true, knownCostTotal: true, productVariant: { select: { product: { select: { id: true, setNumber: true, name: true } } } } },
  });
  const out = new Map<string, StockLevel>();
  for (const r of rows) {
    const p = r.productVariant.product;
    const s = out.get(p.id) ?? { setNumber: p.setNumber, name: p.name, quantity: 0, value: 0 };
    s.quantity += r.quantity;
    s.value += Number(r.knownCostTotal);
    out.set(p.id, s);
  }
  return out;
}

/** Catawiki against the inventory and the sheet: what does not add up. */
export async function loadCatawikiChecks() {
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

  const notInSheet = sold.filter((o) => !inSheet.has(o.objectNumber)).length;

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
  };
}
