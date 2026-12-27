"use server";

import { revalidatePath } from "next/cache";
import { Prisma, UserRole } from "@prisma/client";
import prisma from "@/lib/prisma";
import { checkRole } from "@/lib/auth";
import {
  scoutSet,
  saveOffer,
  fingerprintOf,
  paidLoads,
  runScoutRule,
  ScoutResult,
  ScoredOffer,
  RuleRunSummary,
  SCOUT_STATUSES,
} from "@/services/scouting/scoutService";
import { addUsage } from "@/services/scouting/usage";
import { searchSets, SearchHit, apiKey } from "@/services/pricing/setFacts/brickEconomyClient";

const EDITORS = [UserRole.ADMIN, UserRole.FAMILY_SELLER];

export interface ScoutParams {
  input: string;
  countries: string[];
  hosts: string[];
  sellerCountries: string[];
  includeBrickLink: boolean;
  includeWeb: boolean;
  sellChannel: string;
  targetMarginPct: number;
  shippingPerUnit: number;
  condition: "NEW" | "USED" | "ANY";
}

export type ScoutActionResult =
  | { kind: "result"; result: ScoutResult }
  | { kind: "list"; query: string; sets: SearchHit[] }
  | { kind: "error"; error: string };

/** Search caches: a theme/EAN search costs one BrickEconomy call, keep it a week. */
async function cachedSearch(q: { query?: string; barcode?: string }): Promise<SearchHit[]> {
  const key = `search:${q.barcode ? `ean:${q.barcode}` : (q.query ?? "").toLowerCase()}`;
  const hit = await prisma.catalogCache.findUnique({ where: { key } });
  if (hit && Date.now() - hit.fetchedAt.getTime() < 7 * 24 * 3600 * 1000) return hit.payload as unknown as SearchHit[];
  const sets = await searchSets({ ...q, limit: 30 });
  const data = { type: "SEARCH", payload: sets as unknown as Prisma.InputJsonValue, fetchedAt: new Date() };
  await prisma.catalogCache.upsert({ where: { key }, create: { key, ...data }, update: data });
  return sets;
}

