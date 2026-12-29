/**
 * Runs once when the Next.js server starts and starts the in-process schedulers.
 *
 * Every 15 minutes: the ACTIVE scouting rules whose own interval (default 3 h) has elapsed, and
 * the Radar when it is switched on. SCOUT_SCHEDULER=off disables it.
 *
 * Every minute: changed Shopify orders (every 15 minutes the whole store), and the Google Sheet
 * when its automatic sync is on and due. Every 30 minutes: bol orders, once the bol keys are set.
 * Also sends scanned stock changes the shops did not take yet, and learns box barcodes.
 * LIVE_SCHEDULER=off disables it.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV === "test") return;
  const g = globalThis as unknown as { __scoutTimer?: ReturnType<typeof setInterval>; __liveTimer?: ReturnType<typeof setInterval> };

  if (process.env.SCOUT_SCHEDULER !== "off" && !g.__scoutTimer) {
    // Each part on its own: a failing rule must not keep the Radar from running.
    const attempt = async (name: string, job: () => Promise<unknown>) => {
      try {
        await job();
      } catch (err) {
        console.error(`[scout-scheduler] ${name}:`, err);
      }
    };
    const tick = async () => {
      // Radar: scans the sets that are due (does nothing while switched off).
      await attempt("radar", async () => (await import("./services/scouting/radar/radarService")).radarTick("SCHEDULE"));
      await attempt("rules", async () => (await import("./services/scouting/scoutService")).runDueRules("SCHEDULE"));
    };
    g.__scoutTimer = setInterval(tick, 15 * 60 * 1000);
    setTimeout(tick, 60 * 1000);
  }

  if (process.env.LIVE_SCHEDULER !== "off" && !g.__liveTimer) {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const { shopifyTick } = await import("./services/marketplace/shopifyLive");
        await shopifyTick();
        const { maybeAutoSync } = await import("./services/sheetSync/autoSync");
        await maybeAutoSync();
        const { bolTick } = await import("./services/marketplace/bolSync");
        void bolTick(); // the first run reads three months and must not hold up the rest
        const { pushStock } = await import("./services/marketplace/stockPush");
        void pushStock(); // scans that a shop did not take yet
        const { barcodeTick } = await import("./services/barcodeService");
        await barcodeTick();
        const { recogniseCounted, nameSets } = await import("./services/houseService");
        await recogniseCounted();
        await nameSets();
      } catch (err) {
        console.error("[live-scheduler]", err);
      } finally {
        busy = false;
      }
    };
    g.__liveTimer = setInterval(tick, 60 * 1000);
    setTimeout(tick, 15 * 1000);
  }
}
