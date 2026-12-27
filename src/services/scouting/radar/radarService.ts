/**
 * Radar — the automation that keeps scouting.
 *
 * Every tick (in-process scheduler every 15 min, or POST /api/cron/scout):
 *   1. take the lock (two ticks never overlap)
 *   2. rebuild the set list once a day (universe.ts)
 *   3. scan the sets that are due — HOT first, then WARM, then COLD — within
 *      the daily Brave / Bright Data budgets. Shops are searched for about once
 *      a day per set; in between, the known shop pages are read again
 *   4. for every offer that passes the rules: remember it; if it is NEW or its
 *      price DROPPED, queue it for review and alert (BUY = instant, MAYBE = daily digest)
 *   5. open offers that disappeared are re-checked and marked "gone"
 *   6. send the daily digest at the chosen hour (Europe/Brussels)
 * Prices are proven live during the scan itself (see sources.ts), so an alert
 * is never older than that scan. Nothing is ever bought automatically.
 */

import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { scoutSet, saveOffer, splitList, paidLoads, priceBand, ScoredOffer, ScoutResult } from "../scoutService";
import { confidenceRank } from "../evaluate";
import { verifyPage, unlockerEnabled } from "../pageVerify";
import { addUsage, getUsage } from "../usage";
import { rebuildRadar, tierHours, Tier, RebuildSummary } from "./universe";
import { AlertOffer, sendAlert } from "./alerts";

export type RadarSettingsRow = Awaited<ReturnType<typeof prisma.radarSettings.findUniqueOrThrow>>;

const HOUR = 3600 * 1000;
/** Renewed before every set, so a crashed run frees the Radar within this time. */
const LOCK_MS = 15 * 60 * 1000;
/** Search for new shops at most this often per set. */
const DISCOVER_EVERY_MS = 20 * HOUR;
/** Paid loads one set may use for blocked shops, so a few sets cannot eat the day's budget. */
const WEB_UNLOCKER_PER_SET = 8;
/** A scan that failed is tried again after this, not after the full interval. */
const RETRY_MS = 1 * HOUR;
/** A price must fall at least this much (relative) to count as a drop. */
const DROP = 0.02;
/** BrickLink requests per set when it goes through the unblocker (search, listings, price guide). */
const BRICKLINK_UNLOCKER_LOADS = 3;

export async function getSettings(): Promise<RadarSettingsRow> {
  return prisma.radarSettings.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} });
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

