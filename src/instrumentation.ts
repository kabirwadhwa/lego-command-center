/**
 * Runs once when the Next.js server starts and starts the in-process schedulers.
 *
 * Every 15 minutes: the ACTIVE scouting rules whose own interval (default 3 h) has elapsed, and
 * the Radar when it is switched on. SCOUT_SCHEDULER=off disables it.
 *
 * Every minute: changed Shopify orders (every 15 minutes the whole store), and the Google Sheet
 * when its automatic sync is on and due. LIVE_SCHEDULER=off disables it.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV === "test") return;
  const g = globalThis as unknown as { __scoutTimer?: ReturnType<typeof setInterval>; __liveTimer?: ReturnType<typeof setInterval> };

  if (process.env.SCOUT_SCHEDULER !== "off" && !g.__scoutTimer) {
    const tick = async () => {
      try {
        const { runDueRules } = await import("./services/scouting/scoutService");
        await runDueRules("SCHEDULE");
        // Radar: scans the sets that are due (does nothing while switched off).
        const { radarTick } = await import("./services/scouting/radar/radarService");
        await radarTick("SCHEDULE");
      } catch (err) {
        console.error("[scout-scheduler]", err);
      }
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
