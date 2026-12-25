"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import { importLocationMaster, linkBarcode, lookupScan, moveStock, putAway, takeOut } from "@/services/locationService";

const READERS = [UserRole.ADMIN, UserRole.FAMILY_SELLER, UserRole.VIEWER];
const WRITERS = [UserRole.ADMIN, UserRole.FAMILY_SELLER];

async function guarded<T>(roles: UserRole[], fn: (actor: { actorId: string; actorName: string }) => Promise<T>) {
  const user = await checkRole(roles);
  try {
    const data = await fn({ actorId: user.id, actorName: user.name });
    if (roles === WRITERS) for (const p of ["/locations", "/inventory", "/receiving"]) revalidatePath(p);
    return { success: true as const, data };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : "Unexpected error." };
  }
}

export async function lookupScanAction(code: string) {
  return guarded(READERS, () => lookupScan(code));
}

export async function putAwayAction(params: { productVariantId: string; locationId: string; quantity: number }) {
  return guarded(WRITERS, (a) => putAway({ ...params, ...a }));
}

export async function moveStockAction(params: { productVariantId: string; fromLocationId: string; toLocationId: string; quantity: number }) {
  return guarded(WRITERS, (a) => moveStock({ ...params, ...a }));
}

export async function takeOutAction(params: { productVariantId: string; locationId: string; quantity: number }) {
  return guarded(WRITERS, (a) => takeOut({ ...params, ...a }));
}

export async function linkBarcodeAction(params: { code: string; setNumber: string }) {
  return guarded(WRITERS, (a) => linkBarcode({ ...params, ...a }));
}

export async function importLocationMasterAction(params: { grid: unknown[][] }) {
  return guarded(WRITERS, (a) => importLocationMaster({ ...params, ...a }));
}
