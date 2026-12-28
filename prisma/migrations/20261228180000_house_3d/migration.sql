-- 3D house: counts, history and the plan. The plan itself is uploaded in the app, never stored in the repository.
-- AlterTable
ALTER TABLE "StockLocation" ADD COLUMN     "countedAt" TIMESTAMP(3),
ADD COLUMN     "maxUnits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "verified" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "UnknownBoxCount" (
    "id" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "UnknownBoxCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlacementMove" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "fromLocation" TEXT,
    "toLocation" TEXT,
    "quantity" INTEGER NOT NULL,
    "previous" INTEGER,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlacementMove_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HousePlan" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "plan" JSONB NOT NULL,
    "countStartedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HousePlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UnknownBoxCount_barcode_locationId_key" ON "UnknownBoxCount"("barcode", "locationId");

-- CreateIndex
CREATE INDEX "PlacementMove_createdAt_idx" ON "PlacementMove"("createdAt");

-- AddForeignKey
ALTER TABLE "UnknownBoxCount" ADD CONSTRAINT "UnknownBoxCount_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "StockLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

