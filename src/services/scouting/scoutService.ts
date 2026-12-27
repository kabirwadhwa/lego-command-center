/**
 * Scouting — find where a set can be bought below what we can sell it for.
 *
 * Phase 1 (manual): scoutSet() for a set / EAN, results shown and saved to the
 * watchlist by a person.
 * Phase 2 (automation, demo): ScoutRule lists sets + markets + thresholds;
 * runScoutRule() scouts them and puts qualifying offers in "To review".
 * Nothing is ever bought automatically.
 */

import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { lookupSet } from "@/services/pricing/setFacts/setFactsService";
import { prismaFactsStore } from "@/services/pricing/setFacts/catalogCache";
import type { SetFacts } from "@/services/pricing/setFacts/types";
import {
  DemandContext,
  EvaluationSettings,
  Evaluation,
  DEFAULT_SETTINGS,
  evaluateOffer,
  pickReference,
  Reference,
  confidenceRank,
} from "./evaluate";
import { RawOffer, Unverified, scanBrickLink, scanWeb } from "./sources";
import { AdSiteScan, scanAds } from "./classifieds";
import { aiEnabled } from "./aiVerify";
import { unlockerEnabled } from "./pageVerify";
import { brickLinkFactsCache, getKnownPages, saveKnownPages } from "./scoutCache";
import { addUsage } from "./usage";

export interface ScoutOptions extends Partial<EvaluationSettings> {
  countries?: string[];
  hosts?: string[];
  sellerCountries?: string[];
  includeBrickLink?: boolean;
  includeWeb?: boolean;
  condition?: "NEW" | "USED" | "ANY";
  /** Cap on paid unblocker page loads for this scan (radar daily budget). */
  unlockerMax?: number;
  /** Freshness accepted for BrickEconomy facts (radar uses 7 days to save the 100/day quota). */
  factsTtlMs?: number;
  /**
   * Search for new shops only when the last search is older than this; in
   * between, the known shop pages are read again. Default: always search.
   */
  discoverEveryMs?: number;
  /** False when no search may be spent now (daily budget): known pages only. */
  mayDiscover?: boolean;
  /** Longest wait for slow shops and for BrickLink, when a person is waiting. Default: wait for every page. */
  maxWaitMs?: { shops: number; brickLink: number };
}

export interface ScoredOffer extends RawOffer {
  evaluation: Evaluation;
  fingerprint: string;
}

export interface ScoutResult {
  setNumber: string;
  facts: Pick<
    SetFacts,
    "name" | "theme" | "year" | "pieces" | "imageUrl" | "rrp" | "status" | "retirementDate" | "currentValueNew" | "usedValue" | "sourceUrl" | "cacheNote" | "resolutionError"
  > & { retirementSource: string | null; observedAt: string | null };
  reference: Reference & { brickEconomyNew: number | null; brickLinkSoldNew: number | null; ourAvgSale: number | null };
  demand: DemandContext & { velocityPerMonth: number };
  brickLink: { storesWithStock: number; soldNewUnits6m: number; soldError: string | null; skippedNonEur: number; skippedIncomplete: number; complete: boolean; seenUpTo: number | null; loads: number; error: string | null };
  web: { discovered: boolean; queries: number; pagesChecked: number; aiChecked: number; aiEnabled: boolean; unlockerUsed: number; unlockerEnabled: boolean; error: string | null; unverified: Unverified[] };
  /** Marktplaats and 2dehands; empty when not searched. */
  ads: AdSiteScan[];
  offers: ScoredOffer[];
  settings: EvaluationSettings;
}

const DAY = 24 * 3600 * 1000;

export function fingerprintOf(setNumber: string, o: Pick<RawOffer, "source" | "seller" | "condition" | "lotId">): string {
  return `${o.source}|${(o.seller || "").toLowerCase()}${o.lotId ? `#${o.lotId}` : ""}|${setNumber}|${o.condition}`;
}

