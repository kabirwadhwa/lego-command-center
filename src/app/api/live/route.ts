import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import prisma from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** Open pages ask this to know when stock or orders changed. */
export async function GET() {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const row = await prisma.integrationSync.findUnique({ where: { id: "live" }, select: { lastSyncAt: true } });
  return NextResponse.json({ version: row?.lastSyncAt?.getTime() ?? 0 });
}
