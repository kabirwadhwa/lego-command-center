/**
 * Radar — the automation that keeps scouting.
 *
 * Every tick (in-process scheduler every 15 min, or POST /api/cron/scout):
 *   1. take the lock (two ticks never overlap)
 *   2. rebuild the set list once a day (universe.ts)
 *   3. scan the sets that are due — HOT first, then WARM, then COLD — within
 *      the daily Brave / Bright Data budgets
 *   4. for every offer that passes the rules: remember it; if it is NEW or its
 *      price DROPPED, queue it for review and alert (BUY = instant, MAYBE = daily digest)
 *   5. open offers that disappeared are re-checked and marked "gone"
 *   6. send the daily digest at the chosen hour (Europe/Brussels)
 * Prices are proven live during the scan itself (see sources.ts), so an alert
 * is never older than that scan. Nothing is ever bought automatically.
 */

import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { scoutSet, saveOffer, splitList, ScoredOffer, ScoutResult } from "../scoutService";
import { confidenceRank } from "../evaluate";
import { verifyPage, unlockerEnabled } from "../pageVerify";
import { rebuildRadar, tierHours, Tier, RebuildSummary } from "./universe";
import { AlertOffer, sendAlert } from "./alerts";

export type RadarSettingsRow = Awaited<ReturnType<typeof prisma.radarSettings.findUniqueOrThrow>>;

const HOUR = 3600 * 1000;
const LOCK_MS = 25 * 60 * 1000;
/** A price must fall at least this much (relative) to count as a drop. */
const DROP = 0.02;
/** BrickLink requests per set when it goes through the unblocker (search, listings, price guide). */
const BRICKLINK_UNLOCKER_LOADS = 3;

export async function getSettings(): Promise<RadarSettingsRow> {
  return prisma.radarSettings.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} });
}

export const today = (d = new Date()) => d.toISOString().slice(0, 10);

export async function getUsage(day = today()) {
  return prisma.radarUsage.upsert({ where: { day }, create: { day }, update: {} });
}

async function addUsage(delta: Partial<Record<"braveQueries" | "unlockerLoads" | "factsCalls" | "setsScanned" | "alerts", number>>) {
  const day = today();
  const inc = Object.fromEntries(Object.entries(delta).filter(([, v]) => v).map(([k, v]) => [k, { increment: v }]));
  await prisma.radarUsage.upsert({ where: { day }, create: { day, ...delta }, update: inc });
}

/** True when the offer is worth a person's attention under the radar rules. */
export function qualifies(o: ScoredOffer, st: Pick<RadarSettingsRow, "minDiscountPct" | "minProfit" | "maxUnitPrice" | "minConfidence">): boolean {
  const e = o.evaluation;
  if (e.verdict === "PASS") return false;
  if (o.availability === "OUT_OF_STOCK") return false;
  if ((e.discountPct ?? -Infinity) < st.minDiscountPct) return false;
  if ((e.expectedProfit ?? -Infinity) < st.minProfit) return false;
  if (st.maxUnitPrice !== null && o.askPrice > st.maxUnitPrice) return false;
  return confidenceRank(e.confidence) >= confidenceRank(st.minConfidence);
}

/** NEW (never seen, or seen gone), PRICE_DROP (≥2% under last seen), or null (nothing new). */
export function changeKind(
  existing: { gone: boolean; lastSeenPrice: number | null; alertedPrice: number | null } | null,
  price: number
): "NEW" | "PRICE_DROP" | null {
  if (!existing || existing.gone) return "NEW";
  const ref = existing.alertedPrice ?? existing.lastSeenPrice;
  if (ref !== null && price < ref * (1 - DROP)) return "PRICE_DROP";
  return null;
}

export function brusselsHour(d = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", hour: "numeric", hourCycle: "h23" }).format(d));
}

