-- CreateTable
CREATE TABLE "ShopifyStoreVariant" (
    "id" TEXT NOT NULL,
    "shopifyProductId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "variantTitle" TEXT,
    "sku" TEXT,
    "barcode" TEXT,
    "price" DECIMAL(12,2) NOT NULL,
    "compareAtPrice" DECIMAL(12,2),
    "quantity" INTEGER,
    "status" TEXT NOT NULL,
    "handle" TEXT,
    "imageUrl" TEXT,
    "storeUrl" TEXT,
    "setNumber" TEXT,
    "productVariantId" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopifyStoreVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationSync" (
    "id" TEXT NOT NULL,
    "lastSyncAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "lastSummaryJson" TEXT,
    "lastOrderSyncAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationSync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShopifyStoreVariant_productVariantId_idx" ON "ShopifyStoreVariant"("productVariantId");

-- CreateIndex
CREATE INDEX "ShopifyStoreVariant_setNumber_idx" ON "ShopifyStoreVariant"("setNumber");
