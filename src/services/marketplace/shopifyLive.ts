/**
 * Keeps the tool in step with Shopify as it happens.
 *  - Shopify notifies /api/webhooks/shopify of changed orders, products and stock.
 *    A notification only says WHAT changed; the current state is always read from Shopify,
 *    so late, double or out-of-order notifications do no harm.
 *  - Every minute: orders changed since the last check, with the stock of what they contain.
 *    Works without notifications too.
 *  - Every 15 minutes: the whole store (runShopifyStoreSync).
 */

import crypto from "crypto";
import { AlertSeverity, AlertType, EventStatus, MarketplaceType } from "@prisma/client";
import prisma from "@/lib/prisma";
import { sendPush } from "@/services/notifications/pushService";
import { shopifyEnvConfigured } from "./factory";
import { forgetShopifyAccessToken } from "./shopify";
import { withShopifyLock } from "./shopifyLock";
import { checkStockDiscrepancies, markLiveChange } from "./shopifyStock";
import {
  ORDERS_QUERY,
  ORDER_FIELDS,
  VARIANT_FIELDS,
  applyOrders,
  applyVariants,
  buildMatcher,
  getShopifyAdapter,
  paginate,
  recordShopifySyncFailure,
  runShopifyStoreSync,
} from "./shopifyStoreSync";

/* eslint-disable @typescript-eslint/no-explicit-any */

const SYNC_ID = "shopify";
const FULL_SYNC_MS = 15 * 60_000;
const DEAD_AFTER_MS = 60 * 60_000;
const DEAD_ALERT = "Shopify connection: ";

/** Topics we ask for, with the only fields Shopify should send: no customer data reaches us this way. */
export const WEBHOOK_TOPICS: Record<string, string[]> = {
  ORDERS_CREATE: ["id", "admin_graphql_api_id", "updated_at"],
  ORDERS_UPDATED: ["id", "admin_graphql_api_id", "updated_at"],
  PRODUCTS_CREATE: ["id", "admin_graphql_api_id", "updated_at"],
  PRODUCTS_UPDATE: ["id", "admin_graphql_api_id", "updated_at"],
  PRODUCTS_DELETE: ["id"],
  INVENTORY_LEVELS_UPDATE: ["inventory_item_id", "updated_at"],
};

/* ------------------------------------------------------------------ */
/* Notifications from Shopify                                          */
/* ------------------------------------------------------------------ */

/** Shopify signs with the app's client secret; a key saved in the tool or set by hand is accepted too. */
export async function webhookSecrets(): Promise<string[]> {
  const row = await prisma.marketplace.findUnique({ where: { id: MarketplaceType.SHOPIFY }, select: { credentialsJson: true } });
  let saved: string | undefined;
  try {
    saved = row?.credentialsJson ? JSON.parse(row.credentialsJson).webhookSecret : undefined;
  } catch {
    saved = undefined;
  }
  return [process.env.SHOPIFY_WEBHOOK_SECRET, process.env.SHOPIFY_CLIENT_SECRET, saved].map((s) => s?.trim()).filter((s): s is string => !!s);
}

export function signatureMatches(rawBody: string, header: string | null, secrets: string[]): boolean {
  if (!header) return false;
  const given = Buffer.from(header, "utf8");
  return secrets.some((secret) => {
    const expected = Buffer.from(crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64"), "utf8");
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  });
}

/** Reads what a stored notification points at and brings the tool up to date. Never throws. */
export async function processShopifyEvent(eventId: string): Promise<void> {
  try {
    const event = await prisma.marketplaceEvent.findUniqueOrThrow({ where: { id: eventId } });
    const body = JSON.parse(event.payload || "{}");
    const topic = event.eventType;
    if (topic.startsWith("orders/")) await refreshOrders([gid("Order", body)]);
    else if (topic === "products/delete") await removeProduct(gid("Product", body));
    else if (topic.startsWith("products/")) await refreshProduct(gid("Product", body));
    else if (topic === "inventory_levels/update") await refreshInventoryItem(`gid://shopify/InventoryItem/${body.inventory_item_id}`);
    await prisma.marketplaceEvent.update({ where: { id: eventId }, data: { processingStatus: EventStatus.SUCCESS, processedAt: new Date() } });
  } catch (err) {
    const failureReason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    console.error("[shopify] notification failed, the next check repairs it:", failureReason);
    await prisma.marketplaceEvent
      .update({ where: { id: eventId }, data: { processingStatus: EventStatus.FAILED, processedAt: new Date(), failureReason } })
      .catch(() => {});
  }
}

function gid(type: string, body: any): string {
  return body.admin_graphql_api_id ?? `gid://shopify/${type}/${body.id}`;
}

/* ------------------------------------------------------------------ */
/* Reading single things                                               */
/* ------------------------------------------------------------------ */

async function storeVariants(nodes: any[]) {
  if (nodes.length === 0) return;
  const r = await applyVariants(nodes, await buildMatcher());
  await markLiveChange();
  if (r.stockMoved || r.problems.length) await checkStockDiscrepancies(r.problems);
}

/** Stores orders and re-reads the stock of everything in them. */
async function storeOrders(orders: any[]) {
  if (orders.length === 0) return;
  await applyOrders(orders, await buildMatcher(), { notify: true });
  const ids = [...new Set(orders.flatMap((o) => (o.lineItems?.nodes ?? []).map((li: any) => li.variant?.id)).filter(Boolean))];
  const adapter = await getShopifyAdapter();
  const nodes: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const data = await adapter.graphql(`query Variants($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { ${VARIANT_FIELDS} } } }`, {
      ids: ids.slice(i, i + 100),
    });
    nodes.push(...(data?.nodes ?? []).filter((n: any) => n?.id));
  }
  await storeVariants(nodes);
  await markLiveChange();
}

