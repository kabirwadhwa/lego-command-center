-- 3D house: tasks (arrived, sale, reservation, swap), names on badges.
-- AlterTable
ALTER TABLE "PlacementMove" ADD COLUMN     "alreadyLeft" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "groupId" TEXT,
ADD COLUMN     "personId" INTEGER,
ADD COLUMN     "personName" TEXT,
ADD COLUMN     "picked" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reference" TEXT;

-- AlterTable
ALTER TABLE "StockLocation" ADD COLUMN     "countedBy" TEXT;

-- CreateTable
CREATE TABLE "HousePerson" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3),
    "location" TEXT,

    CONSTRAINT "HousePerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockReservation" (
    "id" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "personName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlacementMove_groupId_idx" ON "PlacementMove"("groupId");

-- CreateIndex
CREATE INDEX "PlacementMove_item_type_idx" ON "PlacementMove"("item", "type");

-- AddForeignKey
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_productVariantId_fkey" FOREIGN KEY ("productVariantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

