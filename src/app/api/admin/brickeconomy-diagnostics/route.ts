import { NextResponse } from "next/server";
import { checkRole } from "@/lib/auth";
import { UserRole } from "@prisma/client";
import { apiKey, fetchUsage, fetchSetFacts } from "@/services/pricing/setFacts/brickEconomyClient";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/brickeconomy-diagnostics          -> key present + today's quota (free call)
 * GET /api/admin/brickeconomy-diagnostics?q=10255  -> also one live lookup (costs 1 of 100)
 */
export async function GET(request: Request) {
  try {
    await checkRole([UserRole.ADMIN]);
  } catch {
    return NextResponse.json({ error: "Unauthorized. Admin role required." }, { status: 403 });
  }
  if (!apiKey()) return NextResponse.json({ configured: false, error: "BRICKECONOMY_API_KEY is not set" });

  const q = new URL(request.url).searchParams.get("q");
  const out: Record<string, unknown> = { configured: true };
  try {
    out.usage = await fetchUsage();
  } catch (err) {
    out.usageError = err instanceof Error ? err.message : String(err);
  }
  if (q) {
    try {
      out.sample = await fetchSetFacts(q);
    } catch (err) {
      out.sampleError = err instanceof Error ? err.message : String(err);
    }
  }
  return NextResponse.json(out);
}
