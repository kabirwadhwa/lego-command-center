-- Google Sheet (LOTS/SALES) mirror
ALTER TABLE "Purchase" ADD COLUMN "externalRef" TEXT;
ALTER TABLE "Purchase" ADD COLUMN "source" TEXT;
CREATE UNIQUE INDEX "Purchase_externalRef_key" ON "Purchase"("externalRef");

ALTER TABLE "PurchaseItem" ADD COLUMN "externalRef" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "availabilityStatus" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "capitalRole" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "vatRegime" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "location" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "invoiceRef" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "notes" TEXT;
ALTER TABLE "PurchaseItem" ADD COLUMN "qtySold" INTEGER;
ALTER TABLE "PurchaseItem" ADD COLUMN "qtyRemaining" INTEGER;
CREATE UNIQUE INDEX "PurchaseItem_externalRef_key" ON "PurchaseItem"("externalRef");

CREATE TABLE "SheetSync" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "spreadsheetId" TEXT,
    "lotsCsvUrl" TEXT,
    "salesCsvUrl" TEXT,
    "enrichmentCsvUrl" TEXT,
    "autoSyncMinutes" INTEGER NOT NULL DEFAULT 0,
    "zeroMissing" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "lastSummaryJson" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SheetSync_pkey" PRIMARY KEY ("id")
);
