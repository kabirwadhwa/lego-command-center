import { MarketplaceType, SyncStatus } from "@prisma/client";
import { prisma, pool } from "@/lib/prisma";
import { SyncService } from "@/services/marketplace/syncService";

describe("outbound sync jobs", () => {
  let jobId: string;

  afterAll(async () => {
    await prisma.syncJob.deleteMany({ where: { id: jobId } });
    await prisma.$disconnect();
    await pool.end();
  });

  it("a failed job succeeds when it is run again", async () => {
    await prisma.marketplace.upsert({
      where: { id: MarketplaceType.SHOPIFY },
      create: { id: MarketplaceType.SHOPIFY, name: "Shopify Store", status: "CONNECTED", mode: "DEMO" },
      update: { mode: "DEMO" },
    });
    const variant = await prisma.productVariant.findFirstOrThrow();
    const job = await prisma.syncJob.create({
      data: {
        marketplace: MarketplaceType.SHOPIFY,
        operation: "SYNC_INVENTORY",
        productVariantId: variant.id,
        status: SyncStatus.FAILED,
        attemptNumber: 4,
        errorDetails: "Mock sync connection failure.",
      },
    });
    jobId = job.id;
    expect((await SyncService.processJob(job.id)).success).toBe(true);
    expect((await prisma.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe(SyncStatus.SUCCESS);
  });
});
