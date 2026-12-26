/**
 * Radar universe: which sets the automation keeps scouting, and how often.
 *
 * Sources (a set can have several):
 *   PINNED      added by hand
 *   BESTSELLER  sold by us in the last 90 days
 *   LOW_STOCK   sells, but stock covers < 1 month
 *   CATALOG     in our product catalogue / Shopify store
 *   SCOUTED     searched manually in Scouting before
 * plus, from BrickEconomy facts, RETIRING (retiring soon) and RETIRED.
 *
 * Each set gets a score (see scoreSet). The highest scores form the HOT group
 * (scanned most often), then WARM, then COLD. Pinned sets are always HOT.
 * BrickEconomy facts come from the cache; at most `dailyFactsCap` sets per day
 * are refreshed from the API (quota 100/day is shared with Pricing).
 */

import prisma from "@/lib/prisma";
import { lookupSet } from "@/services/pricing/setFacts/setFactsService";
import { prismaFactsStore } from "@/services/pricing/setFacts/catalogCache";
import type { SetFacts } from "@/services/pricing/setFacts/types";
import { splitList } from "../scoutService";

export type Tier = "HOT" | "WARM" | "COLD" | "OFF";

export interface ScoreInput {
  pinned: boolean;
  status: string | null;
  retirementDate: string | null;
  rrp: number | null;
  valueNew: number | null;
  forecast2y: number | null;
  sold90d: number;
  stock: number;
  now?: Date;
}

const MONTH = 30.44 * 24 * 3600 * 1000;

/**
 * Opportunity potential, 0–100 (pinned adds 100). Plain additive points so the
 * "why" can be shown next to every set.
 */
export function scoreSet(i: ScoreInput): { score: number; notes: string[] } {
  const now = i.now ?? new Date();
  const notes: string[] = [];
  let s = 0;
  if (i.pinned) {
    s += 100;
    notes.push("pinned +100");
  }
  if (i.status === "RETIRED") {
    const t = i.retirementDate ? Date.parse(i.retirementDate) : NaN;
    const months = Number.isFinite(t) ? (now.getTime() - t) / MONTH : null;
    if (months !== null && months <= 18) {
      s += 30;
      notes.push(`retired ${Math.max(0, Math.round(months))} mo ago +30`);
    } else {
      s += 12;
      notes.push("retired +12");
    }
  } else if (i.status === "RETIRING_SOON") {
    s += 25;
    notes.push("retiring soon +25");
  } else if (i.status === "RETAIL") {
    s += 4;
    notes.push("at retail +4");
  }
  if (i.rrp && i.valueNew && i.rrp > 0) {
    const gap = i.valueNew / i.rrp - 1;
    if (gap > 0) {
      const p = Math.min(25, Math.round(gap * 50));
      s += p;
      notes.push(`value ${Math.round(gap * 100)}% over RRP +${p}`);
    }
  }
  if (i.forecast2y && i.valueNew && i.valueNew > 0) {
    const g = i.forecast2y / i.valueNew - 1;
    if (g > 0) {
      const p = Math.min(15, Math.round(g * 30));
      s += p;
      notes.push(`2y forecast +${Math.round(g * 100)}% +${p}`);
    }
  }
  if (i.sold90d > 0) {
    const p = Math.min(20, i.sold90d * 2);
    s += p;
    notes.push(`we sold ${i.sold90d} in 90d +${p}`);
    if (i.stock < i.sold90d / 3) {
      s += 10;
      notes.push(`stock ${i.stock} < 1 month +10`);
    }
  }
  return { score: s, notes };
}

/** Theme include/exclude filter. Case-insensitive substring match. */
export function themeAllowed(theme: string | null, include: string | null, exclude: string | null): boolean {
  const t = (theme ?? "").toLowerCase();
  const inc = splitThemes(include);
  const exc = splitThemes(exclude);
  if (exc.some((x) => t.includes(x))) return false;
  if (inc.length && !inc.some((x) => t.includes(x))) return false;
  return true;
}

