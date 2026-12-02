import { NextResponse } from "next/server";
import { runDueRules } from "@/services/scouting/scoutService";
import { radarTick } from "@/services/scouting/radar/radarService";

/**
 * Runs the scouting automation: the Radar (when switched on) and any active
 * custom rules that are due. Safe to call often — a lock prevents overlapping
 * runs and only due sets are scanned.
 * POST with Authorization: Bearer $SHEET_SYNC_SECRET (e.g. a Railway cron every 15 min).
 */
export async function POST(request: Request) {
  const secret = process.env.SHEET_SYNC_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const radar = await radarTick("CRON");
  const runs = await runDueRules("SCHEDULE");
  return NextResponse.json({
    ok: true,
    radar: { status: radar.status, note: radar.note, setsScanned: radar.setsScanned, newOrDropped: radar.newOrDropped, alertsSent: radar.alertsSent, errors: radar.errors.slice(0, 5) },
    rulesRun: runs.length,
    itemsCreated: runs.reduce((a, r) => a + r.itemsCreated, 0),
  });
}
