-- CreateTable
CREATE TABLE "ScoutItem" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "setNumber" TEXT NOT NULL,
    "name" TEXT,
    "imageUrl" TEXT,
    "source" TEXT NOT NULL,
    "seller" TEXT,
    "host" TEXT,
    "country" TEXT,
    "url" TEXT,
    "condition" TEXT NOT NULL DEFAULT 'NEW',
    "askPrice" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "quantityAvailable" INTEGER,
    "referencePrice" DECIMAL(12,2),
    "referenceBasis" TEXT,
    "discountPct" DOUBLE PRECISION,
    "expectedProfit" DECIMAL(12,2),
    "maxBuyPrice" DECIMAL(12,2),
    "suggestedQty" INTEGER,
    "maxBudget" DECIMAL(12,2),
    "confidence" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "reasons" TEXT,
    "status" TEXT NOT NULL DEFAULT 'WATCHLIST',
    "origin" TEXT NOT NULL DEFAULT 'MANUAL',
    "ruleId" TEXT,
    "notes" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScoutItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoutRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "setNumbers" TEXT NOT NULL,
    "countries" TEXT NOT NULL DEFAULT 'BE,NL,DE',
    "hosts" TEXT,
    "includeBrickLink" BOOLEAN NOT NULL DEFAULT true,
    "includeWeb" BOOLEAN NOT NULL DEFAULT true,
    "sellerCountries" TEXT,
    "minDiscountPct" DOUBLE PRECISION NOT NULL DEFAULT 20,
    "maxUnitPrice" DOUBLE PRECISION,
    "minConfidence" TEXT NOT NULL DEFAULT 'MEDIUM',
    "targetMarginPct" DOUBLE PRECISION NOT NULL DEFAULT 20,
    "sellChannel" TEXT NOT NULL DEFAULT 'SHOPIFY',
    "intervalHours" INTEGER NOT NULL DEFAULT 3,
    "maxSetsPerRun" INTEGER NOT NULL DEFAULT 10,
    "lastRunAt" TIMESTAMP(3),
    "lastRunSummary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScoutRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoutRun" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "setsScouted" INTEGER NOT NULL DEFAULT 0,
    "webQueries" INTEGER NOT NULL DEFAULT 0,
    "offersSeen" INTEGER NOT NULL DEFAULT 0,
    "itemsCreated" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "ScoutRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScoutItem_fingerprint_key" ON "ScoutItem"("fingerprint");

-- CreateIndex
CREATE INDEX "ScoutItem_status_idx" ON "ScoutItem"("status");

-- CreateIndex
CREATE INDEX "ScoutItem_setNumber_idx" ON "ScoutItem"("setNumber");

-- CreateIndex
CREATE INDEX "ScoutRun_ruleId_startedAt_idx" ON "ScoutRun"("ruleId", "startedAt");

-- AddForeignKey
ALTER TABLE "ScoutRun" ADD CONSTRAINT "ScoutRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "ScoutRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
