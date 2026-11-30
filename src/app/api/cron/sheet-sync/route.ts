import { NextResponse } from "next/server";
import { runSheetSync, recordSyncFailure } from "@/services/sheetSync/applySync";
import { fetchSheetTabs } from "@/services/sheetSync/sources";
import { prisma } from "@/lib/prisma";

/** Scheduled sync (e.g. Railway cron / external pinger): POST with header Authorization: Bearer $SHEET_SYNC_SECRET */
export async function POST(request: Request) {
  const secret = process.env.SHEET_SYNC_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const tabs = await fetchSheetTabs();
    const cfg = await prisma.sheetSync.findUnique({ where: { id: "default" } });
    const s = await runSheetSync({ ...tabs, zeroMissing: cfg?.zeroMissing ?? true, actorId: "SYSTEM", actorName: "Scheduled sheet sync" });
    return NextResponse.json({ ok: true, onHandUnits: s.onHandUnits, balancesChanged: s.balancesChanged, issues: s.issueCount });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Sync failed";
    await recordSyncFailure(msg);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
