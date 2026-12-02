import prisma from "@/lib/prisma";
import { checkRole } from "@/lib/auth";
import { UserRole } from "@prisma/client";
import ScoutingClient, { WatchItem, RuleRow } from "@/components/ScoutingClient";

export const dynamic = "force-dynamic";

export default async function ScoutingPage() {
  const user = await checkRole([UserRole.VIEWER, UserRole.FAMILY_SELLER, UserRole.ADMIN]);

  const [items, rules] = await Promise.all([
    prisma.scoutItem.findMany({ orderBy: [{ updatedAt: "desc" }], take: 500 }),
    prisma.scoutRule.findMany({
      orderBy: { createdAt: "asc" },
      include: { runs: { orderBy: { startedAt: "desc" }, take: 5 } },
    }),
  ]);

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
      <ScoutingClient items={watch} rules={ruleRows} canEdit={user.role !== UserRole.VIEWER} isAdmin={user.role === UserRole.ADMIN} />
    </main>
  );
}
