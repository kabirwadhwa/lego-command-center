-- Radar (auto-scouting). Idempotent: an earlier copy ran on production as 20261202150000_scout_radar.
ALTER TABLE "ScoutItem" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastSeenPrice" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "alertedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "alertedPrice" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "gone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "goneAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "RadarSet" (
  "setNumber" TEXT NOT NULL,
  "name" TEXT,
  "theme" TEXT,
  "imageUrl" TEXT,
  "sources" TEXT NOT NULL DEFAULT '',
  "pinned" BOOLEAN NOT NULL DEFAULT false,
  "excluded" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT,
  "retirementDate" TEXT,
  "rrp" DOUBLE PRECISION,
  "valueNew" DOUBLE PRECISION,
  "forecast2y" DOUBLE PRECISION,
  "sold90d" INTEGER NOT NULL DEFAULT 0,
  "stock" INTEGER NOT NULL DEFAULT 0,
  "score" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "scoreNotes" TEXT,
  "tier" TEXT NOT NULL DEFAULT 'COLD',
  "factsAt" TIMESTAMP(3),
  "lastScanAt" TIMESTAMP(3),
  "nextScanAt" TIMESTAMP(3),
  "lastScanSummary" TEXT,
  "bestPrice" DOUBLE PRECISION,
  "bestDiscountPct" DOUBLE PRECISION,
  "bestSeller" TEXT,
  "bestUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RadarSet_pkey" PRIMARY KEY ("setNumber")
);
CREATE INDEX IF NOT EXISTS "RadarSet_tier_nextScanAt_idx" ON "RadarSet"("tier", "nextScanAt");

CREATE TABLE IF NOT EXISTS "RadarSettings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "countries" TEXT NOT NULL DEFAULT 'BE,NL,DE',
  "sellerCountries" TEXT NOT NULL DEFAULT 'BE,NL,DE,FR,LU',
  "includeThemes" TEXT,
  "excludeThemes" TEXT,
  "minDiscountPct" DOUBLE PRECISION NOT NULL DEFAULT 20,
  "minProfit" DOUBLE PRECISION NOT NULL DEFAULT 15,
  "maxUnitPrice" DOUBLE PRECISION,
  "maxBudget" DOUBLE PRECISION,
  "minConfidence" TEXT NOT NULL DEFAULT 'MEDIUM',
  "targetMarginPct" DOUBLE PRECISION NOT NULL DEFAULT 20,
  "sellChannel" TEXT NOT NULL DEFAULT 'SHOPIFY',
  "hotSize" INTEGER NOT NULL DEFAULT 20,
  "warmSize" INTEGER NOT NULL DEFAULT 60,
  "hotHours" INTEGER NOT NULL DEFAULT 6,
  "warmHours" INTEGER NOT NULL DEFAULT 24,
  "coldHours" INTEGER NOT NULL DEFAULT 168,
  "setsPerTick" INTEGER NOT NULL DEFAULT 4,
  "dailyBraveCap" INTEGER NOT NULL DEFAULT 300,
  "dailyUnlockerCap" INTEGER NOT NULL DEFAULT 400,
  "dailyFactsCap" INTEGER NOT NULL DEFAULT 40,
  "digestHour" INTEGER NOT NULL DEFAULT 8,
  "lastDigestAt" TIMESTAMP(3),
  "lastRebuildAt" TIMESTAMP(3),
  "lockUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RadarSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RadarUsage" (
  "day" TEXT NOT NULL,
  "braveQueries" INTEGER NOT NULL DEFAULT 0,
  "unlockerLoads" INTEGER NOT NULL DEFAULT 0,
  "factsCalls" INTEGER NOT NULL DEFAULT 0,
  "setsScanned" INTEGER NOT NULL DEFAULT 0,
  "alerts" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "RadarUsage_pkey" PRIMARY KEY ("day")
);

CREATE TABLE IF NOT EXISTS "RadarRun" (
  "id" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'RUNNING',
  "setsScanned" INTEGER NOT NULL DEFAULT 0,
  "braveQueries" INTEGER NOT NULL DEFAULT 0,
  "unlockerLoads" INTEGER NOT NULL DEFAULT 0,
  "offersSeen" INTEGER NOT NULL DEFAULT 0,
  "newOrDropped" INTEGER NOT NULL DEFAULT 0,
  "goneMarked" INTEGER NOT NULL DEFAULT 0,
  "alertsSent" INTEGER NOT NULL DEFAULT 0,
  "note" TEXT,
  "error" TEXT,
  CONSTRAINT "RadarRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RadarRun_startedAt_idx" ON "RadarRun"("startedAt");