function splitThemes(s: string | null): string[] {
  return (s ?? "")
    .split(/[,;\n]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

/** Assigns tiers by rank. Pinned first, then score. Excluded / filtered sets are OFF. */
export function assignTiers<T extends { setNumber: string; score: number; pinned: boolean; off: boolean }>(
  sets: T[],
  hotSize: number,
  warmSize: number
): Map<string, Tier> {
  const out = new Map<string, Tier>();
  const ranked = sets.filter((s) => !s.off).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score || a.setNumber.localeCompare(b.setNumber));
  ranked.forEach((s, idx) => {
    if (s.pinned || idx < hotSize) out.set(s.setNumber, "HOT");
    else if (idx < hotSize + warmSize) out.set(s.setNumber, "WARM");
    else out.set(s.setNumber, "COLD");
  });
  for (const s of sets) if (s.off) out.set(s.setNumber, "OFF");
  return out;
}

export function tierHours(tier: Tier, st: { hotHours: number; warmHours: number; coldHours: number }): number | null {
  if (tier === "HOT") return st.hotHours;
  if (tier === "WARM") return st.warmHours;
  if (tier === "COLD") return st.coldHours > 0 ? st.coldHours : null;
  return null;
}

const DAY = 24 * 3600 * 1000;
const FACTS_FRESH_MS = 7 * DAY;

const isSetNumber = (s: string) => /^\d{3,7}$/.test(s);

/** Collects candidates and our own signals (sales, stock) per base set number. */
async function collectCandidates(): Promise<Map<string, { sources: Set<string>; sold90d: number; stock: number; name: string | null; theme: string | null }>> {
  const map = new Map<string, { sources: Set<string>; sold90d: number; stock: number; name: string | null; theme: string | null }>();
  const add = (n: string | null | undefined, source: string, extra?: { name?: string | null; theme?: string | null }) => {
    const k = (n ?? "").trim().replace(/-\d+$/, "");
    if (!isSetNumber(k)) return null;
    let e = map.get(k);
    if (!e) map.set(k, (e = { sources: new Set(), sold90d: 0, stock: 0, name: null, theme: null }));
    e.sources.add(source);
    if (extra?.name && !e.name) e.name = extra.name;
    if (extra?.theme && !e.theme) e.theme = extra.theme;
    return e;
  };

  const since = new Date(Date.now() - 90 * DAY);
  const [products, shopify, sales, balances, scouted, existing] = await Promise.all([
    prisma.product.findMany({ select: { setNumber: true, name: true, theme: true } }),
    prisma.shopifyStoreVariant.findMany({ where: { setNumber: { not: null } }, select: { setNumber: true } }),
    prisma.saleItem.findMany({
      where: { sale: { saleDate: { gte: since }, status: "COMPLETED", duplicateOf: null } },
      select: { quantity: true, productVariant: { select: { product: { select: { setNumber: true } } } } },
    }),
    prisma.inventoryBalance.findMany({
      where: { inventoryAccount: { type: "COMPANY" } },
      select: { quantity: true, productVariant: { select: { product: { select: { setNumber: true } } } } },
    }),
    prisma.scoutItem.findMany({ distinct: ["setNumber"], select: { setNumber: true } }),
    prisma.radarSet.findMany({ where: { pinned: true }, select: { setNumber: true } }),
  ]);
  for (const p of products) add(p.setNumber, "CATALOG", { name: p.name, theme: p.theme });
  for (const v of shopify) add(v.setNumber, "CATALOG");
  for (const s of scouted) add(s.setNumber, "SCOUTED");
  for (const r of existing) add(r.setNumber, "PINNED");
  for (const s of sales) {
    const e = add(s.productVariant?.product?.setNumber, "BESTSELLER");
    if (e) e.sold90d += s.quantity;
  }
  for (const b of balances) {
    const k = (b.productVariant?.product?.setNumber ?? "").replace(/-\d+$/, "");
    const e = map.get(k);
    if (e) e.stock += Math.max(0, b.quantity);
  }
  for (const e of map.values()) if (e.sold90d > 0 && e.stock < e.sold90d / 3) e.sources.add("LOW_STOCK");
  return map;
}

export interface RebuildSummary {
  candidates: number;
  factsFetched: number;
  factsFromCache: number;
  hot: number;
  warm: number;
  cold: number;
  off: number;
}

type Settings = Awaited<ReturnType<typeof prisma.radarSettings.findUniqueOrThrow>>;

/**
 * Rebuilds the radar list: candidates → facts → score → tier → next scan time.
 * `spendFacts(n)` is asked before each paid BrickEconomy call and returns false
 * once the daily cap is reached.
 */
export async function rebuildRadar(settings: Settings, spendFacts: () => Promise<boolean>): Promise<RebuildSummary> {
  const cands = await collectCandidates();
  const existing = new Map((await prisma.radarSet.findMany()).map((r) => [r.setNumber, r]));
  for (const k of existing.keys()) if (!cands.has(k) && existing.get(k)!.pinned) cands.set(k, { sources: new Set(["PINNED"]), sold90d: 0, stock: 0, name: null, theme: null });

  // Facts: cache first; refresh the most valuable stale ones within the daily cap.
  const facts = new Map<string, { f: SetFacts; at: Date } | null>();
  let fromCache = 0;
  let fetched = 0;
  const stale: string[] = [];
  for (const k of cands.keys()) {
    const got = await prismaFactsStore.get(k);
    const c = got ? { f: got.facts, at: got.fetchedAt } : null;
    facts.set(k, c);
    if (c) fromCache++;
    const fresh = c?.f.resolutionError ? 30 * DAY : FACTS_FRESH_MS; // not-found answers do not change
    if (!c || Date.now() - c.at.getTime() > fresh) stale.push(k);
  }
  const priority = (k: string) => {
    const c = cands.get(k)!;
    const r = existing.get(k);
    return (r?.pinned ? 1000 : 0) + c.sold90d * 10 + (r?.score ?? 0) + (facts.get(k) ? 0 : 5);
  };
  stale.sort((a, b) => priority(b) - priority(a));
  for (const k of stale) {
    if (!(await spendFacts())) break;
    try {
      const f = await lookupSet(k, { store: prismaFactsStore, forceRefresh: true });
      facts.set(k, { f, at: new Date() });
      fetched++;
    } catch {
      /* keep cached */
    }
  }

  // Score.
  const rows = [...cands.entries()].map(([k, c]) => {
    const r = existing.get(k);
    const f = facts.get(k)?.f ?? null;
    const pinned = r?.pinned ?? false;
    const theme = f?.theme ?? c.theme ?? r?.theme ?? null;
    const status = f?.status ?? r?.status ?? null;
    const sources = new Set(c.sources);
    if (status === "RETIRING_SOON") sources.add("RETIRING");
    if (status === "RETIRED") sources.add("RETIRED");
    if (pinned) sources.add("PINNED");
    const sc = scoreSet({
      pinned,
      status,
      retirementDate: f?.retirementDate ?? r?.retirementDate ?? null,
      rrp: f?.rrp ?? r?.rrp ?? null,
      valueNew: f?.currentValueNew ?? r?.valueNew ?? null,
      forecast2y: f?.forecast2yNew ?? r?.forecast2y ?? null,
      sold90d: c.sold90d,
      stock: c.stock,
    });
    const off = (r?.excluded ?? false) || (!pinned && !themeAllowed(theme, settings.includeThemes, settings.excludeThemes));
    return { k, c, r, f, pinned, theme, status, sources, sc, off, setNumber: k, score: sc.score };
  });
  const tiers = assignTiers(rows, settings.hotSize, settings.warmSize);

  const now = Date.now();
  const sum: RebuildSummary = { candidates: rows.length, factsFetched: fetched, factsFromCache: fromCache, hot: 0, warm: 0, cold: 0, off: 0 };
  let stagger = 0;
  for (const x of rows) {
    const tier = tiers.get(x.k) ?? "COLD";
    sum[tier.toLowerCase() as "hot" | "warm" | "cold" | "off"]++;
    const hours = tierHours(tier, settings);
    // New or newly-promoted sets are due soon (staggered); others keep their schedule, capped by the tier interval.
    let next: Date | null = null;
    if (hours !== null) {
      const cap = new Date(now + hours * 3600 * 1000);
      const cur = x.r?.nextScanAt ?? null;
      next = !cur || cur > cap ? new Date(now + (stagger++ % 48) * 60 * 1000) : cur;
      if (x.r?.lastScanAt && !cur) next = new Date(x.r.lastScanAt.getTime() + hours * 3600 * 1000);
    }
    const data = {
      name: x.f?.name ?? x.c.name ?? x.r?.name ?? null,
      theme: x.theme,
      imageUrl: x.f?.imageUrl ?? x.r?.imageUrl ?? null,
      sources: [...x.sources].sort().join(","),
      status: x.status,
      retirementDate: x.f?.retirementDate ?? x.r?.retirementDate ?? null,
      rrp: x.f?.rrp ?? x.r?.rrp ?? null,
      valueNew: x.f?.currentValueNew ?? x.r?.valueNew ?? null,
      forecast2y: x.f?.forecast2yNew ?? x.r?.forecast2y ?? null,
      sold90d: x.c.sold90d,
      stock: x.c.stock,
      score: x.sc.score,
      scoreNotes: x.sc.notes.join(" · ") || "no signals yet",
      tier,
      factsAt: facts.get(x.k)?.at ?? x.r?.factsAt ?? null,
      nextScanAt: next,
    };
    await prisma.radarSet.upsert({ where: { setNumber: x.k }, create: { setNumber: x.k, ...data }, update: data });
  }
  return sum;
}

/** Pins sets by hand (pasted codes). Returns the codes accepted. */
export async function pinSets(input: string): Promise<string[]> {
  const codes = [...new Set(splitList(input).map((c) => c.replace(/-\d+$/, "")).filter(isSetNumber))];
  for (const k of codes) {
    await prisma.radarSet.upsert({
      where: { setNumber: k },
      create: { setNumber: k, pinned: true, sources: "PINNED", tier: "HOT", nextScanAt: new Date(), score: 100 },
      update: { pinned: true, excluded: false, tier: "HOT", nextScanAt: new Date() },
    });
  }
  return codes;
}
