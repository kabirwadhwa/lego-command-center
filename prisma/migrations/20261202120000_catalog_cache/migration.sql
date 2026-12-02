-- CreateTable
CREATE TABLE "CatalogCache" (
    "key" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "payload" JSONB NOT NULL,
    "notFound" BOOLEAN NOT NULL DEFAULT false,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatalogCache_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "CatalogCache_fetchedAt_idx" ON "CatalogCache"("fetchedAt");
