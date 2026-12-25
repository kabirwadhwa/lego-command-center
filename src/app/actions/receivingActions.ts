"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import {
  receivePurchaseItem,
  receiveByBarcode,
  linkBarcodeAndReceive,
  createLocation,
  deleteLocation,
  setVariantLocation,
} from "@/services/receivingService";

const WRITERS = [UserRole.ADMIN, UserRole.FAMILY_SELLER];

function refresh() {
  for (const p of ["/purchases", "/receiving", "/inventory", "/locations", "/"]) revalidatePath(p);
}

async function guarded<T>(fn: (actor: { actorId: string; actorName: string }) => Promise<T>) {
  const user = await checkRole(WRITERS);
  try {
    const data = await fn({ actorId: user.id, actorName: user.name });
    refresh();
    return { success: true as const, data };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : "Unexpected error." };
  }
}

export async function receivePurchaseItemAction(params: { purchaseItemId: string; quantity?: number; location?: string }) {
  return guarded((a) => receivePurchaseItem({ ...a, ...params }));
}

export async function scanBarcodeAction(params: { code: string; location?: string }) {
  return guarded((a) => receiveByBarcode({ ...a, ...params }));
}

export async function linkBarcodeAndReceiveAction(params: { code: string; purchaseItemId: string; location?: string }) {
  return guarded((a) => linkBarcodeAndReceive({ ...a, ...params }));
}

export async function createLocationAction(params: { name: string; notes?: string }) {
  return guarded(() => createLocation(params.name, params.notes));
}

export async function deleteLocationAction(params: { id: string }) {
  return guarded(() => deleteLocation(params.id));
}

export async function setVariantLocationAction(params: { productVariantId: string; location: string | null }) {
  return guarded((a) => setVariantLocation({ ...a, ...params }));
}