export async function scoutAction(p: ScoutParams): Promise<ScoutActionResult> {
  await checkRole([UserRole.VIEWER, ...EDITORS]);
  const input = p.input.trim().replace(/^lego\s+/i, "");
  if (!input) return { kind: "error", error: "Type a set number, EAN barcode or theme." };
  try {
    let setNumber: string | null = null;
    if (/^\d{8,14}$/.test(input)) {
      if (!apiKey()) return { kind: "error", error: "EAN search needs the BrickEconomy API key." };
      const sets = await cachedSearch({ barcode: input });
      if (sets.length === 0) return { kind: "error", error: `No set found for barcode ${input}.` };
      if (sets.length > 1) return { kind: "list", query: input, sets };
      setNumber = sets[0].setNumber;
    } else if (/^\d{3,7}(-\d{1,2})?$/.test(input) || /^[a-z]{2,5}\d{3,4}[a-z]?$/i.test(input)) {
      setNumber = input;
    } else {
      if (!apiKey()) return { kind: "error", error: "Theme/name search needs the BrickEconomy API key." };
      const sets = await cachedSearch({ query: input });
      if (sets.length === 0) return { kind: "error", error: `Nothing found for "${input}".` };
      return { kind: "list", query: input, sets };
    }
    const result = await scoutSet(setNumber, {
      countries: p.countries,
      hosts: p.hosts,
      sellerCountries: p.sellerCountries,
      includeBrickLink: p.includeBrickLink,
      includeWeb: p.includeWeb,
      sellChannel: p.sellChannel,
      targetMarginPct: p.targetMarginPct,
      shippingPerUnit: p.shippingPerUnit,
      condition: p.condition,
      maxWaitMs: { shops: 50_000, brickLink: 90_000 },
    });
    await addUsage({ braveQueries: result.web.queries, unlockerLoads: paidLoads(result) });
    return { kind: "result", result };
  } catch (err) {
    return { kind: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

export async function saveOfferAction(result: Pick<ScoutResult, "setNumber" | "facts">, offer: ScoredOffer, status: string) {
  await checkRole(EDITORS);
  const safeStatus = (SCOUT_STATUSES as readonly string[]).includes(status) ? status : "WATCHLIST";
  const fixed = { ...offer, fingerprint: fingerprintOf(result.setNumber, offer) };
  const saved = await saveOffer(result, fixed, { status: safeStatus, origin: "MANUAL" });
  revalidatePath("/scouting");
  return { success: true as const, ...saved };
}

export async function setScoutStatusAction(id: string, status: string, notes?: string) {
  const user = await checkRole(EDITORS);
  if (!(SCOUT_STATUSES as readonly string[]).includes(status)) return { success: false as const, error: "Unknown status" };
  const decided = status === "APPROVED" || status === "REJECTED";
  await prisma.scoutItem.update({
    where: { id },
    data: {
      status,
      ...(notes !== undefined ? { notes } : {}),
      decidedBy: decided ? user.name || user.email : null,
      decidedAt: decided ? new Date() : null,
    },
  });
  revalidatePath("/scouting");
  return { success: true as const };
}

export async function deleteScoutItemAction(id: string) {
  await checkRole(EDITORS);
  await prisma.scoutItem.delete({ where: { id } });
  revalidatePath("/scouting");
  return { success: true as const };
}

/* ------------------------------ rules ------------------------------ */

export interface RuleInput {
  id?: string;
  name: string;
  active: boolean;
  setNumbers: string;
  countries: string;
  hosts: string;
  sellerCountries: string;
  includeBrickLink: boolean;
  includeWeb: boolean;
  minDiscountPct: number;
  maxUnitPrice: number | null;
  minConfidence: string;
  targetMarginPct: number;
  sellChannel: string;
  intervalHours: number;
  maxSetsPerRun: number;
}

export async function saveRuleAction(r: RuleInput) {
  await checkRole([UserRole.ADMIN]);
  const data = {
    name: r.name.trim() || "Untitled rule",
    active: r.active,
    setNumbers: r.setNumbers,
    countries: r.countries || "BE,NL,DE",
    hosts: r.hosts || null,
    sellerCountries: r.sellerCountries || null,
    includeBrickLink: r.includeBrickLink,
    includeWeb: r.includeWeb,
    minDiscountPct: Math.max(0, r.minDiscountPct),
    maxUnitPrice: r.maxUnitPrice && r.maxUnitPrice > 0 ? r.maxUnitPrice : null,
    minConfidence: ["HIGH", "MEDIUM", "LOW"].includes(r.minConfidence) ? r.minConfidence : "MEDIUM",
    targetMarginPct: Math.max(0, r.targetMarginPct),
    sellChannel: r.sellChannel || "SHOPIFY",
    intervalHours: Math.min(168, Math.max(1, Math.round(r.intervalHours))),
    maxSetsPerRun: Math.min(50, Math.max(1, Math.round(r.maxSetsPerRun))),
  };
  const rule = r.id
    ? await prisma.scoutRule.update({ where: { id: r.id }, data })
    : await prisma.scoutRule.create({ data });
  revalidatePath("/scouting");
  return { success: true as const, id: rule.id };
}

export async function deleteRuleAction(id: string) {
  await checkRole([UserRole.ADMIN]);
  await prisma.scoutRule.delete({ where: { id } });
  revalidatePath("/scouting");
  return { success: true as const };
}

export async function runRuleNowAction(id: string): Promise<{ success: true; summary: RuleRunSummary } | { success: false; error: string }> {
  await checkRole(EDITORS);
  try {
    const rule = await prisma.scoutRule.findUniqueOrThrow({ where: { id } });
    const summary = await runScoutRule(rule, "MANUAL");
    revalidatePath("/scouting");
    return { success: true, summary };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Demo rule from our own data: the sets we sold most in the last 90 days
 * (fallback: most stock). Created INACTIVE so it only runs when pressed.
 */
export async function createDemoRuleAction() {
  await checkRole([UserRole.ADMIN]);
  const since = new Date(Date.now() - 90 * 24 * 3600 * 1000);
  const top = await prisma.saleItem.groupBy({
    by: ["productVariantId"],
    where: { sale: { saleDate: { gte: since }, status: "COMPLETED", duplicateOf: null } },
    _sum: { quantity: true },
    orderBy: { _sum: { quantity: "desc" } },
    take: 5,
  });
  let ids = top.map((t) => t.productVariantId);
  if (ids.length === 0) {
    const stock = await prisma.inventoryBalance.findMany({ orderBy: { quantity: "desc" }, take: 5, select: { productVariantId: true } });
    ids = stock.map((s) => s.productVariantId);
  }
  const variants = await prisma.productVariant.findMany({ where: { id: { in: ids } }, select: { product: { select: { setNumber: true } } } });
  const sets = [...new Set(variants.map((v) => v.product.setNumber).filter((s) => /^\d{3,7}$/.test(s)))];
  const rule = await prisma.scoutRule.create({
    data: {
      name: "Demo — our best sellers, BE/NL/DE",
      active: false,
      setNumbers: (sets.length ? sets : ["10294", "75192", "10316"]).join(", "),
      countries: "BE,NL,DE",
      sellerCountries: "BE,NL,DE,FR,LU",
      minDiscountPct: 15,
      minConfidence: "MEDIUM",
      targetMarginPct: 20,
      intervalHours: 3,
      maxSetsPerRun: 5,
    },
  });
  revalidatePath("/scouting");
  return { success: true as const, id: rule.id };
}

export interface RecheckResult {
  status: string;
  price: number | null;
  availability: string | null;
  reason: string;
  checkedAt: string;
}

/** Re-reads a shop page right now (before buying), with the same proof rules as the scan. */
export async function recheckOfferAction(url: string, setNumber: string): Promise<RecheckResult> {
  await checkRole([UserRole.VIEWER, ...EDITORS]);
  const { verifyPage } = await import("@/services/scouting/pageVerify");
  const v = await verifyPage(url, setNumber.replace(/-\d+$/, ""));
  return {
    status: v.status,
    price: v.status === "VERIFIED" ? v.product?.price ?? null : null,
    availability: v.product?.availability ?? null,
    reason: v.reason,
    checkedAt: v.checkedAt,
  };
}
