import crypto from "crypto";
import { AlertType, EventStatus, MarketplaceType } from "@prisma/client";
import { prisma, pool } from "@/lib/prisma";
import { POST } from "@/app/api/webhooks/shopify/route";
import { carryPending, scaleCost, stockEffect } from "@/services/marketplace/shopifyStock";
import { checkRecentOrders, ensureWebhooks, processShopifyEvent } from "@/services/marketplace/shopifyLive";
import { getShopifyAdapter, runShopifyStoreSync } from "@/services/marketplace/shopifyStoreSync";
import { runSheetSync } from "@/services/sheetSync/applySync";
import { sendPush } from "@/services/notifications/pushService";
import type { Grid } from "@/services/sheetSync/parse";

jest.mock("@/services/notifications/pushService", () => ({ sendPush: jest.fn(async () => 1) }));

/* eslint-disable @typescript-eslint/no-explicit-any */

describe("rules: Shopify change -> our stock", () => {
  it("a sale takes the same units out, never below zero", () => {
    expect(stockEffect(11, -1, 0, 4)).toEqual({ change: -1, short: 0 });
    expect(stockEffect(1, -3, 0, 0)).toEqual({ change: -1, short: 2 });
  });
  it("a cancelled order puts its units back", () => {
    expect(stockEffect(10, 1, -1, 5)).toEqual({ change: 1, short: 0 });
  });
  it("putting stock we already own online does not add stock", () => {
    expect(stockEffect(11, 5, 0, 6)).toEqual({ change: 0, short: 0 });
  });
  it("more online than we have fills up", () => {
    expect(stockEffect(0, 11, 0, 11)).toEqual({ change: 11, short: 0 });
    expect(stockEffect(2, 1, 0, 6)).toEqual({ change: 1, short: 0 });
  });
});

describe("rules: what a new sheet number does to a pending Shopify change", () => {
  it.each([
    ["sheet not updated", 5, 5, -2, -2, false],
    ["sheet recorded it", 5, 3, -2, 0, false],
    ["sheet recorded it and more", 5, 1, -2, 0, false],
    ["sheet recorded half", 5, 4, -2, -1, false],
    ["sheet went the other way", 5, 15, -2, 0, true],
  ])("%s", (_n, prev, next, pending, carry, conflict) => {
    expect(carryPending(prev, next, pending)).toEqual({ carry, conflict });
  });
  it("keeps the average cost when units leave", () => {
    expect(scaleCost(10, 10, 1000, 9)).toEqual({ kq: 9, kt: 900 });
    expect(scaleCost(10, 4, 400, 5)).toEqual({ kq: 2, kt: 200 });
    expect(scaleCost(0, 0, 0, 3)).toEqual({ kq: 0, kt: 0 });
  });
});

