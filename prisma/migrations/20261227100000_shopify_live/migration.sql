ALTER TABLE "SheetSync" ADD COLUMN "lastHash" TEXT;
ALTER TABLE "IntegrationSync" ADD COLUMN "liveOrdersAt" TIMESTAMP(3),
ADD COLUMN "webhookStatus" TEXT;

CREATE TABLE "ShopifyStockPending" (
    "productVariantId" TEXT NOT NULL,
    "units" INTEGER NOT NULL,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopifyStockPending_pkey" PRIMARY KEY ("productVariantId")
);

-- From now on a change of this number moves our stock. Start from the first number
-- read after the release, so older differences are not applied.
UPDATE "ShopifyStoreVariant" SET "quantity" = NULL;

-- The sheet uploaded on 27 Dec 2026 lowered no set since the one of 30 Nov, so it misses every
-- Shopify sale in between. The first read takes those off our stock, once.
INSERT INTO "IntegrationSync" ("id", "lastSyncAt", "updatedAt")
SELECT 'shopify-catch-up', '2026-11-30 04:07:10', NOW()
WHERE EXISTS (SELECT 1 FROM "IntegrationSync" WHERE "id" = 'shopify');
