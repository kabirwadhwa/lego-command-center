import { NextResponse } from "next/server";
import { bolEnvConfigured } from "@/services/marketplace/bolClient";
import { recordBolSyncFailure, runBolSync } from "@/services/marketplace/bolSync";

/** Reads bol orders now: POST with header Authorization: Bearer $SHEET_SYNC_SECRET */
export async function POST(request: Request) {
  const secret = process.env.SHEET_SYNC_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!bolEnvConfigured()) return NextResponse.json({ ok: false, error: "bol not configured" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...(await runBolSync()) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: await recordBolSyncFailure(err) }, { status: 500 });
  }
}
