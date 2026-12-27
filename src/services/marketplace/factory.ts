import { MarketplaceType } from "@prisma/client";
import prisma from "@/lib/prisma";
import { MarketplaceAdapter } from "./types";
import { ShopifyAdapter } from "./shopify";
import { BolAdapter } from "./bol";
import { bolEnvConfigured } from "./bolClient";
import { CatawikiAdapter } from "./catawiki";

/** Store domain plus either a static token or client ID + secret in the environment. */
export function shopifyEnvConfigured(): boolean {
  const domain = process.env.SHOPIFY_STORE_DOMAIN || process.env.SHOPIFY_SHOP_DOMAIN || process.env.SHOPIFY_STORE_URL;
  const token = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN || process.env.SHOPIFY_ACCESS_TOKEN;
  const client = process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET;
  return !!domain && (!!token || !!client);
}

export class MarketplaceFactory {
  static async getAdapter(type: MarketplaceType): Promise<MarketplaceAdapter> {
    const config = await prisma.marketplace.findUnique({
      where: { id: type },
    });

    const mode = (config?.mode === "REAL" ? "REAL" : "DEMO") as "REAL" | "DEMO";
    
    const mergedCreds: Record<string, string> = {};
    if (config?.credentialsJson) {
      try {
        Object.assign(mergedCreds, JSON.parse(config.credentialsJson));
      } catch {}
    }

    if (type === MarketplaceType.SHOPIFY) {
      // Accept every env name used across README/.env.example/Railway so real credentials are never silently ignored
      const shopDomain =
        process.env.SHOPIFY_STORE_DOMAIN || process.env.SHOPIFY_SHOP_DOMAIN || process.env.SHOPIFY_STORE_URL;
      const shopToken = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN || process.env.SHOPIFY_ACCESS_TOKEN;
      if (shopDomain) mergedCreds.shopName = shopDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
      if (shopToken) mergedCreds.accessToken = shopToken;
      if (process.env.SHOPIFY_CLIENT_ID) mergedCreds.clientId = process.env.SHOPIFY_CLIENT_ID.trim();
      if (process.env.SHOPIFY_CLIENT_SECRET) mergedCreds.clientSecret = process.env.SHOPIFY_CLIENT_SECRET.trim();
      // Environment credentials win over anything saved earlier in the database:
      // an old saved token must not shadow the Dev Dashboard client credentials.
      if (!shopToken && process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET) delete mergedCreds.accessToken;
      // Shopify signs webhooks with the app's client secret.
      const webhookSecret = process.env.SHOPIFY_WEBHOOK_SECRET || process.env.SHOPIFY_CLIENT_SECRET;
      if (webhookSecret) mergedCreds.webhookSecret = webhookSecret;
    } else if (type === MarketplaceType.BOL) {
      if (process.env.BOL_CLIENT_ID) mergedCreds.clientId = process.env.BOL_CLIENT_ID.trim();
      if (process.env.BOL_CLIENT_SECRET) mergedCreds.clientSecret = process.env.BOL_CLIENT_SECRET.trim();
    }

    // Real credentials in the environment mean the store is live: use REAL mode
    // without needing a toggle in the UI.
    const effectiveMode =
      (type === MarketplaceType.SHOPIFY && shopifyEnvConfigured()) || (type === MarketplaceType.BOL && bolEnvConfigured()) ? "REAL" : mode;

    const credentialsJson = JSON.stringify(mergedCreds);

    switch (type) {
      case MarketplaceType.SHOPIFY:
        return new ShopifyAdapter(effectiveMode, credentialsJson);
      case MarketplaceType.BOL:
        return new BolAdapter(effectiveMode, credentialsJson);
      case MarketplaceType.CATAWIKI:
        return new CatawikiAdapter(mode, credentialsJson);
      default:
        throw new Error(`Unsupported marketplace type: ${type}`);
    }
  }
}
