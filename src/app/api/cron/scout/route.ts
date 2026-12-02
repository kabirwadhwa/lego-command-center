import { NextResponse } from "next/server";
import { runDueRules } from "@/services/scouting/scoutService";

/** Runs every active scouting rule that is due. POST with Authorization: Bearer $SHEET_SYNC_SECRET */
export async function POST(request: Request) {
  const secret = process.env.SHEET_SYNC_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const runs = await runDueRules("SCHEDULE");
  return NextResponse.json({ ok: true, rulesRun: runs.length, itemsCreated: runs.reduce((a, r) => a + r.itemsCreated, 0) });
}
