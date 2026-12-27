import prisma from "@/lib/prisma";
import { checkRole } from "@/lib/auth";
import { UserRole } from "@prisma/client";
import ScoutingClient, { WatchItem, RuleRow } from "@/components/ScoutingClient";
import type { RadarState } from "@/components/RadarPanel";
import { getSettings } from "@/services/scouting/radar/radarService";
import { getUsage } from "@/services/scouting/usage";
import { channelsConfigured } from "@/services/scouting/radar/alerts";
import { unlockerEnabled } from "@/services/scouting/pageVerify";
import { serverSeesEuPrices } from "@/services/bricklink/euClient";
import { apiKey } from "@/services/pricing/setFacts/brickEconomyClient";

export const dynamic = "force-dynamic";

export default async function ScoutingPage() {
  const user = await checkRole([UserRole.VIEWER, UserRole.FAMILY_SELLER, UserRole.ADMIN]);

  const [items, rules, settings, usage, radarSets, radarRuns, openOffers, channels] = await Promise.all([
    prisma.scoutItem.findMany({ orderBy: [{ updatedAt: "desc" }], take: 500 }),
    prisma.scoutRule.findMany({
      orderBy: { createdAt: "asc" },
      include: { runs: { orderBy: { startedAt: "desc" }, take: 5 } },
    }),
    getSettings(),
    getUsage(),
    prisma.radarSet.findMany({ orderBy: [{ pinned: "desc" }, { score: "desc" }], take: 3000 }),
    prisma.radarRun.findMany({ orderBy: { startedAt: "desc" }, take: 20 }),
    prisma.scoutItem.count({ where: { origin: "AUTO", gone: false, status: { in: ["WATCHLIST", "TO_REVIEW"] } } }),
    channelsConfigured(),
  ]);

  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const radar: RadarState = {
    settings: {
      enabled: settings.enabled,
      countries: settings.countries,
      sellerCountries: settings.sellerCountries,
      includeThemes: settings.includeThemes ?? "",
      excludeThemes: settings.excludeThemes ?? "",
      minDiscountPct: settings.minDiscountPct,
      minProfit: settings.minProfit,
      maxUnitPrice: settings.maxUnitPrice,
      maxBudget: settings.maxBudget,
      minConfidence: settings.minConfidence,
      targetMarginPct: settings.targetMarginPct,
      sellChannel: settings.sellChannel,
      shippingPerUnit: settings.shippingPerUnit,
      hotSize: settings.hotSize,
      warmSize: settings.warmSize,
      hotHours: settings.hotHours,
      warmHours: settings.warmHours,
      coldHours: settings.coldHours,
      setsPerTick: settings.setsPerTick,
      dailyBraveCap: settings.dailyBraveCap,
      dailyUnlockerCap: settings.dailyUnlockerCap,
      dailyFactsCap: settings.dailyFactsCap,
      digestHour: settings.digestHour,
      lastRebuildAt: iso(settings.lastRebuildAt),
      lastDigestAt: iso(settings.lastDigestAt),
    },
    usage: {
      braveQueries: usage.braveQueries,
      unlockerLoads: usage.unlockerLoads,
      factsCalls: usage.factsCalls,
      setsScanned: usage.setsScanned,
      alerts: usage.alerts,
    },
    sets: radarSets.map((r) => ({
      setNumber: r.setNumber,
      name: r.name,
      theme: r.theme,
      imageUrl: r.imageUrl,
      sources: r.sources,
      pinned: r.pinned,
      excluded: r.excluded,
      status: r.status,
      retirementDate: r.retirementDate,
      rrp: r.rrp,
      valueNew: r.valueNew,
      sold90d: r.sold90d,
      stock: r.stock,
      score: r.score,
      scoreNotes: r.scoreNotes,
      tier: r.tier,
      lastScanAt: iso(r.lastScanAt),
      nextScanAt: iso(r.nextScanAt),
      lastScanSummary: r.lastScanSummary,
      bestPrice: r.bestPrice,
      bestDiscountPct: r.bestDiscountPct,
      bestSeller: r.bestSeller,
      bestUrl: r.bestUrl,
    })),
    runs: radarRuns.map((r) => ({
      id: r.id,
      trigger: r.trigger,
      startedAt: r.startedAt.toISOString(),
      finishedAt: iso(r.finishedAt),
      status: r.status,
      setsScanned: r.setsScanned,
      braveQueries: r.braveQueries,
      unlockerLoads: r.unlockerLoads,
      offersSeen: r.offersSeen,
      newOrDropped: r.newOrDropped,
      goneMarked: r.goneMarked,
      alertsSent: r.alertsSent,
      note: r.note,
      error: r.error,
    })),
    channels,
    searchKey: !!process.env.BRAVE_SEARCH_API_KEY?.trim(),
    factsKey: !!apiKey(),
    brickLink: unlockerEnabled() || serverSeesEuPrices(),
    unlocker: unlockerEnabled(),
    openOffers,
  };

  const watch: WatchItem[] = items.map((i) => ({
    id: i.id,
    setNumber: i.setNumber,
    name: i.name,
    imageUrl: i.imageUrl,
    source: i.source,
    seller: i.seller,
    country: i.country,
    url: i.url,
    condition: i.condition,
    askPrice: Number(i.askPrice),
    quantityAvailable: i.quantityAvailable,
    referencePrice: i.referencePrice === null ? null : Number(i.referencePrice),
    referenceBasis: i.referenceBasis,
    discountPct: i.discountPct,
    expectedProfit: i.expectedProfit === null ? null : Number(i.expectedProfit),
    maxBuyPrice: i.maxBuyPrice === null ? null : Number(i.maxBuyPrice),
    suggestedQty: i.suggestedQty,
    maxBudget: i.maxBudget === null ? null : Number(i.maxBudget),
    confidence: i.confidence,
    verdict: i.verdict,
    reasons: i.reasons,
    status: i.status,
    origin: i.origin,
    notes: i.notes,
    decidedBy: i.decidedBy,
    observedAt: i.observedAt.toISOString(),
    lastSeenAt: i.lastSeenAt?.toISOString() ?? null,
    gone: i.gone,
    alertedAt: i.alertedAt?.toISOString() ?? null,
  }));

  const ruleRows: RuleRow[] = rules.map((r) => ({
    id: r.id,
    name: r.name,
    active: r.active,
    setNumbers: r.setNumbers,
    countries: r.countries,
    hosts: r.hosts ?? "",
    sellerCountries: r.sellerCountries ?? "",
    includeBrickLink: r.includeBrickLink,
    includeWeb: r.includeWeb,
    minDiscountPct: r.minDiscountPct,
    maxUnitPrice: r.maxUnitPrice,
    minConfidence: r.minConfidence,
    targetMarginPct: r.targetMarginPct,
    sellChannel: r.sellChannel,
    intervalHours: r.intervalHours,
    maxSetsPerRun: r.maxSetsPerRun,
    lastRunAt: r.lastRunAt?.toISOString() ?? null,
    runs: r.runs.map((x) => ({
      id: x.id,
      trigger: x.trigger,
      startedAt: x.startedAt.toISOString(),
      status: x.status,
      setsScouted: x.setsScouted,
      webQueries: x.webQueries,
      offersSeen: x.offersSeen,
      itemsCreated: x.itemsCreated,
      error: x.error,
    })),
  }));

  return (
    <main className="flex-1 overflow-y-auto bg-slate-950 p-8 text-white">
      <div className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight">Scouting</h1>
        <p className="mt-1 text-xs text-slate-400">
          Find where a set can be bought below what we sell it for — BrickLink stores and web shops, compared with
          BrickEconomy, BrickLink sold prices, our own sales, stock and inbound purchases. Nothing is bought
          automatically: offers go Watchlist → To review → Approved / Rejected.
        </p>
      </div>
      <ScoutingClient items={watch} rules={ruleRows} radar={radar} canEdit={user.role !== UserRole.VIEWER} isAdmin={user.role === UserRole.ADMIN} />
    </main>
  );
}