function refreshOrders(ids: string[]) {
  return withShopifyLock(async () => {
    const adapter = await getShopifyAdapter();
    const data = await adapter.graphql(`query Orders($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { ${ORDER_FIELDS} } } }`, { ids });
    await storeOrders((data?.nodes ?? []).filter((n: any) => n?.id));
  });
}

function refreshProduct(id: string) {
  return withShopifyLock(async () => {
    const adapter = await getShopifyAdapter();
    const data = await adapter.graphql(`query Product($id: ID!) { product(id: $id) { variants(first: 250) { nodes { ${VARIANT_FIELDS} } } } }`, { id });
    const nodes: any[] = data?.product?.variants?.nodes ?? [];
    if (data?.product) await forgetVariants(id, nodes.map((n) => n.id));
    await storeVariants(nodes);
  });
}

function removeProduct(id: string) {
  return withShopifyLock(async () => {
    await forgetVariants(id, []);
    await markLiveChange();
  });
}

/** Drops variants of a product that no longer exist. Our stock does not change: the boxes are still here. */
async function forgetVariants(shopifyProductId: string, keep: string[]) {
  const gone = await prisma.shopifyStoreVariant.findMany({ where: { shopifyProductId, id: { notIn: keep } }, select: { id: true } });
  if (gone.length === 0) return;
  const ids = gone.map((g) => g.id);
  await prisma.marketplaceListing.deleteMany({ where: { marketplace: MarketplaceType.SHOPIFY, externalListingId: { in: ids } } });
  await prisma.shopifyStoreVariant.deleteMany({ where: { id: { in: ids } } });
}

function refreshInventoryItem(id: string) {
  return withShopifyLock(async () => {
    const adapter = await getShopifyAdapter();
    const data = await adapter.graphql(`query Item($id: ID!) { inventoryItem(id: $id) { variant { ${VARIANT_FIELDS} } } }`, { id });
    const variant = data?.inventoryItem?.variant;
    if (variant) await storeVariants([variant]);
  });
}

/** Orders changed since the last check. */
export function checkRecentOrders(): Promise<number> {
  return withShopifyLock(async () => {
    const state = await prisma.integrationSync.findUnique({ where: { id: SYNC_ID } });
    // The full sync has to run once first; it also decides what counts as new.
    if (!state?.lastOrderSyncAt) return 0;
    const startedAt = new Date();
    const from = state.liveOrdersAt ?? state.lastOrderSyncAt;
    // Overlap, because Shopify's search can lag a little behind.
    const since = new Date(from.getTime() - 2 * 60_000);
    const orders = await paginate<any>(await getShopifyAdapter(), ORDERS_QUERY, "orders", { q: `updated_at:>='${since.toISOString()}'` }, 10);
    const fresh = orders.filter((o) => !seenOrders.has(`${o.id}|${o.updatedAt}`));
    await storeOrders(fresh);
    seenOrders = new Set(orders.map((o) => `${o.id}|${o.updatedAt}`));
    await prisma.integrationSync.update({ where: { id: SYNC_ID }, data: { liveOrdersAt: startedAt } });
    return fresh.length;
  });
}
/** Order versions of the previous check, so the overlap is not stored twice. */
let seenOrders = new Set<string>();

