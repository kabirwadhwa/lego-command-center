"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import prisma from "@/lib/prisma";
import { checkRole } from "@/lib/auth";
import { radarTick, getSettings, sendDigestNow, TickSummary } from "@/services/scouting/radar/radarService";
import { pinSets } from "@/services/scouting/radar/universe";
import { sendAlert } from "@/services/scouting/radar/alerts";
import { testConnections, ConnectionTest } from "@/services/scouting/health";

const EDITORS = [UserRole.ADMIN, UserRole.FAMILY_SELLER];

export interface RadarSettingsInput {
  enabled: boolean;
  countries: string;
  sellerCountries: string;
  includeThemes: string;
  excludeThemes: string;
  minDiscountPct: number;
  minProfit: number;
  maxUnitPrice: number | null;
  maxBudget: number | null;
  minConfidence: string;
  targetMarginPct: number;
  sellChannel: string;
  shippingPerUnit: number;
  hotSize: number;
  warmSize: number;
  hotHours: number;
  warmHours: number;
  coldHours: number;
  setsPerTick: number;
  dailyBraveCap: number;
  dailyUnlockerCap: number;
  dailyFactsCap: number;
  digestHour: number;
}

const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
const codes = (s: string) =>
  s
    .toUpperCase()
    .split(/[\s,;]+/)
    .filter((x) => /^[A-Z]{2}$/.test(x))
    .join(",");

export async function saveRadarSettingsAction(p: RadarSettingsInput): Promise<{ ok: boolean; error?: string }> {
  await checkRole(EDITORS);
  const countries = codes(p.countries);
  if (!countries) return { ok: false, error: "Add at least one web market (e.g. BE,NL,DE)." };
  const before = await getSettings();
  const data = {
    enabled: !!p.enabled,
    countries,
    sellerCountries: codes(p.sellerCountries),
    includeThemes: p.includeThemes.trim() || null,
    excludeThemes: p.excludeThemes.trim() || null,
    minDiscountPct: Math.max(0, Number(p.minDiscountPct) || 0),
    minProfit: Math.max(0, Number(p.minProfit) || 0),
    maxUnitPrice: p.maxUnitPrice && p.maxUnitPrice > 0 ? p.maxUnitPrice : null,
    maxBudget: p.maxBudget && p.maxBudget > 0 ? p.maxBudget : null,
    minConfidence: ["LOW", "MEDIUM", "HIGH"].includes(p.minConfidence) ? p.minConfidence : "MEDIUM",
    targetMarginPct: Math.max(0, Number(p.targetMarginPct) || 0),
    sellChannel: p.sellChannel || "SHOPIFY",
    shippingPerUnit: Math.max(0, Number(p.shippingPerUnit) || 0),
    hotSize: clampInt(p.hotSize, 0, 200),
    warmSize: clampInt(p.warmSize, 0, 1000),
    hotHours: clampInt(p.hotHours, 1, 168),
    warmHours: clampInt(p.warmHours, 1, 720),
    coldHours: clampInt(p.coldHours, 0, 2160),
    setsPerTick: clampInt(p.setsPerTick, 1, 20),
    dailyBraveCap: clampInt(p.dailyBraveCap, 0, 100000),
    dailyUnlockerCap: clampInt(p.dailyUnlockerCap, 0, 100000),
    dailyFactsCap: clampInt(p.dailyFactsCap, 0, 90),
    digestHour: clampInt(p.digestHour, 0, 23),
  };
  // Group sizes or theme filters changed: rebuild the list on the next run.
  const reshape =
    before.hotSize !== data.hotSize ||
    before.warmSize !== data.warmSize ||
    (before.includeThemes ?? null) !== data.includeThemes ||
    (before.excludeThemes ?? null) !== data.excludeThemes;
  await prisma.radarSettings.update({ where: { id: "default" }, data: { ...data, ...(reshape ? { lastRebuildAt: null } : {}) } });
  revalidatePath("/scouting");
  return { ok: true };
}

export async function runRadarNowAction(opts: { rebuild?: boolean; maxSets?: number } = {}): Promise<TickSummary> {
  await checkRole(EDITORS);
  const r = await radarTick("MANUAL", { forceRebuild: !!opts.rebuild, maxSets: opts.maxSets });
  revalidatePath("/scouting");
  return r;
}

export async function scanSetNowAction(setNumber: string): Promise<TickSummary> {
  await checkRole(EDITORS);
  const r = await radarTick("MANUAL", { onlySet: setNumber });
  revalidatePath("/scouting");
  return r;
}

export async function pinSetsAction(input: string): Promise<{ pinned: string[] }> {
  await checkRole(EDITORS);
  const pinned = await pinSets(input);
  revalidatePath("/scouting");
  return { pinned };
}

export async function updateRadarSetAction(setNumber: string, patch: { pinned?: boolean; excluded?: boolean }): Promise<void> {
  await checkRole(EDITORS);
  const data: { pinned?: boolean; excluded?: boolean; tier?: string; nextScanAt?: Date | null } = { ...patch };
  if (patch.excluded === true) Object.assign(data, { tier: "OFF", nextScanAt: null, pinned: false });
  if (patch.excluded === false || patch.pinned === true) Object.assign(data, { tier: "HOT", nextScanAt: new Date() });
  await prisma.radarSet.update({ where: { setNumber }, data });
  // Re-rank on the next run.
  await prisma.radarSettings.update({ where: { id: "default" }, data: { lastRebuildAt: null } });
  revalidatePath("/scouting");
}

export async function sendTestAlertAction(): Promise<{ sent: string[]; errors: string[] }> {
  await checkRole(EDITORS);
  return sendAlert("LEGO Radar — test alert", [
    {
      setNumber: "TEST",
      name: "This is a test, not an offer",
      seller: "—",
      country: null,
      source: "WEB",
      askPrice: 0,
      referencePrice: null,
      discountPct: null,
      expectedProfit: null,
      verdict: "TEST",
      confidence: "—",
      url: null,
      why: "NEW",
    },
  ]);
}

export async function sendDigestNowAction(): Promise<{ offers: number }> {
  await checkRole(EDITORS);
  const offers = await sendDigestNow();
  revalidatePath("/scouting");
  return { offers };
}

/** Asks every outside service a small real question, to show what works right now. */
export async function testConnectionsAction(): Promise<ConnectionTest[]> {
  await checkRole(EDITORS);
  return testConnections();
}
