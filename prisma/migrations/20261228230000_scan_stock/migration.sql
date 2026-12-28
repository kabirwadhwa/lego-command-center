ALTER TABLE "PlacementMove" ADD COLUMN "channel" TEXT, ADD COLUMN "stockChange" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ShopifyStockPending" ADD COLUMN "arrived" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ProductBarcode" (
    "code" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductBarcode_pkey" PRIMARY KEY ("code")
);
CREATE INDEX "ProductBarcode_productId_idx" ON "ProductBarcode"("productId");
ALTER TABLE "ProductBarcode" ADD CONSTRAINT "ProductBarcode_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "StockPush" (
    "id" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "channel" "MarketplaceType" NOT NULL,
    "units" INTEGER NOT NULL,
    "groupId" TEXT NOT NULL,
    "reversesId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "applied" INTEGER NOT NULL DEFAULT 0,
    "request" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StockPush_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StockPush_reversesId_key" ON "StockPush"("reversesId");
CREATE INDEX "StockPush_status_nextTryAt_idx" ON "StockPush"("status", "nextTryAt");
CREATE INDEX "StockPush_groupId_idx" ON "StockPush"("groupId");

CREATE TABLE "BolOffer" (
    "id" TEXT NOT NULL,
    "ean" TEXT NOT NULL,
    "reference" TEXT,
    "condition" TEXT,
    "method" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BolOffer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BolOffer_ean_idx" ON "BolOffer"("ean");