export interface TickSummary {
  runId: string | null;
  status: "OK" | "ERROR" | "SKIPPED";
  note: string | null;
  rebuild: RebuildSummary | null;
  setsScanned: number;
  braveQueries: number;
  unlockerLoads: number;
  offersSeen: number;
  newOrDropped: number;
  goneMarked: number;
  alertsSent: number;
  errors: string[];
}

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

/** Scans one set and applies change detection. Mutates the tick summary. */
async function scanOne(
  setNumber: string,
  tier: Tier,
  st: RadarSettingsRow,
  budget: { brave: number; unlocker: number },
  sum: TickSummary,
  instant: AlertOffer[]
): Promise<void> {
  const countries = splitList(st.countries);
  const useWeb = budget.brave >= countries.length && countries.length > 0;
  const blViaUnlocker = unlockerEnabled();
  const useBrickLink = !blViaUnlocker || budget.unlocker >= BRICKLINK_UNLOCKER_LOADS;
  const scanStart = new Date();

  const res: ScoutResult = await scoutSet(setNumber, {
    countries,
    sellerCountries: splitList(st.sellerCountries),
    includeWeb: useWeb,
    includeBrickLink: useBrickLink,
    sellChannel: st.sellChannel,
    targetMarginPct: st.targetMarginPct,
    factsTtlMs: 7 * 24 * HOUR,
    unlockerMax: Math.max(0, budget.unlocker - (useBrickLink && blViaUnlocker ? BRICKLINK_UNLOCKER_LOADS : 0)),
  });

  const brave = res.web.queries;
  const unl = res.web.unlockerUsed + (useBrickLink && blViaUnlocker ? BRICKLINK_UNLOCKER_LOADS : 0);
  budget.brave -= brave;
  budget.unlocker -= unl;
  sum.braveQueries += brave;
  sum.unlockerLoads += unl;
  sum.setsScanned++;
  sum.offersSeen += res.offers.length;
  if (res.brickLink.error) sum.errors.push(`${setNumber}: ${res.brickLink.error}`);
  if (res.web.error && res.web.queries > 0) sum.errors.push(`${setNumber}: ${res.web.error}`);

  const seenFingerprints = new Set<string>();
  const good = res.offers.filter((o) => qualifies(o, st));
  for (const o of res.offers) seenFingerprints.add(o.fingerprint);

  for (const o of good) {
    const ex = await prisma.scoutItem.findUnique({
      where: { fingerprint: o.fingerprint },
      select: { id: true, status: true, gone: true, lastSeenPrice: true, alertedPrice: true, alertedAt: true },
    });
    const kind = changeKind(ex ? { gone: ex.gone, lastSeenPrice: num(ex.lastSeenPrice), alertedPrice: num(ex.alertedPrice) } : null, o.askPrice);
    const saved = await saveOffer(res, o, { status: "TO_REVIEW", origin: "AUTO" });
    const e = o.evaluation;
    const cap = st.maxBudget;
    const capped = cap !== null && e.maxBudget !== null && e.maxBudget > cap;
    await prisma.scoutItem.update({
      where: { id: saved.id },
      data: {
        lastSeenAt: new Date(),
        lastSeenPrice: new Prisma.Decimal(o.askPrice.toFixed(2)),
        gone: false,
        goneAt: null,
        ...(capped ? { maxBudget: new Prisma.Decimal(cap.toFixed(2)), suggestedQty: Math.max(1, Math.floor(cap / o.askPrice)) } : {}),
        ...(kind && ex && ex.status !== "APPROVED" ? { status: "TO_REVIEW" } : {}),
        ...(kind ? { alertedAt: null } : {}),
      },
    });
    if (!kind) continue;
    sum.newOrDropped++;
    if (e.verdict === "BUY") {
      instant.push({
        setNumber: res.setNumber,
        name: res.facts.name,
        seller: o.seller,
        country: o.country,
        source: o.source,
        askPrice: o.askPrice,
        referencePrice: e.referencePrice,
        discountPct: e.discountPct,
        expectedProfit: e.expectedProfit,
        verdict: e.verdict,
        confidence: e.confidence,
        url: o.url,
        why: kind,
        previousPrice: num(ex?.alertedPrice ?? null) ?? num(ex?.lastSeenPrice ?? null),
      });
      await prisma.scoutItem.update({ where: { id: saved.id }, data: { alertedAt: new Date(), alertedPrice: new Prisma.Decimal(o.askPrice.toFixed(2)) } });
    }
  }

  // Open radar offers for this set that this scan did not see: check whether they are gone.
  const open = await prisma.scoutItem.findMany({
    where: { setNumber: res.setNumber, origin: "AUTO", gone: false, status: { in: ["WATCHLIST", "TO_REVIEW"] }, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: scanStart } }] },
  });
  for (const it of open) {
    if (seenFingerprints.has(it.fingerprint)) {
      // Still listed but no longer passes the rules (price up, verdict down): keep, refresh seen time.
      await prisma.scoutItem.update({ where: { id: it.id }, data: { lastSeenAt: new Date() } });
      continue;
    }
    if (it.source === "BRICKLINK") {
      // The BrickLink scan lists every lot; a missing lot was sold or removed.
      if (useBrickLink && !res.brickLink.error) {
        await prisma.scoutItem.update({ where: { id: it.id }, data: { gone: true, goneAt: new Date(), notes: appendNote(it.notes, "gone: lot no longer listed on BrickLink") } });
        sum.goneMarked++;
      }
      continue;
    }
    // Web: search results vary, so absence proves nothing — re-check the page itself.
    if (!it.url || !useWeb) continue;
    const v = await verifyPage(it.url, res.setNumber, { unlockerBudget: { remaining: Math.max(0, budget.unlocker) } });
    if (v.viaUnlocker) {
      budget.unlocker--;
      sum.unlockerLoads++;
    }
    const goneReason =
      v.status === "REJECTED" && /no longer exists/.test(v.reason)
        ? "page no longer exists"
        : v.status === "VERIFIED" && v.product?.availability === "OUT_OF_STOCK"
          ? "sold out"
          : null;
    if (goneReason) {
      await prisma.scoutItem.update({ where: { id: it.id }, data: { gone: true, goneAt: new Date(), notes: appendNote(it.notes, `gone: ${goneReason}`) } });
      sum.goneMarked++;
    } else if (v.status === "VERIFIED" && v.product?.price) {
      await prisma.scoutItem.update({
        where: { id: it.id },
        data: { lastSeenAt: new Date(), lastSeenPrice: new Prisma.Decimal(v.product.price.toFixed(2)) },
      });
    }
  }

  const best = [...good].sort((a, b) => a.askPrice - b.askPrice)[0] ?? null;
  const hours = tierHours(tier, st);
  await prisma.radarSet.update({
    where: { setNumber },
    data: {
      lastScanAt: new Date(),
      nextScanAt: hours === null ? null : new Date(Date.now() + hours * HOUR),
      name: res.facts.name ?? undefined,
      imageUrl: res.facts.imageUrl ?? undefined,
      lastScanSummary: [
        `${res.offers.length} offers, ${good.length} pass the rules`,
        useWeb ? `${res.web.pagesChecked} shop pages checked` : "web skipped (daily Brave budget)",
        useBrickLink ? (res.brickLink.error ? `BrickLink: ${res.brickLink.error}` : `${res.brickLink.storesWithStock} BrickLink stores`) : "BrickLink skipped (daily unblocker budget)",
      ].join(" · "),
      bestPrice: best?.askPrice ?? null,
      bestDiscountPct: best?.evaluation.discountPct ?? null,
      bestSeller: best ? `${best.seller ?? ""}${best.country ? ` (${best.country})` : ""}` : null,
      bestUrl: best?.url ?? null,
    },
  });
}

