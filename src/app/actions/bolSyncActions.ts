"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import { bolEnvConfigured } from "@/services/marketplace/bolClient";
import { recordBolSyncFailure, runBolSync } from "@/services/marketplace/bolSync";

export async function runBolSyncAction(): Promise<{ success: true; message: string } | { success: false; error: string }> {
  await checkRole([UserRole.ADMIN, UserRole.FAMILY_SELLER]);
  if (!bolEnvConfigured()) return { success: false, error: "Add BOL_CLIENT_ID and BOL_CLIENT_SECRET in Railway first." };
  try {
    const s = await runBolSync();
    for (const p of ["/marketplaces/bol", "/inventory", "/sales", "/analytics", "/phone"]) revalidatePath(p);
    return { success: true, message: `${s.orders} changed order(s) read, ${s.salesCreated} new.` };
  } catch (err) {
    return { success: false, error: await recordBolSyncFailure(err) };
  }
}
