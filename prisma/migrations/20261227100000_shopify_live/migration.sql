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
