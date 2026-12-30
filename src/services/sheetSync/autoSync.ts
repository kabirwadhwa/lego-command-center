import { prisma } from "@/lib/prisma";
import { checkStockDiscrepancies, stockPausedSince } from "@/services/marketplace/shopifyStock";
import { runSheetSync, recordSyncFailure, sheetHash } from "./applySync";
import { fetchSheetTabs } from "./sources";

let running = false;

/** Runs a sync when auto-sync is on and the last run is older than the interval. Never throws. */
export async function maybeAutoSync(): Promise<void> {
  if (running) return;
  try {
    const cfg = await prisma.sheetSync.findUnique({ where: { id: "default" } });
    if (!cfg || cfg.autoSyncMinutes <= 0 || (await stockPausedSince())) return;
    if (cfg.lastSyncAt && Date.now() - cfg.lastSyncAt.getTime() < cfg.autoSyncMinutes * 60_000) return;
    running = true;
    const tabs = await fetchSheetTabs();
    if (cfg.lastHash && cfg.lastHash === sheetHash(tabs)) {
      await prisma.sheetSync.update({ where: { id: "default" }, data: { lastSyncAt: new Date(), lastStatus: "OK" } });
      await checkStockDiscrepancies();
      return;
    }
    await runSheetSync({ ...tabs, zeroMissing: cfg.zeroMissing, actorId: "SYSTEM", actorName: "Auto sheet sync" });
  } catch (err) {
    await recordSyncFailure(err instanceof Error ? err.message : String(err)).catch(() => {});
  } finally {
    running = false;
  }
}
