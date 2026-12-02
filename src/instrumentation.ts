/**
 * Runs once when the Next.js server starts. Starts the in-process scheduler
 * for scouting rules: every 15 minutes it runs the ACTIVE rules whose own
 * interval (default 3 h) has elapsed. Inactive rules never run on their own.
 * Set SCOUT_SCHEDULER=off to disable.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.SCOUT_SCHEDULER === "off" || process.env.NODE_ENV === "test") return;
  const g = globalThis as unknown as { __scoutTimer?: ReturnType<typeof setInterval> };
  if (g.__scoutTimer) return;
  const tick = async () => {
    try {
      const { runDueRules } = await import("./services/scouting/scoutService");
      await runDueRules("SCHEDULE");
    } catch (err) {
      console.error("[scout-scheduler]", err);
    }
  };
  g.__scoutTimer = setInterval(tick, 15 * 60 * 1000);
  setTimeout(tick, 60 * 1000);
}
