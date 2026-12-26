-- One row per object sold on Catawiki, from the seller's Orders export. No buyer details.
CREATE TABLE "CatawikiObject" (
    "objectNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "auction" TEXT,
    "auctionEnd" TIMESTAMP(3) NOT NULL,
    "orderNumber" TEXT,
    "orderDate" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "cancellationReason" TEXT,
    "country" TEXT,
    "bid" DECIMAL(12,2) NOT NULL,
    "shipping" DECIMAL(12,2) NOT NULL,
    "commission" DECIMAL(12,2),
    "payout" DECIMAL(12,2),
    "payoutPlanned" TIMESTAMP(3),
    "payoutDate" TIMESTAMP(3),
    "paidOut" BOOLEAN NOT NULL DEFAULT false,
    "manualSets" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CatawikiObject_pkey" PRIMARY KEY ("objectNumber")
);
CREATE INDEX "CatawikiObject_status_idx" ON "CatawikiObject"("status");

CREATE TABLE "CatawikiImport" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "exportedAt" TIMESTAMP(3),
    "periodFrom" TIMESTAMP(3) NOT NULL,
    "periodTo" TIMESTAMP(3) NOT NULL,
    "objects" INTEGER NOT NULL,
    "changes" JSONB NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CatawikiImport_pkey" PRIMARY KEY ("id")
);

-- A Google Sheet sale that is also in a marketplace file: kept, but left out of every total
ALTER TABLE "Sale" ADD COLUMN "duplicateOf" TEXT;
