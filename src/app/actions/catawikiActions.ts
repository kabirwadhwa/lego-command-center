"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import { DomainError } from "@/lib/domainError";
import { CatawikiChanges, importCatawikiOrders, RebuildResult, setCatawikiSets } from "@/services/catawiki/catawikiSales";
import { StockResult, outgoingUnits, updateChannelStock, waitingChannelStock } from "@/services/marketplace/channelStock";
import { selectForCatawiki, setCatawikiQuantity } from "@/services/catawiki/selection";
import { CatawikiRow, CatawikiStatus } from "@/services/catawiki/ordersFile";

const ROLES = [UserRole.ADMIN, UserRole.FAMILY_SELLER];
const STATUSES: CatawikiStatus[] = ["WAITING_PAYMENT", "UNPAID", "CANCELLED", "READY_TO_SHIP", "SHIPPED", "DELIVERED", "PICKED_UP", "OTHER"];

function refresh() {
  for (const p of ["/marketplaces/catawiki", "/marketplaces/bol", "/inventory", "/alerts", "/analytics", "/sales", "/phone", "/"]) revalidatePath(p);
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
}): Promise<{ success: true; changes: CatawikiChanges; pushed: number; rebuild: RebuildResult; stock: StockResult } | { success: false; error: string }> {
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

/** `units` is the number the person saw: if the list changed since, they look at it again first. */
export async function approveChannelStockAction(units: number): Promise<{ success: true } | { success: false; error: string }> {
  const user = await checkRole(ROLES);
  try {
    if (outgoingUnits(await waitingChannelStock()) !== units) {
      refresh();
      return { success: false, error: "The list has changed. Reload the page and check it again." };
    }
    await updateChannelStock({ approvedBy: user.name });
    refresh();
    return { success: true };
  } catch (err) {
    console.error("[channel stock] approval failed:", err);
    return { success: false, error: "That did not work. Nothing was changed." };
  }
}

export async function setCatawikiSetsAction(objectNumber: string, sets: string): Promise<{ success: boolean; error?: string }> {
  await checkRole(ROLES);
  const { missing } = await setCatawikiSets(String(objectNumber), String(sets).slice(0, 200));
  if (missing.length) return { success: false, error: `Not in the inventory: ${missing.join(", ")}` };
  refresh();
  return { success: true };
}

async function changeSelection(change: (actorName: string) => Promise<void>): Promise<{ success: boolean; error?: string }> {
  const user = await checkRole(ROLES);
  try {
    await change(user.name);
  } catch (err) {
    if (err instanceof DomainError) return { success: false, error: err.message };
    console.error("[catawiki] selection failed:", err);
    return { success: false, error: "That did not work. Nothing was changed." };
  }
  for (const p of ["/inventory", "/inventory/catawiki"]) revalidatePath(p);
  return { success: true };
}

export async function selectForCatawikiAction(productVariantId: string, selected: boolean) {
  return changeSelection((actorName) => selectForCatawiki({ productVariantId: String(productVariantId), selected: selected === true, actorName }));
}

export async function setCatawikiQuantityAction(productVariantId: string, quantity: number) {
  return changeSelection(() => setCatawikiQuantity(String(productVariantId), quantity));
}