/** Calendar day in Brussels, where the digest hour is set. */
export function brusselsDay(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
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
  sum: TickSummary
): Promise<void> {
  const countries = splitList(st.countries);
  const maySearch = budget.brave >= countries.length && countries.length > 0;
  const blViaUnlocker = unlockerEnabled();
  const useBrickLink = !blViaUnlocker || budget.unlocker >= BRICKLINK_UNLOCKER_LOADS;
  const scanStart = new Date();

  const res: ScoutResult = await scoutSet(setNumber, {
    countries,
    sellerCountries: splitList(st.sellerCountries),
    includeWeb: countries.length > 0,
    mayDiscover: maySearch,
    discoverEveryMs: DISCOVER_EVERY_MS,
    includeBrickLink: useBrickLink,
    sellChannel: st.sellChannel,
    targetMarginPct: st.targetMarginPct,
    shippingPerUnit: st.shippingPerUnit,
    factsTtlMs: 7 * 24 * HOUR,
    unlockerMax: Math.min(WEB_UNLOCKER_PER_SET, Math.max(0, budget.unlocker - (useBrickLink && blViaUnlocker ? BRICKLINK_UNLOCKER_LOADS : 0))),
  });

  const brave = res.web.queries;
  const unl = paidLoads(res);
  budget.brave -= brave;
  budget.unlocker -= unl;
  sum.braveQueries += brave;
  sum.unlockerLoads += unl;
  // Saved right away: a run cut off by a restart has still spent these.
  await addUsage({ braveQueries: brave, unlockerLoads: unl, setsScanned: 1 });
  sum.setsScanned++;
  sum.offersSeen += res.offers.length;
  if (res.brickLink.error) sum.errors.push(`${setNumber}: ${res.brickLink.error}`);
  if (res.web.error) sum.errors.push(`${setNumber}: ${res.web.error}`);
  for (const s of res.ads) if (s.error) sum.errors.push(`${setNumber}: ${s.error}`);

  const seen = new Map(res.offers.map((o) => [o.fingerprint, o]));
  const good = res.offers.filter((o) => qualifies(o, st));

  for (const o of good) {
    const ex = await prisma.scoutItem.findUnique({
      where: { fingerprint: o.fingerprint },
      select: { status: true, gone: true, verdict: true, lastSeenPrice: true, alertedPrice: true },
    });
    // An offer that had stopped being a deal and is one again counts as new.
    const kind = changeKind(ex ? { gone: ex.gone || ex.verdict === "PASS", lastSeenPrice: num(ex.lastSeenPrice), alertedPrice: num(ex.alertedPrice) } : null, o.askPrice);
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
    if (kind) sum.newOrDropped++;
  }

  // Open radar offers for this set that this scan did not see: check whether they are gone.
  const open = await prisma.scoutItem.findMany({
    where: { setNumber: res.setNumber, origin: "AUTO", gone: false, status: { in: ["WATCHLIST", "TO_REVIEW"] }, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: scanStart } }] },
  });
  for (const it of open) {
    const now = seen.get(it.fingerprint);
    if (now && now.availability !== "OUT_OF_STOCK") {
      // Still for sale but no longer passes the rules: show today's price and verdict.
      await saveOffer(res, { ...now, evaluation: { ...now.evaluation, verdict: "PASS", suggestedQty: 0, maxBudget: null, reasons: ["No longer passes the Radar rules", ...now.evaluation.reasons] } }, {});
      await prisma.scoutItem.update({ where: { id: it.id }, data: { lastSeenAt: new Date(), lastSeenPrice: new Prisma.Decimal(now.askPrice.toFixed(2)) } });
      continue;
    }
    if (now) {
      await markGone(it, "sold out", sum);
      continue;
    }
    if (it.source === "BRICKLINK") {
      // The scan lists every lot, so a missing one was sold or removed — unless
      // BrickLink failed, or has more lots than it returns and this one may be among the rest.
      const covered = res.brickLink.complete || Number(it.askPrice) < (res.brickLink.seenUpTo ?? 0);
      if (useBrickLink && !res.brickLink.error && covered) await markGone(it, "lot no longer listed on BrickLink", sum);
      continue;
    }
    if (it.source === "ADS") {
      // Every ad for the set was read: a missing one was sold, reserved or taken down.
      const site = res.ads.find((s) => s.host === it.host);
      if (site?.complete && !site.error) await markGone(it, "ad reserved, sold or taken down", sum);
      continue;
    }
    // Web: search results vary, so absence proves nothing — re-check the page itself.
    if (!it.url) continue;
    const anchor = Math.max(res.facts.rrp ?? 0, res.facts.currentValueNew ?? 0);
    const v = await verifyPage(it.url, res.setNumber, {
      ...priceBand(anchor),
      setName: res.facts.name,
      condition: it.condition === "USED" ? "USED" : "NEW",
      country: it.country,
      unlockerBudget: { remaining: Math.max(0, budget.unlocker) },
    });
    if (v.viaUnlocker) {
      budget.unlocker--;
      sum.unlockerLoads++;
      await addUsage({ unlockerLoads: 1 });
    }
    if (v.status === "REJECTED") await markGone(it, /no longer exists/.test(v.reason) ? "page no longer exists" : v.reason, sum);
    else if (v.status === "VERIFIED" && v.product?.availability === "OUT_OF_STOCK") await markGone(it, "sold out", sum);
    else if (v.status === "VERIFIED" && v.product?.price)
      await prisma.scoutItem.update({
        where: { id: it.id },
        data: { lastSeenAt: new Date(), lastSeenPrice: new Prisma.Decimal(v.product.price.toFixed(2)), askPrice: new Prisma.Decimal(v.product.price.toFixed(2)) },
      });
  }

  const best = [...good].sort((a, b) => a.askPrice - b.askPrice)[0] ?? null;
  const hours = tierHours(tier, st);
  // Nothing could be read at all: try again soon instead of waiting a full interval.
  const failed = (!!res.brickLink.error || !useBrickLink) && res.web.pagesChecked === 0 && !res.ads.some((s) => !s.error);
  await prisma.radarSet.update({
    where: { setNumber },
    data: {
      lastScanAt: new Date(),
      nextScanAt: hours === null ? null : new Date(Date.now() + (failed ? Math.min(RETRY_MS, hours * HOUR) : hours * HOUR)),
      name: res.facts.name ?? undefined,
      imageUrl: res.facts.imageUrl ?? undefined,
      lastScanSummary: [
        `${res.offers.length} offers, ${good.length} pass the rules`,
        `${res.web.pagesChecked} shop pages checked${res.web.discovered ? "" : maySearch ? " (known shops)" : " (known shops; no search, daily Brave budget used)"}`,
        ...res.ads.map((s) => (s.error ? s.error : `${s.adsRead} ${s.site} ads`)),
        useBrickLink ? (res.brickLink.error ? `BrickLink: ${res.brickLink.error}` : `${res.brickLink.storesWithStock} BrickLink stores`) : "BrickLink skipped (daily unblocker budget)",
      ].join(" · "),
      bestPrice: best?.askPrice ?? null,
      bestDiscountPct: best?.evaluation.discountPct ?? null,
      bestSeller: best ? `${best.seller ?? ""}${best.country ? ` (${best.country})` : ""}` : null,
      bestUrl: best?.url ?? null,
    },
  });
}

async function markGone(it: { id: string; notes: string | null }, reason: string, sum: TickSummary) {
  await prisma.scoutItem.update({ where: { id: it.id }, data: { gone: true, goneAt: new Date(), notes: appendNote(it.notes, `gone: ${reason}`) } });
  sum.goneMarked++;
}

function appendNote(prev: string | null, note: string): string {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  return [prev, `${stamp} ${note}`].filter(Boolean).join("\n").slice(-2000);
}

