/**
 * What was paid for the sets: the purchase lots (Google Sheet and purchases made in the tool).
 *
 * - Lots bought on an INVOICE have a cost without VAT, so the whole sale carries VAT.
 * - Lots bought second hand (MARGIN) have no VAT to reclaim: VAT is only due on the difference
 *   between the sale and the purchase.
 * - A lot of a hundred or more pieces at a very high price each has the price of a box typed as the
 *   price of one piece. It is left out until the sheet is corrected, because one such line can be
 *   worth more than half of all the other stock.
 */

import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";

const DAY = 24 * 3600 * 1000;
const PIECES = 100;
const PIECE_PRICE = 50;

export const isBoxPrice = (l: { quantity: number; unitCost: number }) => l.quantity >= PIECES && l.unitCost >= PIECE_PRICE;

/** Average cost of the lots bought before the sale (any lot when none was dated before it). */
export function averageCost(lots: { date: Date; quantity: number; unitCost: number }[], soldAt: Date): number | null {
  const priced = lots.filter((l) => l.unitCost > 0 && l.quantity > 0);
  const before = priced.filter((l) => l.date <= soldAt);
  const use = before.length ? before : priced;
  const qty = use.reduce((a, l) => a + l.quantity, 0);
  return qty > 0 ? use.reduce((a, l) => a + l.quantity * l.unitCost, 0) / qty : null;
}

export interface CostLot {
  date: Date;
  quantity: number;
  unitCost: number;
  margin: boolean;
}

const isMargin = (regime: string | null) => regime?.trim().toUpperCase() === "MARGIN";

/** Purchase lots per product variant. */
export async function loadCostLots(where: Prisma.PurchaseItemWhereInput = {}): Promise<Map<string, CostLot[]>> {
  const rows = await prisma.purchaseItem.findMany({
    where: { ...where, unitCost: { gt: 0 }, purchase: { status: { not: "CANCELLED" } } },
    select: { productVariantId: true, quantity: true, unitCost: true, vatRegime: true, purchase: { select: { purchaseDate: true } } },
  });
  const out = new Map<string, CostLot[]>();
  for (const r of rows) {
    const lot = { date: r.purchase.purchaseDate, quantity: r.quantity, unitCost: Number(r.unitCost), margin: isMargin(r.vatRegime) };
    if (isBoxPrice(lot)) continue;
    if (!out.has(r.productVariantId)) out.set(r.productVariantId, []);
    out.get(r.productVariantId)!.push(lot);
  }
  return out;
}

/**
 * The cost of one unit, and which part of it was bought under the margin scheme.
 * `known`: the cost already stored with the sale. Otherwise the average of the lots bought before it.
 */
export function costOf(lots: CostLot[], soldAt: Date, known: number | null): { unitCost: number | null; marginShare: number } {
  const unitCost = known ?? averageCost(lots, soldAt);
  if (unitCost === null) return { unitCost, marginShare: 0 };
  const exact = known === null ? [] : lots.filter((l) => Math.abs(l.unitCost - known) < 0.005);
  const before = lots.filter((l) => l.date <= soldAt);
  const use = exact.length ? exact : before.length ? before : lots;
  const paid = use.reduce((a, l) => a + l.quantity * l.unitCost, 0);
  return { unitCost, marginShare: paid > 0 ? use.filter((l) => l.margin).reduce((a, l) => a + l.quantity * l.unitCost, 0) / paid : 0 };
}

export interface CapitalLine {
  date: Date;
  /** False when the sheet has no readable purchase date: the sync then stores the moment it ran. */
  dated: boolean;
  ref: string | null;
  setNumber: string;
  name: string;
  quantity: number;
  waiting: number;
  remaining: number;
  unitCost: number;
}

/** Everything bought, one line per lot line, with extra costs of purchases made in the tool. */
export async function loadPurchases(): Promise<{ lines: CapitalLine[]; extra: { date: Date; cost: number }[] }> {
  const rows = await prisma.purchase.findMany({
    where: { status: { not: "CANCELLED" } },
    include: { items: { include: { productVariant: { select: { product: { select: { setNumber: true, name: true } } } } } } },
  });
  return {
    lines: rows.flatMap((p) =>
      p.items.map((i) => ({
        date: p.purchaseDate,
        dated: p.source !== "SHEET" || p.purchaseDate.getTime() % DAY === 0,
        ref: p.externalRef,
        setNumber: i.productVariant.product.setNumber,
        name: i.productVariant.product.name,
        quantity: i.quantity,
        waiting: Math.max(0, i.quantity - i.receivedQuantity),
        remaining: i.qtyRemaining ?? 0,
        unitCost: Number(i.unitCost),
      }))
    ),
    extra: rows.map((p) => ({ date: p.purchaseDate, cost: Number(p.shippingCost) + Number(p.importFees) })).filter((e) => e.cost > 0),
  };
}

export function summariseCapital({ lines, extra }: { lines: CapitalLine[]; extra: { date: Date; cost: number }[] }, from: Date | null) {
  const boxPrices = lines.filter(isBoxPrice);
  const counted = lines.filter((l) => !isBoxPrice(l));
  const cost = (l: CapitalLine) => l.quantity * l.unitCost;
  const all = [...counted.map((l) => ({ date: l.date, dated: l.dated, cost: cost(l) })), ...extra.map((e) => ({ ...e, dated: true }))];
  const sum = (list: { cost: number }[]) => list.reduce((a, l) => a + l.cost, 0);
  return {
    paid: sum(all),
    paidInPeriod: sum(from ? all.filter((l) => l.dated && l.date >= from) : all),
    undated: sum(all.filter((l) => !l.dated)),
    onTheWay: counted.reduce((a, l) => a + l.waiting * l.unitCost, 0),
    withoutCost: counted.filter((l) => l.unitCost <= 0).length,
    boxPrices: boxPrices.sort((a, b) => cost(b) - cost(a)),
    /** Part of the stock value that comes from those lots. */
    boxPriceStock: boxPrices.reduce((a, l) => a + l.remaining * l.unitCost, 0),
    dated: all.filter((l) => l.dated),
  };
}