/* ------------------------------------------------------------------ */
/* Asking Shopify to notify us                                         */
/* ------------------------------------------------------------------ */

function publicUrl(): string | null {
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  const url = [process.env.APP_URL, process.env.NEXT_PUBLIC_APP_URL].find((u) => u?.startsWith("https://"));
  return url ? url.replace(/\/+$/, "") : null;
}

/** Creates the notifications that are missing. Shopify drops them after repeated failures, so this is repeated. */
export async function ensureWebhooks(): Promise<string> {
  let status: string;
  try {
    const base = publicUrl();
    if (!base) throw new Error("The tool does not know its own web address (APP_URL).");
    if (!process.env.SHOPIFY_WEBHOOK_SECRET && !process.env.SHOPIFY_CLIENT_SECRET) {
      throw new Error("SHOPIFY_CLIENT_SECRET is missing, so notifications could not be verified.");
    }
    const uri = `${base}/api/webhooks/shopify`;
    const adapter = await getShopifyAdapter();
    const data = await adapter.graphql(`query Hooks { webhookSubscriptions(first: 100) { nodes { topic uri } } }`);
    const have = new Set((data?.webhookSubscriptions?.nodes ?? []).filter((n: any) => n.uri === uri).map((n: any) => n.topic));
    const refused: string[] = [];
    for (const [topic, includeFields] of Object.entries(WEBHOOK_TOPICS)) {
      if (have.has(topic)) continue;
      try {
        const res = await adapter.graphql(
          `mutation Hook($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
            webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { userErrors { message } }
          }`,
          { topic, sub: { uri, includeFields } }
        );
        const errors = res?.webhookSubscriptionCreate?.userErrors ?? [];
        if (errors.length) refused.push(`${topic}: ${errors[0].message}`);
      } catch (err) {
        refused.push(`${topic}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (refused.length) forgetShopifyAccessToken();
    status = refused.length ? refused.join(" | ").slice(0, 900) : "OK";
  } catch (err) {
    status = (err instanceof Error ? err.message : String(err)).slice(0, 900);
  }
  if (status !== "OK") console.error("[shopify] notifications:", status);
  await prisma.integrationSync.upsert({ where: { id: SYNC_ID }, create: { id: SYNC_ID, webhookStatus: status }, update: { webhookStatus: status } });
  return status;
}

/* ------------------------------------------------------------------ */
/* Scheduler                                                           */
/* ------------------------------------------------------------------ */

let lastFullSync = 0;

/** Called every minute by the server. Never throws. */
export async function shopifyTick(): Promise<void> {
  if (!shopifyEnvConfigured()) return;
  try {
    if (Date.now() - lastFullSync >= FULL_SYNC_MS) {
      lastFullSync = Date.now();
      await fullCheck();
    } else {
      await checkRecentOrders();
    }
  } catch (err) {
    console.error("[shopify] check failed:", err instanceof Error ? err.message : err);
  }
}

async function fullCheck() {
  try {
    await runShopifyStoreSync();
    await ensureWebhooks();
    await prisma.alert.updateMany({
      where: { type: AlertType.SYNC_ERROR, resolved: false, message: { startsWith: DEAD_ALERT } },
      data: { resolved: true, resolvedAt: new Date() },
    });
    await prisma.marketplaceEvent.deleteMany({
      where: { marketplaceId: MarketplaceType.SHOPIFY, receivedAt: { lt: new Date(Date.now() - 14 * 24 * 3600_000) } },
    });
  } catch (err) {
    const reason = await recordShopifySyncFailure(err);
    const state = await prisma.integrationSync.findUnique({ where: { id: SYNC_ID } });
    if (state?.lastSyncAt && Date.now() - state.lastSyncAt.getTime() < DEAD_AFTER_MS) return;
    const open = await prisma.alert.findFirst({ where: { type: AlertType.SYNC_ERROR, resolved: false, message: { startsWith: DEAD_ALERT } } });
    if (open) return;
    await prisma.alert.create({
      data: { type: AlertType.SYNC_ERROR, severity: AlertSeverity.CRITICAL, message: `${DEAD_ALERT}no update for over an hour. ${reason}`.slice(0, 900) },
    });
    await sendPush({ title: "Shopify is not updating", body: "The tool has had no update from Shopify for over an hour.", tag: "shopify-down", url: "/alerts" });
  }
}
