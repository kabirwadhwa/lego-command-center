-- Location master details (floor plan data is imported in the app, never stored in the repository)
ALTER TABLE "StockLocation" ADD COLUMN "floor" TEXT;
ALTER TABLE "StockLocation" ADD COLUMN "room" TEXT;
ALTER TABLE "StockLocation" ADD COLUMN "storageType" TEXT;
ALTER TABLE "StockLocation" ADD COLUMN "kind" TEXT;
ALTER TABLE "StockLocation" ADD COLUMN "description" TEXT;

-- Units of an item at a location
CREATE TABLE "StockPlacement" (
    "id" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StockPlacement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StockPlacement_quantity_positive" CHECK ("quantity" > 0)
);
CREATE UNIQUE INDEX "StockPlacement_productVariantId_locationId_key" ON "StockPlacement"("productVariantId", "locationId");
CREATE INDEX "StockPlacement_locationId_idx" ON "StockPlacement"("locationId");
ALTER TABLE "StockPlacement" ADD CONSTRAINT "StockPlacement_productVariantId_fkey" FOREIGN KEY ("productVariantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockPlacement" ADD CONSTRAINT "StockPlacement_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "StockLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