/** Our own position in a set: stock, inbound purchases, sales in the last 90 days. */
export async function demandFor(setNumber: string): Promise<DemandContext & { avgSale: number | null }> {
  const base = setNumber.replace(/-\d+$/, "");
  const since = new Date(Date.now() - 90 * DAY);
  const [stock, inboundItems, sales] = await Promise.all([
    prisma.inventoryBalance.aggregate({
      where: { productVariant: { product: { setNumber: base } }, inventoryAccount: { type: "COMPANY" } },
      _sum: { quantity: true },
    }),
    prisma.purchaseItem.findMany({
      where: { productVariant: { product: { setNumber: base } }, purchase: { status: { in: ["PENDING", "PARTIALLY_RECEIVED"] } } },
      select: { quantity: true, receivedQuantity: true },
    }),
    prisma.saleItem.findMany({
      where: { productVariant: { product: { setNumber: base } }, sale: { saleDate: { gte: since }, status: "COMPLETED", duplicateOf: null } },
      select: { quantity: true, lineRevenue: true },
    }),
  ]);
  const sold = sales.reduce((a, s) => a + s.quantity, 0);
  const revenue = sales.reduce((a, s) => a + Number(s.lineRevenue), 0);
  return {
    stock: Math.max(0, stock._sum.quantity ?? 0),
    inbound: inboundItems.reduce((a, i) => a + Math.max(0, i.quantity - i.receivedQuantity), 0),
    sold90d: sold,
    avgSale: sold > 0 ? Math.round((revenue / sold) * 100) / 100 : null,
  };
}

/** Plausible price band around a set's value: keeps accessories, parts and placeholder prices out. */
export function priceBand(anchor: number): { minPrice: number | null; maxPrice: number | null } {
  return anchor > 0 ? { minPrice: Math.round(anchor * 0.35), maxPrice: Math.round(anchor * 3) } : { minPrice: null, maxPrice: null };
}

/** Paid page loads of a scan: BrickLink requests (when they go through the unblocker) + blocked shops. */
export function paidLoads(r: Pick<ScoutResult, "brickLink" | "web" | "ads">): number {
  return (unlockerEnabled() ? r.brickLink.loads : 0) + r.web.unlockerUsed + r.ads.reduce((n, s) => n + s.unlockerUsed, 0);
}

