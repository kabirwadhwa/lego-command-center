/**
 * Scouting maths — pure functions, no I/O.
 *
 * An offer (someone selling set X for €P) is judged against what we expect to
 * sell it for ourselves, after the selling channel's fees. Every number is
 * shown with how it was obtained; nothing is invented. Shipping to us is not
 * known per offer, so it is a visible input (default €0), not a hidden guess.
 */

import { getFeeStructure } from "@/services/pricing/feeService";

export type Confidence = "HIGH" | "MEDIUM" | "LOW";
export type Verdict = "BUY" | "MAYBE" | "PASS";

export interface ReferencePrices {
  /** BrickEconomy current value, new/sealed (EUR). */
  brickEconomyNew: number | null;
  /** BrickLink 6-month sold average, new (EUR, qty-weighted). */
  brickLinkSoldNew: number | null;
  /** Our own average realised sale price (EUR) over the window. */
  ourAvgSale: number | null;
}

export interface Reference {
  price: number | null;
  basis: string;
  /** Number of independent reference sources that agree within 25%. */
  agreeing: number;
}

/** Picks the selling reference: BrickEconomy, else BrickLink sold, else our own sales. */
export function pickReference(r: ReferencePrices): Reference {
  const candidates: Array<[number | null, string]> = [
    [r.brickEconomyNew, "BrickEconomy value (new)"],
    [r.brickLinkSoldNew, "BrickLink 6-month sold average (new)"],
    [r.ourAvgSale, "Our average sale price"],
  ];
  const known = candidates.filter((c): c is [number, string] => c[0] !== null && c[0] > 0);
  if (known.length === 0) return { price: null, basis: "No reference price", agreeing: 0 };
  const [price, basis] = known[0];
  const agreeing = known.filter(([p]) => Math.abs(p - price) / price <= 0.25).length;
  return { price, basis, agreeing };
}

export interface DemandContext {
  /** Units on hand that can be sold (company stock). */
  stock: number;
  /** Units bought but not yet received. */
  inbound: number;
  /** Units sold in the last 90 days. */
  sold90d: number;
}

/** Months of sales we aim to have covered after a purchase. */
export const COVER_MONTHS = 3;

/**
 * How many to buy: enough to cover COVER_MONTHS of sales, minus what we hold
 * and what is already on its way. No sales history -> 1 test unit.
 */
export function suggestQuantity(ctx: DemandContext, available: number | null): { qty: number; why: string } {
  const perMonth = ctx.sold90d / 3;
  let qty: number;
  let why: string;
  if (ctx.sold90d === 0) {
    qty = ctx.stock + ctx.inbound > 0 ? 0 : 1;
    why = qty === 0 ? "No sales in 90 days and we already hold stock" : "No sales history — 1 test unit";
  } else {
    const need = Math.ceil(perMonth * COVER_MONTHS) - ctx.stock - ctx.inbound;
    qty = Math.max(0, need);
    why = `Sells ~${perMonth.toFixed(1)}/month; ${COVER_MONTHS} months cover minus ${ctx.stock} in stock and ${ctx.inbound} inbound`;
  }
  if (available !== null && available >= 0 && qty > available) {
    qty = available;
    why += ` (capped at ${available} available)`;
  }
  return { qty, why };
}

export interface OfferInput {
  askPrice: number;
  currency: string;
  /** How the price was proven: a BrickLink lot price or the live product page. */
  priceFrom: "LISTING" | "PAGE";
  /** True when the set number is confirmed in the offer title/URL. */
  exactMatch: boolean;
  quantityAvailable: number | null;
  availability?: "IN_STOCK" | "OUT_OF_STOCK" | "PREORDER" | "UNKNOWN";
}

export interface EvaluationSettings {
  /** Channel we expect to resell on; its fees are deducted. */
  sellChannel: string;
  /** Minimum margin on the resale price we want to keep, e.g. 20 (%). */
  targetMarginPct: number;
  /** Inbound shipping per unit, if known (default 0). */
  shippingPerUnit: number;
}

export const DEFAULT_SETTINGS: EvaluationSettings = { sellChannel: "SHOPIFY", targetMarginPct: 20, shippingPerUnit: 0 };