function appendNote(prev: string | null, note: string): string {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  return [prev, `${stamp} ${note}`].filter(Boolean).join("\n").slice(-2000);
}

/** Daily digest of MAYBE offers not yet alerted. */
async function maybeSendDigest(st: RadarSettingsRow, force = false): Promise<number> {
  const now = new Date();
  const alreadyToday = st.lastDigestAt && today(st.lastDigestAt) === today(now);
  if (!force && (alreadyToday || brusselsHour(now) < st.digestHour)) return 0;
  const items = await prisma.scoutItem.findMany({
    where: { origin: "AUTO", alertedAt: null, gone: false, status: { in: ["WATCHLIST", "TO_REVIEW"] } },
    orderBy: [{ discountPct: "desc" }],
    take: 25,
  });
  await prisma.radarSettings.update({ where: { id: "default" }, data: { lastDigestAt: now } });
  if (items.length === 0) return 0;
  const offers: AlertOffer[] = items.map((i) => ({
    setNumber: i.setNumber,
    name: i.name,
    seller: i.seller,
    country: i.country,
    source: i.source,
    askPrice: Number(i.askPrice),
    referencePrice: num(i.referencePrice),
    discountPct: i.discountPct,
    expectedProfit: num(i.expectedProfit),
    verdict: i.verdict,
    confidence: i.confidence,
    url: i.url,
    why: "NEW",
  }));
  const r = await sendAlert(`LEGO Radar — daily digest: ${offers.length} offer(s) to review`, offers);
  for (const i of items) await prisma.scoutItem.update({ where: { id: i.id }, data: { alertedAt: now, alertedPrice: i.askPrice } });
  return r.sent.length ? offers.length : 0;
}