/** Scouts one set across BrickLink stores, web shops, Marktplaats and 2dehands. */
export async function scoutSet(input: string, opts: ScoutOptions = {}): Promise<ScoutResult> {
  const settings: EvaluationSettings = {
    sellChannel: opts.sellChannel ?? DEFAULT_SETTINGS.sellChannel,
    targetMarginPct: opts.targetMarginPct ?? DEFAULT_SETTINGS.targetMarginPct,
    shippingPerUnit: opts.shippingPerUnit ?? DEFAULT_SETTINGS.shippingPerUnit,
  };
  const facts = await lookupSet(input, { store: prismaFactsStore, ttlMs: opts.factsTtlMs });
  const setNumber = (facts.setNumber || input).replace(/-\d+$/, "");

  // Plausible price band for this set: keeps accessories, parts and placeholder prices out.
  const anchor = Math.max(facts.rrp ?? 0, facts.currentValueNew ?? 0);
  const wanted = opts.condition ?? "NEW";
  const known = opts.includeWeb === false ? { pages: [], discoveredAt: null } : await getKnownPages(setNumber);
  const searchedRecently = !!opts.discoverEveryMs && !!known.discoveredAt && Date.now() - known.discoveredAt.getTime() < opts.discoverEveryMs;
  const discover = opts.mayDiscover !== false && !searchedRecently;
  const readWeb = opts.includeWeb !== false && (discover || known.pages.length > 0);
  const from = Date.now();
  const [demand, bl, web, ads] = await Promise.all([
    demandFor(setNumber),
    opts.includeBrickLink === false
      ? Promise.resolve(null)
      : scanBrickLink(setNumber, { sellerCountries: opts.sellerCountries, condition: wanted, cache: brickLinkFactsCache, answerBy: opts.maxWaitMs && from + opts.maxWaitMs.brickLink }),
    !readWeb
      ? Promise.resolve(null)
      : scanWeb(setNumber, facts.name, {
          countries: opts.countries?.length ? opts.countries : ["BE", "NL", "DE"],
          hosts: opts.hosts,
          ean: facts.ean ?? null,
          ...priceBand(anchor),
          unlockerMax: opts.unlockerMax,
          condition: wanted,
          knownPages: known.pages,
          answerBy: opts.maxWaitMs && from + opts.maxWaitMs.shops,
          discover,
        }),
    // Read at every scan: ads come and go within hours, and reading them costs no search.
    opts.includeWeb === false
      ? Promise.resolve(null)
      : scanAds(setNumber, {
          setName: facts.name,
          anchor,
          ...priceBand(anchor),
          hosts: opts.hosts,
          unlockerMax: Math.min(4, opts.unlockerMax ?? Infinity),
          answerBy: opts.maxWaitMs && from + opts.maxWaitMs.shops,
        }),
  ]);
  if (web?.pages && (web.pages.length || known.pages.length)) {
    await saveKnownPages(setNumber, known, {
      pages: web.pages,
      dropped: web.unverified.filter((u) => u.status !== "BLOCKED").map((u) => u.url),
      // A failed search is tried again at the next scan.
      discovered: discover && !web.error,
    });
  }

  const refInputs = { brickEconomyNew: facts.currentValueNew, brickLinkSoldNew: bl?.soldNewAvg ?? null, ourAvgSale: demand.avgSale };
  const reference = pickReference(refInputs);
  const usedRef = pickReference({ brickEconomyNew: facts.usedValue, brickLinkSoldNew: bl?.soldUsedAvg ?? null, ourAvgSale: null }, "used");

  const raw = [...(bl?.offers ?? []), ...(web?.offers ?? []), ...(ads?.offers ?? [])].filter((o) => wanted === "ANY" || o.condition === wanted);

  const offers: ScoredOffer[] = raw
    .map((o) => {
      const ref = o.condition === "USED" ? usedRef : reference;
      return {
        ...o,
        fingerprint: fingerprintOf(setNumber, o),
        evaluation: evaluateOffer(o, ref, demand, settings),
      };
    })
    .sort(
      (a, b) =>
        Number(a.availability === "OUT_OF_STOCK") - Number(b.availability === "OUT_OF_STOCK") || a.askPrice - b.askPrice
    );

  return {
    setNumber,
    facts: {
      name: facts.name,
      theme: facts.theme,
      year: facts.year,
      pieces: facts.pieces,
      imageUrl: facts.imageUrl ?? null,
      rrp: facts.rrp,
      status: facts.status,
      retirementDate: facts.retirementDate,
      retirementSource: facts.retirementDate || facts.status !== "UNKNOWN" ? "BrickEconomy" : null,
      observedAt: facts.fetchedAt ?? null,
      currentValueNew: facts.currentValueNew,
      usedValue: facts.usedValue,
      sourceUrl: facts.sourceUrl,
      cacheNote: facts.cacheNote ?? null,
      resolutionError: facts.resolutionError,
    },
    reference: { ...reference, ...refInputs },
    demand: { stock: demand.stock, inbound: demand.inbound, sold90d: demand.sold90d, velocityPerMonth: Math.round((demand.sold90d / 3) * 10) / 10 },
    brickLink: {
      storesWithStock: bl?.storesWithStock ?? 0,
      soldNewUnits6m: bl?.soldNewUnits ?? 0,
      soldError: bl?.soldError ?? null,
      skippedNonEur: bl?.skippedNonEur ?? 0,
      skippedIncomplete: bl?.skippedIncomplete ?? 0,
      complete: bl?.complete !== false,
      seenUpTo: bl?.seenUpTo ?? null,
      loads: bl?.loads ?? 0,
      error: bl?.error ?? null,
    },
    web: {
      discovered: !!web && discover,
      queries: web?.queries ?? 0,
      pagesChecked: web?.pagesChecked ?? 0,
      aiChecked: web?.aiChecked ?? 0,
      aiEnabled: aiEnabled(),
      unlockerUsed: web?.unlockerUsed ?? 0,
      unlockerEnabled: web?.unlockerEnabled ?? false,
      error: web?.error ?? null,
      unverified: [...(web?.unverified ?? []), ...(ads?.unverified ?? [])],
    },
    ads: ads?.sites ?? [],
    offers,
    settings,
  };
}

