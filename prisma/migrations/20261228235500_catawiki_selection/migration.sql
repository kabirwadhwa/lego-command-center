-- Sets picked in the inventory for a Catawiki auction.
-- CreateTable
CREATE TABLE "CatawikiSelection" (
    "productVariantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "addedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatawikiSelection_pkey" PRIMARY KEY ("productVariantId")
);

-- AddForeignKey
ALTER TABLE "CatawikiSelection" ADD CONSTRAINT "CatawikiSelection_productVariantId_fkey" FOREIGN KEY ("productVariantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
