"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import { runShopifyStoreSync, recordShopifySyncFailure, ShopifySyncSummary } from "@/services/marketplace/shopifyStoreSync";
import { shopifyEnvConfigured } from "@/services/marketplace/factory";

export async function runShopifySyncAction(params: { fullOrderHistory?: boolean } = {}): Promise<
  { success: true; summary: ShopifySyncSummary } | { success: false; error: string }
> {
  await checkRole([UserRole.ADMIN, UserRole.FAMILY_SELLER]);
  if (!shopifyEnvConfigured()) {
    return {
      success: false,
      error: "Shopify is not configured. Add SHOPIFY_STORE_DOMAIN and either SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET or SHOPIFY_ADMIN_ACCESS_TOKEN in Railway.",
    };
  }
  try {
    const summary = await runShopifyStoreSync(params);
    for (const p of ["/marketplaces", "/marketplaces/shopify", "/sales", "/pricing", "/"]) revalidatePath(p);
    return { success: true, summary };
  } catch (err) {
    return { success: false, error: await recordShopifySyncFailure(err) };
  }
}