/* ------------------------------------------------------------------ */
/* Watchlist                                                           */
/* ------------------------------------------------------------------ */

const dec = (n: number | null | undefined) => (n === null || n === undefined ? null : new Prisma.Decimal(n.toFixed(2)));

export async function saveOffer(
  result: Pick<ScoutResult, "setNumber" | "facts">,
  offer: ScoredOffer,
  meta: { status?: string; origin?: "MANUAL" | "AUTO"; ruleId?: string | null }
): Promise<{ id: string; created: boolean }> {
  const e = offer.evaluation;
  const data = {
    setNumber: result.setNumber,
    name: result.facts.name,
    imageUrl: result.facts.imageUrl,
    source: offer.source,
    seller: offer.seller,
    host: offer.host,
    country: offer.country,
    url: offer.url,
    condition: offer.condition,
    askPrice: dec(offer.askPrice)!,
    currency: offer.currency,
    quantityAvailable: offer.quantityAvailable,
    referencePrice: dec(e.referencePrice),
    referenceBasis: e.referenceBasis,
    discountPct: e.discountPct,
    expectedProfit: dec(e.expectedProfit),
    maxBuyPrice: dec(e.maxBuyPrice),
    suggestedQty: e.suggestedQty,
    maxBudget: dec(e.maxBudget),
    confidence: e.confidence,
    verdict: e.verdict,
    reasons: [offer.evidence, offer.checkedAt ? `checked ${offer.checkedAt.slice(0, 16).replace("T", " ")} UTC` : null, ...e.reasons].filter(Boolean).join(" · "),
    observedAt: new Date(),
  };
  const existing = await prisma.scoutItem.findUnique({ where: { fingerprint: offer.fingerprint }, select: { id: true, status: true } });
  if (existing) {
    // Refresh the numbers; a decision already taken stays.
    await prisma.scoutItem.update({ where: { id: existing.id }, data });
    return { id: existing.id, created: false };
  }
  const row = await prisma.scoutItem.create({
    data: {
      ...data,
      fingerprint: offer.fingerprint,
      status: meta.status ?? "WATCHLIST",
      origin: meta.origin ?? "MANUAL",
      ruleId: meta.ruleId ?? null,
    },
  });
  return { id: row.id, created: true };
}

export const SCOUT_STATUSES = ["WATCHLIST", "TO_REVIEW", "APPROVED", "REJECTED"] as const;

/* ------------------------------------------------------------------ */
/* Phase 2: rules (demo)                                               */
/* ------------------------------------------------------------------ */