export interface Evaluation {
  referencePrice: number | null;
  referenceBasis: string;
  netResale: number | null;
  discountPct: number | null;
  expectedProfit: number | null;
  maxBuyPrice: number | null;
  suggestedQty: number;
  maxBudget: number | null;
  confidence: Confidence;
  verdict: Verdict;
  reasons: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function evaluateOffer(
  offer: OfferInput,
  ref: Reference,
  ctx: DemandContext,
  settings: EvaluationSettings = DEFAULT_SETTINGS
): Evaluation {
  const reasons: string[] = [];
  const fees = getFeeStructure(settings.sellChannel);

  if (offer.currency !== "EUR") {
    return {
      referencePrice: ref.price,
      referenceBasis: ref.basis,
      netResale: null,
      discountPct: null,
      expectedProfit: null,
      maxBuyPrice: null,
      suggestedQty: 0,
      maxBudget: null,
      confidence: "LOW",
      verdict: "PASS",
      reasons: [`Priced in ${offer.currency}, not EUR — not compared`],
    };
  }

  const netResale =
    ref.price !== null ? r2(ref.price * (1 - fees.variableFeePct) - fees.fixedFee - fees.estimatedShipping) : null;
  const landed = offer.askPrice + settings.shippingPerUnit;
  const discountPct = ref.price ? Math.round(((ref.price - offer.askPrice) / ref.price) * 1000) / 10 : null;
  const expectedProfit = netResale !== null ? r2(netResale - landed) : null;
  const maxBuyPrice =
    ref.price !== null && netResale !== null
      ? r2(netResale - ref.price * (settings.targetMarginPct / 100) - settings.shippingPerUnit)
      : null;

  // Confidence: how much we trust the comparison, not the deal.
  let score = 0;
  if (ref.agreeing >= 2) score += 2;
  else if (ref.agreeing === 1) score += 1;
  score += 1; // every shown price is proven (BrickLink lot or live product page)
  if (offer.exactMatch) score += 1;
  const confidence: Confidence = score >= 4 ? "HIGH" : score >= 2 ? "MEDIUM" : "LOW";
  if (ref.agreeing >= 2) reasons.push("Reference confirmed by 2+ sources");
  if (offer.availability === "PREORDER") reasons.push("Pre-order");
  if (offer.availability === "UNKNOWN") reasons.push("Page does not state stock");
  if (!offer.exactMatch) reasons.push("Set number not confirmed in the listing");

  const q = suggestQuantity(ctx, offer.quantityAvailable);
  reasons.push(q.why);

  let verdict: Verdict = "PASS";
  if (offer.availability === "OUT_OF_STOCK") {
    reasons.push("Out of stock at this shop right now");
  } else if (ref.price === null) {
    reasons.push("No reference price — cannot judge");
  } else if (maxBuyPrice !== null && landed <= maxBuyPrice) {
    verdict = "BUY";
    reasons.push(`€${landed.toFixed(2)} is at or under the max buy price €${maxBuyPrice.toFixed(2)}`);
  } else if (expectedProfit !== null && expectedProfit > 0) {
    verdict = "MAYBE";
    reasons.push(`Profitable (€${expectedProfit.toFixed(2)}/unit) but under the ${settings.targetMarginPct}% target margin`);
  } else {
    reasons.push("No profit after selling fees at the reference price");
  }

  const qty = verdict === "PASS" ? 0 : q.qty;
  return {
    referencePrice: ref.price,
    referenceBasis: ref.basis,
    netResale,
    discountPct,
    expectedProfit,
    maxBuyPrice,
    suggestedQty: qty,
    maxBudget: maxBuyPrice !== null && qty > 0 ? r2(qty * Math.min(maxBuyPrice, landed)) : null,
    confidence,
    verdict,
    reasons,
  };
}

/* ------------------------------------------------------------------ */
/* Price extraction from search results                                */
/* ------------------------------------------------------------------ */

/** "€ 1.299,99" / "€49,99" / "49,99 €" / "EUR 49.99" -> number. First match wins. */
export function parseEuroPrice(text: string): number | null {
  const num = String.raw`\d{1,3}(?:[.\s]\d{3})+(?:,\d{2})?|\d+(?:[.,]\d{2})?`;
  const re = new RegExp(`(?:€|EUR)\\s?(${num})(?![\\d])|(${num})\\s?(?:€|EUR)`, "i");
  const m = text.match(re);
  if (!m) return null;
  let s = (m[1] ?? m[2] ?? "").replace(/\s/g, "");
  if (/,\d{2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/\.\d{3}$/.test(s)) s = s.replace(/\./g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** True when the set number appears as a whole token in the text. */
export function mentionsSet(text: string, setNumber: string): boolean {
  const base = setNumber.replace(/-\d+$/, "");
  return new RegExp(`(^|[^\\d])${base}([^\\d]|$)`).test(text);
}

export function confidenceRank(c: string): number {
  return c === "HIGH" ? 3 : c === "MEDIUM" ? 2 : 1;
}