describe("Shopify live, end to end with a fake store", () => {
  const SET = "77888";
  const SKU = `LGO-${SET}-NEW_SEALED`;
  const VAR = "gid://shopify/ProductVariant/501";
  const ORDER = "gid://shopify/Order/9100";
  const secret = "test-client-secret";
  const realFetch = global.fetch;
  const env = { ...process.env };
  const push = sendPush as jest.Mock;
  const actor = { actorId: "t", actorName: "T" };
  const store = { qty: 5, orders: [] as any[], hooks: [] as any[], refuseOrders: false, tokens: 0 };
  let variantId: string;

  const HEAD = ["LotID", "SetNumber", "SetName", "QtyPurchased", "QtySold_LotLine", "QtyRemaining_LotLine", "Ownership", "AvailabilityStatus", "UnitCost"];
  const lots = (remaining: number, bought = 11): Grid => [HEAD, ["LIVE-1", SET, "Live test", bought, bought - remaining, remaining, "COMPANY", "AVAILABLE", 100]];
  const sheet = (remaining: number, bought?: number) => runSheetSync({ lots: lots(remaining, bought), source: "test", zeroMissing: false, ...actor });
  const ours = async () =>
    (await prisma.inventoryBalance.aggregate({ where: { productVariantId: variantId, inventoryAccount: { type: "COMPANY" } }, _sum: { quantity: true } }))._sum.quantity;
  const pending = async () => (await prisma.shopifyStockPending.findUnique({ where: { productVariantId: variantId } }))?.units ?? 0;
  const openAlerts = () => prisma.alert.findMany({ where: { productVariantId: variantId, resolved: false, type: AlertType.RECONCILIATION_DISCREPANCY } });

  const storeVariant = () => ({
    id: VAR, sku: SET, title: "Default Title", barcode: null, price: "149.95", compareAtPrice: null, inventoryQuantity: store.qty,
    product: { id: "gid://shopify/Product/50", title: `Live test ${SET}`, handle: "x", status: "ACTIVE", onlineStoreUrl: null, featuredMedia: null },
  });
  const levels = () => ({ edges: [{ node: { location: { id: "loc" }, quantities: [{ name: "available", quantity: store.qty }] } }] });
  const order = () => ({
    id: ORDER, name: "#BW9100", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cancelledAt: null,
    displayFinancialStatus: "PAID", displayFulfillmentStatus: "UNFULFILLED", currencyCode: "EUR",
    totalPriceSet: { shopMoney: { amount: "154.90" } }, totalShippingPriceSet: { shopMoney: { amount: "4.95" } },
    totalDiscountsSet: { shopMoney: { amount: "0" } }, totalRefundedSet: { shopMoney: { amount: "0" } },
    lineItems: { nodes: [{ sku: SET, name: `Live test ${SET}`, quantity: 1, variant: { id: VAR, barcode: null }, discountedUnitPriceSet: { shopMoney: { amount: "149.95" } } }] },
  });

  async function deliver(topic: string, body: any, opts: { id?: string; sign?: string } = {}) {
    const raw = JSON.stringify(body);
    return POST(
      new Request("http://localhost/api/webhooks/shopify", {
        method: "POST",
        headers: {
          "x-shopify-topic": topic,
          "x-shopify-webhook-id": opts.id ?? crypto.randomUUID(),
          "x-shopify-hmac-sha256": opts.sign ?? crypto.createHmac("sha256", secret).update(raw, "utf8").digest("base64"),
        },
        body: raw,
      })
    );
  }
  /** Delivers and waits until the tool has dealt with it. */
  async function notify(topic: string, body: any) {
    const { eventId } = await (await deliver(topic, body)).json();
    for (let i = 0; i < 200; i++) {
      const e = await prisma.marketplaceEvent.findUniqueOrThrow({ where: { id: eventId } });
      if (e.processingStatus !== EventStatus.PENDING) return e;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("notification was not processed");
  }
  const stockChanged = () => notify("inventory_levels/update", { inventory_item_id: 700, location_id: 1, available: 999 });

  async function clean() {
    const v = await prisma.productVariant.findUnique({ where: { sku: SKU } });
    const sales = await prisma.sale.findMany({ where: { OR: [{ externalOrderId: { startsWith: "gid://" } }, { externalOrderId: { startsWith: "SHEET:LS" } }] }, select: { id: true } });
    await prisma.saleItem.deleteMany({ where: { saleId: { in: sales.map((s) => s.id) } } });
    await prisma.sale.deleteMany({ where: { id: { in: sales.map((s) => s.id) } } });
    await prisma.marketplaceEvent.deleteMany({ where: { marketplaceId: MarketplaceType.SHOPIFY } });
    await prisma.marketplaceListing.deleteMany({ where: { externalListingId: { startsWith: "gid://" } } });
    await prisma.shopifyStoreVariant.deleteMany({});
    await prisma.shopifyStockPending.deleteMany({});
    await prisma.integrationSync.deleteMany({ where: { id: { in: ["shopify", "live", "shopify-catch-up", "stock-pause"] } } });
    await prisma.purchaseItem.deleteMany({ where: { purchase: { source: "SHEET" } } });
    await prisma.purchase.deleteMany({ where: { source: "SHEET" } });
    if (v) {
      await prisma.alert.deleteMany({ where: { productVariantId: v.id } });
      await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: v.id } });
      await prisma.inventoryBalance.deleteMany({ where: { productVariantId: v.id } });
    }
  }

  beforeAll(async () => {
    process.env.SHOPIFY_STORE_DOMAIN = "live-shop.myshopify.com";
    process.env.SHOPIFY_CLIENT_ID = "cid";
    process.env.SHOPIFY_CLIENT_SECRET = secret;
    process.env.RAILWAY_PUBLIC_DOMAIN = "tool.example";
    delete process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
    const v = await prisma.product.upsert({
      where: { setNumber: SET },
      create: { setNumber: SET, name: "Live test", theme: "Test", variants: { create: { sku: SKU } } },
      update: {},
      include: { variants: true },
    });
    variantId = v.variants[0].id;
    global.fetch = (async (url: string, init?: any) => {
      const json = (data: any) => new Response(JSON.stringify(data), { status: 200 });
      if (String(url).endsWith("/access_token") && ++store.tokens) return json({ access_token: "tok", expires_in: 86399 });
      const { query, variables } = JSON.parse(init.body);
      const page = { hasNextPage: false, endCursor: null };
      if (query.includes("inventorySetQuantities")) {
        store.qty = variables.input.quantities[0].quantity;
        return json({ data: { inventorySetQuantities: { userErrors: [] } } });
      }
      if (query.includes("query getVariant")) {
        return json({ data: { productVariant: { id: VAR, sku: SET, price: "149.95", inventoryItem: { id: "item", inventoryLevels: levels() } } } });
      }
      if (query.includes("query getInventory")) return json({ data: { inventoryItem: { inventoryLevels: levels() } } });
      if (query.includes("webhookSubscriptionCreate")) {
        if (store.refuseOrders && variables.topic.startsWith("ORDERS")) return json({ errors: [{ message: "protected customer data" }] });
        store.hooks.push({ topic: variables.topic, uri: variables.sub.uri, fields: variables.sub.includeFields });
        return json({ data: { webhookSubscriptionCreate: { userErrors: [] } } });
      }
      if (query.includes("webhookSubscriptions(")) return json({ data: { webhookSubscriptions: { nodes: store.hooks } } });
      if (query.includes("productVariants(")) return json({ data: { productVariants: { pageInfo: page, nodes: [storeVariant()] } } });
      if (query.includes("orders(")) return json({ data: { orders: { pageInfo: page, nodes: store.orders } } });
      if (query.includes("inventoryItem(")) return json({ data: { inventoryItem: { variant: storeVariant() } } });
      if (query.includes("product(id")) return json({ data: { product: { variants: { nodes: [storeVariant()] } } } });
      if (query.includes("... on Order ")) return json({ data: { nodes: store.orders.filter((o) => variables.ids.includes(o.id)) } });
      if (query.includes("... on ProductVariant ")) return json({ data: { nodes: [storeVariant()] } });
      throw new Error(`unexpected query ${query}`);
    }) as any;
  });

  beforeEach(async () => {
    await clean();
    Object.assign(store, { qty: 5, orders: [], hooks: [], refuseOrders: false, tokens: 0 });
    // 11 in the sheet, 5 of them online.
    await sheet(11);
    await runShopifyStoreSync();
    push.mockClear();
  });

  afterAll(async () => {
    await clean();
    await prisma.productVariant.deleteMany({ where: { sku: SKU } });
    await prisma.product.deleteMany({ where: { setNumber: SET } });
    global.fetch = realFetch;
    process.env = env;
    await prisma.$disconnect();
    await pool.end();
  });

  it("the first read is a starting point and moves nothing", async () => {
    expect(await ours()).toBe(11);
    expect(await pending()).toBe(0);
  });

  it("refuses unsigned and wrongly signed notifications", async () => {
    expect((await deliver("orders/create", { id: 1 }, { sign: "nope" })).status).toBe(401);
    expect(await prisma.marketplaceEvent.count({ where: { marketplaceId: "SHOPIFY" } })).toBe(0);
  });

  it("a stock change on Shopify moves our stock by the same units, and stores no other data", async () => {
    store.qty = 4;
    const e = await stockChanged();
    expect(e.processingStatus).toBe(EventStatus.SUCCESS);
    expect(JSON.parse(e.payload!)).toEqual({ inventory_item_id: 700 });
    expect(await ours()).toBe(10);
    const b = await prisma.inventoryBalance.findFirstOrThrow({ where: { productVariantId: variantId, inventoryAccount: { type: "COMPANY" } } });
    expect([b.knownCostQuantity, Number(b.knownCostTotal)]).toEqual([10, 1000]);
    // Reported again by other routes: counted once.
    await stockChanged();
    await notify("products/update", { id: 50 });
    await runShopifyStoreSync();
    expect(await ours()).toBe(10);
  });

  it("the same notification twice is handled once", async () => {
    await deliver("products/update", { id: 50 }, { id: "same" });
    expect((await (await deliver("products/update", { id: 50 }, { id: "same" })).json()).duplicated).toBe(true);
    const e = await prisma.marketplaceEvent.findFirstOrThrow({ where: { externalEventId: "same" } });
    await processShopifyEvent(e.id);
  });

  it("a new order becomes a sale, lowers stock once and goes to the phone once", async () => {
    store.qty = 4;
    store.orders = [order()];
    await notify("orders/create", { id: 9100, email: "buyer@example.com" });
    await stockChanged();
    await checkRecentOrders();
    await runShopifyStoreSync();
    expect(await ours()).toBe(10);
    expect(await prisma.sale.count({ where: { externalOrderId: ORDER } })).toBe(1);
    expect(push.mock.calls.filter(([m]) => m.title.startsWith("New Shopify order"))).toHaveLength(1);
    expect(await prisma.marketplaceEvent.count({ where: { payload: { contains: "buyer" } } })).toBe(0);
  });

  it("works without any notification: the check every minute finds the order and its stock", async () => {
    store.qty = 4;
    store.orders = [order()];
    expect(await checkRecentOrders()).toBe(1);
    expect(await ours()).toBe(10);
    expect(await checkRecentOrders()).toBe(0);
  });

  it("while stock is changed by hand, neither Shopify nor the sheet moves it, also afterwards", async () => {
    await prisma.integrationSync.create({ data: { id: "stock-pause", lastSyncAt: new Date() } });
    store.qty = 4;
    store.orders = [order()];
    await notify("orders/create", { id: 9100 });
    await stockChanged();
    await runShopifyStoreSync();
    expect(await ours()).toBe(11);
    expect(await prisma.sale.count({ where: { externalOrderId: ORDER } })).toBe(1);
    expect(push.mock.calls.filter(([m]) => m.title.startsWith("New Shopify order"))).toHaveLength(1);
    await expect(sheet(9)).rejects.toThrow("paused");
    expect(await ours()).toBe(11);

    await prisma.integrationSync.delete({ where: { id: "stock-pause" } });
    await runShopifyStoreSync();
    expect(await ours()).toBe(11);
    store.qty = 3;
    await stockChanged();
    expect(await ours()).toBe(10);
  });

  it("a cancelled order puts the unit back", async () => {
    store.qty = 4;
    await stockChanged();
    store.qty = 5;
    await stockChanged();
    expect(await ours()).toBe(11);
    expect(await pending()).toBe(0);
  });

  it("sheet not updated: Shopify's change stays; sheet updated: counted once", async () => {
    store.qty = 3;
    await stockChanged();
    await sheet(11);
    expect(await ours()).toBe(9);
    await sheet(10); // one of the two sales written down
    expect(await ours()).toBe(9);
    await sheet(9);
    expect(await ours()).toBe(9);
    expect(await pending()).toBe(0);
    expect(await openAlerts()).toHaveLength(0);
  });

  it("sheet is newer and disagrees: the sheet wins and an alert is sent", async () => {
    store.qty = 4;
    await stockChanged();
    await sheet(21, 21); // ten more were bought: the sold one stays off
    expect(await ours()).toBe(20);
    expect(await pending()).toBe(-1);
    push.mockClear();
    await sheet(20, 21);
    expect(await ours()).toBe(20);
    store.qty = 3;
    await stockChanged();
    await sheet(21, 21); // the sheet takes a sale back
    expect(await ours()).toBe(21);
    const [a] = await openAlerts();
    expect(a.message).toContain("went from 20 to 21 after sales or changes of -1");
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ title: "Stock does not match", url: "/alerts" }));
  });

  it("alerts when a day later the sheet still misses the sale, once, and closes it when solved", async () => {
    store.qty = 4;
    await stockChanged();
    await prisma.shopifyStockPending.update({ where: { productVariantId: variantId }, data: { since: new Date(Date.now() - 25 * 3600_000) } });
    await sheet(11);
    await sheet(11);
    const open = await openAlerts();
    expect(open).toHaveLength(1);
    expect(open[0].message).toContain("Google Sheet still has the old number");
    expect(push).toHaveBeenCalledTimes(1);
    await sheet(10);
    expect(await openAlerts()).toHaveLength(0);
  });

  it("alerts when Shopify offers more than we have; an alert a person closed stays closed", async () => {
    await sheet(2);
    const [a] = await openAlerts();
    expect(a.message).toContain("Shopify offers 5, the tool has 2.");
    await prisma.alert.update({ where: { id: a.id }, data: { resolved: true, resolvedAt: new Date() } });
    await sheet(2);
    expect(await openAlerts()).toHaveLength(0);
  });

  it("an order written in the sheet later counts once in the sales", async () => {
    store.orders = [order()];
    await checkRecentOrders();
    const count = () => prisma.sale.count({ where: { externalOrderId: ORDER, duplicateOf: null } });
    expect(await count()).toBe(1);
    const sales: Grid = [
      ["SaleID", "SaleDate", "Channel", "SetNumber", "QtySold", "UnitSalePrice", "OrderRef"],
      ["LS-1", 46000, "Shopify", SET, 1, 149.95, "BW9100"],
    ];
    await runSheetSync({ lots: lots(11), sales, source: "test", zeroMissing: false, ...actor });
    expect(await prisma.sale.count({ where: { externalOrderId: { startsWith: "SHEET:LS-1" } } })).toBe(1);
    expect(await count()).toBe(0);
  });

  it("asks Shopify for each notification once, ids only, and reports a refusal", async () => {
    store.refuseOrders = true;
    expect(await ensureWebhooks()).toContain("ORDERS_CREATE: ");
    expect(store.hooks.map((h) => h.topic)).toEqual(["PRODUCTS_CREATE", "PRODUCTS_UPDATE", "PRODUCTS_DELETE", "INVENTORY_LEVELS_UPDATE"]);
    store.refuseOrders = false;
    const tokens = store.tokens;
    expect(await ensureWebhooks()).toBe("OK");
    expect(store.tokens).toBe(tokens + 1); // a permission added in between needs a new token
    expect(await ensureWebhooks()).toBe("OK");
    expect(store.hooks).toHaveLength(6);
    expect(store.hooks.every((h) => h.uri === "https://tool.example/api/webhooks/shopify" && !h.fields.includes("email"))).toBe(true);
  });

  it("a number the tool itself pushes to Shopify does not come back as a sale", async () => {
    await prisma.inventoryBalance.updateMany({ where: { productVariantId: variantId }, data: { quantity: 3 } });
    expect(await (await getShopifyAdapter()).syncInventory(SKU, 3)).toEqual({ success: true, status: "SUCCESS" });
    expect(store.qty).toBe(3);
    await stockChanged();
    expect(await ours()).toBe(3);
  });

  it("at the release, sales the sheet never had come off once; refunded and newer ones do not", async () => {
    const at = (iso: string, id: number, over: any = {}) => ({ ...order(), id: `gid://shopify/Order/${id}`, name: `#BW${id}`, createdAt: iso, ...over });
    store.orders = [
      at("2026-12-05T10:00:00Z", 9201),
      at("2026-12-06T10:00:00Z", 9202),
      at("2026-12-07T10:00:00Z", 9203, { displayFinancialStatus: "REFUNDED" }),
      at("2026-12-08T10:00:00Z", 9204, { cancelledAt: "2026-12-08T11:00:00Z" }),
      at("2026-11-20T10:00:00Z", 9205),
      at(new Date(Date.now() + 60_000).toISOString(), 9206),
    ];
    await prisma.shopifyStoreVariant.updateMany({ data: { quantity: null } });
    await prisma.integrationSync.create({ data: { id: "shopify-catch-up", lastSyncAt: new Date("2026-11-30T04:07:10Z") } });
    await runShopifyStoreSync();
    await runShopifyStoreSync();
    expect(await ours()).toBe(9);
    expect(await pending()).toBe(-2);
    await sheet(11);
    expect(await ours()).toBe(9);
    await sheet(9);
    expect(await ours()).toBe(9);
  });

  it("a catch-up with an end date takes off only the sales before it", async () => {
    const at = (iso: string, id: number) => ({ ...order(), id: `gid://shopify/Order/${id}`, name: `#BW${id}`, createdAt: iso });
    store.orders = [
      at("2026-10-04T08:00:00Z", 9211),
      at("2026-11-30T04:07:09Z", 9212),
      at("2026-11-30T04:07:10Z", 9213),
      at("2026-12-05T10:00:00Z", 9214),
    ];
    await prisma.integrationSync.create({
      data: { id: "shopify-catch-up", lastSyncAt: new Date("2026-10-01T00:00:00Z"), lastOrderSyncAt: new Date("2026-11-30T04:07:10Z") },
    });
    await runShopifyStoreSync();
    await runShopifyStoreSync();
    expect(await ours()).toBe(9);
    expect(await pending()).toBe(-2);
  });

  it("deleting a product on Shopify leaves our stock alone", async () => {
    await notify("products/delete", { id: 50 });
    expect(await prisma.shopifyStoreVariant.count()).toBe(0);
    expect(await ours()).toBe(11);
  });
});