type Item = Awaited<ReturnType<typeof prisma.scoutItem.findMany>>[number];

const alertOf = (i: Item): AlertOffer => ({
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
  why: i.alertedPrice !== null && Number(i.askPrice) < Number(i.alertedPrice) ? "PRICE_DROP" : "NEW",
  previousPrice: num(i.alertedPrice),
});

/**
 * Sends the offers and marks them alerted — unless every channel failed: then
 * they stay open and go out with the next run. Without any outside channel the
 * review queue itself is the alert.
 */
async function alertItems(title: string, items: Item[]): Promise<{ sent: number; errors: string[] }> {
  if (items.length === 0) return { sent: 0, errors: [] };
  const r = await sendAlert(title, items.map(alertOf));
  if (r.sent.length > 0 || r.errors.length === 0) {
    const now = new Date();
    for (const i of items) await prisma.scoutItem.update({ where: { id: i.id }, data: { alertedAt: now, alertedPrice: i.askPrice } });
  }
  return { sent: r.sent.length ? items.length : 0, errors: r.errors };
}

const OPEN = { origin: "AUTO", alertedAt: null, gone: false, status: { in: ["WATCHLIST", "TO_REVIEW"] } };

/** BUY offers not alerted yet, including any whose alert failed before. */
async function sendInstant(): Promise<{ sent: number; errors: string[] }> {
  const items = await prisma.scoutItem.findMany({ where: { ...OPEN, verdict: "BUY" }, orderBy: { expectedProfit: "desc" }, take: 25 });
  return alertItems(`LEGO Radar — ${items.length} BUY opportunit${items.length === 1 ? "y" : "ies"}`, items);
}

/** Daily digest of MAYBE offers not yet alerted. */
async function maybeSendDigest(st: RadarSettingsRow, force = false): Promise<{ sent: number; errors: string[] }> {
  const now = new Date();
  const alreadyToday = st.lastDigestAt && brusselsDay(st.lastDigestAt) === brusselsDay(now);
  if (!force && (alreadyToday || brusselsHour(now) < st.digestHour)) return { sent: 0, errors: [] };
  const items = await prisma.scoutItem.findMany({ where: { ...OPEN, verdict: { not: "PASS" } }, orderBy: { discountPct: "desc" }, take: 25 });
  const r = await alertItems(`LEGO Radar — daily digest: ${items.length} offer(s) to review`, items);
  // A digest that could not be sent is tried again at the next run.
  if (items.length === 0 || r.sent > 0 || r.errors.length === 0) await prisma.radarSettings.update({ where: { id: "default" }, data: { lastDigestAt: now } });
  return r;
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
  // The lock's own end time says whose it is: a run only renews or frees the lock it still holds.
  let lock = new Date(now.getTime() + LOCK_MS);
  const claimed = await prisma.radarSettings.updateMany({
    where: { id: "default", OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
    data: { lockUntil: lock },
  });
  const renewLock = async (): Promise<boolean> => {
    const next = new Date(Math.max(Date.now() + LOCK_MS, lock.getTime() + 1));
    const r = await prisma.radarSettings.updateMany({ where: { id: "default", lockUntil: lock }, data: { lockUntil: next } });
    if (r.count > 0) lock = next;
    return r.count > 0;
  };
  if (claimed.count === 0) return { ...sum, status: "SKIPPED", note: "another radar run is in progress" };

  // We hold the lock, so a run still marked as running was cut off.
  await prisma.radarRun.updateMany({ where: { status: "RUNNING" }, data: { status: "ERROR", finishedAt: now, error: "Interrupted (the server restarted)" } });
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
    for (const d of due) {
      if (!(await renewLock())) {
        sum.note = "stopped: another run took over";
        break;
      }
      const countries = splitList(st.countries).length;
      const canWeb = budget.brave >= countries && countries > 0;
      const canBl = !unlockerEnabled() || budget.unlocker >= BRICKLINK_UNLOCKER_LOADS;
      if (!canWeb && !canBl) {
        sum.note = "daily budget reached — remaining sets wait until tomorrow (UTC)";
        break;
      }
      try {
        await scanOne(d.setNumber, d.tier as Tier, st, budget, sum);
      } catch (err) {
        sum.errors.push(`${d.setNumber}: ${err instanceof Error ? err.message : String(err)}`);
        // Do not retry a failing set every tick.
        await prisma.radarSet.update({ where: { setNumber: d.setNumber }, data: { nextScanAt: new Date(Date.now() + RETRY_MS), lastScanSummary: `error: ${String(err).slice(0, 200)}` } });
      }
    }

    // 4. Alerts.
    for (const r of [await sendInstant(), await maybeSendDigest(await getSettings())]) {
      sum.alertsSent += r.sent;
      sum.errors.push(...r.errors);
    }
    await addUsage({ alerts: sum.alertsSent });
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
    await prisma.radarSettings.updateMany({ where: { id: "default", lockUntil: lock }, data: { lockUntil: null } });
  }
  return sum;
}

/** Sends the digest now (button), regardless of the hour. */
export async function sendDigestNow(): Promise<number> {
  return (await maybeSendDigest(await getSettings(), true)).sent;
}
