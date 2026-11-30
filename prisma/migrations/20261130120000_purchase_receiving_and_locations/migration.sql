-- Purchases -> Receiving -> Inventory flow
ALTER TYPE "PurchaseStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_RECEIVED';

ALTER TABLE "PurchaseItem" ADD COLUMN "receivedQuantity" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PurchaseItem" ADD COLUMN "lastReceivedAt" TIMESTAMP(3);

-- Everything logged before this migration was already added to stock at purchase time
UPDATE "PurchaseItem" pi
SET "receivedQuantity" = pi."quantity"
FROM "Purchase" p
WHERE p."id" = pi."purchaseId" AND p."status" = 'RECEIVED';

CREATE TABLE "StockLocation" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StockLocation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StockLocation_name_key" ON "StockLocation"("name");

-- Seed the location list from locations already typed on products
INSERT INTO "StockLocation" ("id", "name")
SELECT gen_random_uuid()::text, loc
FROM (SELECT DISTINCT TRIM("storageLocation") AS loc FROM "ProductVariant"
      WHERE "storageLocation" IS NOT NULL AND TRIM("storageLocation") <> '') s
ON CONFLICT ("name") DO NOTHING;