export function splitList(s: string | null | undefined): string[] {
  return (s ?? "")
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export interface RuleRunSummary {
  runId: string;
  setsScouted: number;
  webQueries: number;
  offersSeen: number;
  itemsCreated: number;
  qualifying: number;
  errors: string[];
}

type Rule = Awaited<ReturnType<typeof prisma.scoutRule.findUniqueOrThrow>>;

/** Runs one rule: scouts its sets and puts qualifying offers in "To review". */
export async function runScoutRule(rule: Rule, trigger: "MANUAL" | "SCHEDULE"): Promise<RuleRunSummary> {
  const run = await prisma.scoutRun.create({ data: { ruleId: rule.id, trigger } });
  const sets = splitList(rule.setNumbers).slice(0, Math.max(1, rule.maxSetsPerRun));
  const s: RuleRunSummary = { runId: run.id, setsScouted: 0, webQueries: 0, offersSeen: 0, itemsCreated: 0, qualifying: 0, errors: [] };
  for (const set of sets) {
    try {
      const res = await scoutSet(set, {
        countries: splitList(rule.countries),
        hosts: splitList(rule.hosts),
        sellerCountries: splitList(rule.sellerCountries),
        includeBrickLink: rule.includeBrickLink,
        includeWeb: rule.includeWeb,
        sellChannel: rule.sellChannel,
        targetMarginPct: rule.targetMarginPct,
      });
      await addUsage({ braveQueries: res.web.queries, unlockerLoads: paidLoads(res) });
      s.setsScouted++;
      s.webQueries += res.web.queries;
      s.offersSeen += res.offers.length;
      if (res.web.error && rule.includeWeb) s.errors.push(`${set}: ${res.web.error}`);
      if (res.brickLink.error) s.errors.push(`${set}: ${res.brickLink.error}`);
      for (const o of res.offers) {
        const e = o.evaluation;
        const ok =
          e.verdict === "BUY" &&
          (e.discountPct ?? -1) >= rule.minDiscountPct &&
          (rule.maxUnitPrice === null || o.askPrice <= rule.maxUnitPrice) &&
          confidenceRank(e.confidence) >= confidenceRank(rule.minConfidence);
        if (!ok) continue;
        s.qualifying++;
        const saved = await saveOffer(res, o, { status: "TO_REVIEW", origin: "AUTO", ruleId: rule.id });
        if (saved.created) s.itemsCreated++;
      }
    } catch (err) {
      // One set that fails must not stop the others.
      s.errors.push(`${set}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  await prisma.scoutRun.update({
    where: { id: run.id },
    data: {
      status: sets.length > 0 && s.setsScouted === 0 ? "ERROR" : "OK",
      finishedAt: new Date(),
      setsScouted: s.setsScouted,
      webQueries: s.webQueries,
      offersSeen: s.offersSeen,
      itemsCreated: s.itemsCreated,
      error: s.errors.length ? s.errors.slice(0, 5).join(" | ").slice(0, 1000) : null,
    },
  });
  await prisma.scoutRule.update({
    where: { id: rule.id },
    data: { lastRunAt: new Date(), lastRunSummary: JSON.stringify(s) },
  });
  return s;
}

/**
 * Runs every active rule whose interval has elapsed. Claims each rule by
 * moving lastRunAt first, so two callers (cron + page visit) never run the
 * same rule twice.
 */
export async function runDueRules(trigger: "SCHEDULE" | "MANUAL" = "SCHEDULE"): Promise<RuleRunSummary[]> {
  // Runs cut off by a restart would otherwise show as running for ever.
  await prisma.scoutRun.updateMany({
    where: { status: "RUNNING", startedAt: { lt: new Date(Date.now() - 2 * 3600 * 1000) } },
    data: { status: "ERROR", finishedAt: new Date(), error: "Interrupted (the server restarted)" },
  });
  const rules = await prisma.scoutRule.findMany({ where: { active: true } });
  const out: RuleRunSummary[] = [];
  for (const rule of rules) {
    const due = new Date(Date.now() - rule.intervalHours * 3600 * 1000);
    const claimed = await prisma.scoutRule.updateMany({
      where: { id: rule.id, OR: [{ lastRunAt: null }, { lastRunAt: { lt: due } }] },
      data: { lastRunAt: new Date() },
    });
    if (claimed.count === 0) continue;
    try {
      out.push(await runScoutRule(rule, trigger));
    } catch (err) {
      console.error(`[scout-rule] ${rule.name}:`, err);
    }
  }
  return out;
}