/**
 * One radar tick. `trigger` SCHEDULE/CRON respects the on/off switch; MANUAL
 * runs even when switched off. `onlySet` scans just that set (scan-now button).
 */
export async function radarTick(
  trigger: "SCHEDULE" | "CRON" | "MANUAL",
  opts: { onlySet?: string; forceRebuild?: boolean; maxSets?: number } = {}
): Promise<TickSummary> {
  const sum: TickSummary = {
    runId: null,
    status: "OK",
    note: null,
    rebuild: null,
    setsScanned: 0,
    braveQueries: 0,
    unlockerLoads: 0,
    offersSeen: 0,
    newOrDropped: 0,
    goneMarked: 0,
    alertsSent: 0,
    errors: [],
  };
  let st = await getSettings();
  if (trigger !== "MANUAL" && !st.enabled) return { ...sum, status: "SKIPPED", note: "radar is switched off" };

  const now = new Date();
  const claimed = await prisma.radarSettings.updateMany({
    where: { id: "default", OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
    data: { lockUntil: new Date(now.getTime() + LOCK_MS) },
  });
  if (claimed.count === 0) return { ...sum, status: "SKIPPED", note: "another radar run is in progress" };

  const run = await prisma.radarRun.create({ data: { trigger } });
  sum.runId = run.id;
  try {
    st = await getSettings();
    const usage = await getUsage();

    // 1. Daily list rebuild.
    const needRebuild = opts.forceRebuild || !st.lastRebuildAt || now.getTime() - st.lastRebuildAt.getTime() > 24 * HOUR || (await prisma.radarSet.count()) === 0;
    if (needRebuild && !opts.onlySet) {
      let factsLeft = Math.max(0, st.dailyFactsCap - usage.factsCalls);
      let spent = 0;
      sum.rebuild = await rebuildRadar(st, async () => {
        if (factsLeft <= 0) return false;
        factsLeft--;
        spent++;
        return true;
      });
      await addUsage({ factsCalls: spent });
      await prisma.radarSettings.update({ where: { id: "default" }, data: { lastRebuildAt: new Date() } });
    }

    // 2. Due sets.
    const budget = { brave: st.dailyBraveCap - usage.braveQueries, unlocker: st.dailyUnlockerCap - usage.unlockerLoads };
    let due: Array<{ setNumber: string; tier: string }>;
    if (opts.onlySet) {
      const k = opts.onlySet.replace(/-\d+$/, "").trim();
      const r = await prisma.radarSet.findUnique({ where: { setNumber: k } });
      due = r ? [{ setNumber: k, tier: r.tier === "OFF" ? "HOT" : r.tier }] : [];
      if (!r) sum.note = `set ${k} is not on the radar`;
    } else {
      const rank: Record<string, number> = { HOT: 0, WARM: 1, COLD: 2 };
      due = (
        await prisma.radarSet.findMany({
          where: { excluded: false, tier: { in: st.coldHours > 0 ? ["HOT", "WARM", "COLD"] : ["HOT", "WARM"] }, nextScanAt: { lte: now } },
          orderBy: { nextScanAt: "asc" },
          take: 300,
          select: { setNumber: true, tier: true, nextScanAt: true },
        })
      ).sort((a, b) => rank[a.tier] - rank[b.tier] || (a.nextScanAt?.getTime() ?? 0) - (b.nextScanAt?.getTime() ?? 0));
      due = due.slice(0, Math.max(1, opts.maxSets ?? st.setsPerTick));
    }

    // 3. Scan within budget.
    const instant: AlertOffer[] = [];
    for (const d of due) {
      const countries = splitList(st.countries).length;
      const canWeb = budget.brave >= countries && countries > 0;
      const canBl = !unlockerEnabled() || budget.unlocker >= BRICKLINK_UNLOCKER_LOADS;
      if (!canWeb && !canBl) {
        sum.note = "daily budget reached — remaining sets wait until tomorrow (UTC)";
        break;
      }
      try {
        await scanOne(d.setNumber, d.tier as Tier, st, budget, sum, instant);
      } catch (err) {
        sum.errors.push(`${d.setNumber}: ${err instanceof Error ? err.message : String(err)}`);
        // Do not retry a failing set every tick.
        await prisma.radarSet.update({ where: { setNumber: d.setNumber }, data: { nextScanAt: new Date(Date.now() + 6 * HOUR), lastScanSummary: `error: ${String(err).slice(0, 200)}` } });
      }
    }

    // 4. Alerts.
    if (instant.length) {
      const r = await sendAlert(`LEGO Radar — ${instant.length} BUY opportunit${instant.length === 1 ? "y" : "ies"}`, instant);
      sum.alertsSent += r.sent.length ? instant.length : 0;
      sum.errors.push(...r.errors);
    }
    sum.alertsSent += await maybeSendDigest(await getSettings());

    await addUsage({ braveQueries: sum.braveQueries, unlockerLoads: sum.unlockerLoads, setsScanned: sum.setsScanned, alerts: sum.alertsSent });
    await prisma.radarRun.update({
      where: { id: run.id },
      data: {
        status: "OK",
        finishedAt: new Date(),
        setsScanned: sum.setsScanned,
        braveQueries: sum.braveQueries,
        unlockerLoads: sum.unlockerLoads,
        offersSeen: sum.offersSeen,
        newOrDropped: sum.newOrDropped,
        goneMarked: sum.goneMarked,
        alertsSent: sum.alertsSent,
        note: [sum.note, sum.rebuild ? `list rebuilt: ${sum.rebuild.hot} hot / ${sum.rebuild.warm} warm / ${sum.rebuild.cold} cold, ${sum.rebuild.factsFetched} facts refreshed` : null].filter(Boolean).join(" · ") || null,
        error: sum.errors.length ? sum.errors.slice(0, 8).join(" | ").slice(0, 2000) : null,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sum.status = "ERROR";
    sum.errors.push(msg);
    await prisma.radarRun.update({ where: { id: run.id }, data: { status: "ERROR", finishedAt: new Date(), error: msg.slice(0, 2000) } });
  } finally {
    await prisma.radarSettings.update({ where: { id: "default" }, data: { lockUntil: null } });
  }
  return sum;
}

/** Sends the digest now (button), regardless of the hour. */
export async function sendDigestNow(): Promise<number> {
  return maybeSendDigest(await getSettings(), true);
}
