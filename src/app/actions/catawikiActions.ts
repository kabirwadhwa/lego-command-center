"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import { CatawikiChanges, importCatawikiOrders, RebuildResult, setCatawikiSets } from "@/services/catawiki/catawikiSales";
import { CatawikiRow, CatawikiStatus } from "@/services/catawiki/ordersFile";

const ROLES = [UserRole.ADMIN, UserRole.FAMILY_SELLER];
const STATUSES: CatawikiStatus[] = ["WAITING_PAYMENT", "UNPAID", "CANCELLED", "READY_TO_SHIP", "SHIPPED", "DELIVERED", "PICKED_UP", "OTHER"];

function refresh() {
  for (const p of ["/marketplaces/catawiki", "/analytics", "/sales", "/phone", "/"]) revalidatePath(p);
}

const isDate = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const dateOrNull = (v: unknown) => v === null || isDate(v);
const isAmount = (v: unknown) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e8;
const amountOrNull = (v: unknown) => v === null || isAmount(v);

function validRow(r: CatawikiRow): boolean {
  return (
    !!r &&
    /^\d{1,20}$/.test(String(r.objectNumber)) &&
    typeof r.title === "string" &&
    STATUSES.includes(r.status) &&
    isDate(r.auctionEnd) &&
    [r.orderDate, r.payoutPlanned, r.payoutDate].every(dateOrNull) &&
    [r.bid, r.shipping].every(isAmount) &&
    [r.commission, r.payout].every(amountOrNull)
  );
}

export async function importCatawikiOrdersAction(params: {
  fileName: string;
  exportedAt: string | null;
  rows: CatawikiRow[];
}): Promise<{ success: true; changes: CatawikiChanges; pushed: number; rebuild: RebuildResult } | { success: false; error: string }> {
  const user = await checkRole(ROLES);
  if (!Array.isArray(params.rows) || params.rows.length === 0 || params.rows.length > 20_000 || !params.rows.every(validRow) || !dateOrNull(params.exportedAt)) {
    return { success: false, error: "The file could not be read. Export it again from Catawiki's Orders page." };
  }
  try {
    const result = await importCatawikiOrders({ ...params, fileName: String(params.fileName), actorId: user.id, actorName: user.name });
    refresh();
    return { success: true, ...result };
  } catch (err) {
    console.error("[catawiki] import failed:", err);
    return { success: false, error: err instanceof Error ? err.message : "The upload failed. Nothing was changed." };
  }
}

export async function setCatawikiSetsAction(objectNumber: string, sets: string): Promise<{ success: boolean; error?: string }> {
  await checkRole(ROLES);
  const { missing } = await setCatawikiSets(String(objectNumber), String(sets).slice(0, 200));
  if (missing.length) return { success: false, error: `Not in the inventory: ${missing.join(", ")}` };
  refresh();
  return { success: true };
}
