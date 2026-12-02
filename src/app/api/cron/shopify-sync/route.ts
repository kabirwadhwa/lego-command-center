import { NextResponse } from "next/server";
import { runShopifyStoreSync, recordShopifySyncFailure } from "@/services/marketplace/shopifyStoreSync";
import { shopifyEnvConfigured } from "@/services/marketplace/factory";

/** Scheduled Shopify read sync: POST with header Authorization: Bearer $SHEET_SYNC_SECRET */
export async function POST(request: Request) {
  const secret = process.env.SHEET_SYNC_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!shopifyEnvConfigured()) return NextResponse.json({ ok: false, error: "Shopify not configured" }, { status: 400 });
  try {
    const s = await runShopifyStoreSync();
    return NextResponse.json({ ok: true, variants: s.variants, matched: s.matched, orders: s.orders });
  } catch (err) {
    return NextResponse.json({ ok: false, error: await recordShopifySyncFailure(err) }, { status: 500 });
  }
}
