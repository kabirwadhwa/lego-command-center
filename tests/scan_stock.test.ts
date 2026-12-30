/* eslint-disable @typescript-eslint/no-explicit-any */
/** A scan in the house changes stock in the tool, on Shopify and on bol. Both shops are fakes that answer like the real APIs. */
jest.mock("@/services/notifications/pushService", () => ({ sendPush: jest.fn(async () => 1) }));

import { prisma, pool } from "@/lib/prisma";
import { doWork, getHouseState, recogniseBarcode, recogniseCounted, undoMove, countPlace, type SaleChannel, type WorkType } from "@/services/houseService";
import { boxCode, isBoxBarcode, learnFromCache } from "@/services/barcodeService";
import { BolClient } from "@/services/marketplace/bolClient";
import { carryScanned, checkStockDiscrepancies } from "@/services/marketplace/shopifyStock";
import { runShopifyStoreSync } from "@/services/marketplace/shopifyStoreSync";
import { NO_SHOPIFY_ACCESS, pushStock } from "@/services/marketplace/stockPush";
import { runSheetSync } from "@/services/sheetSync/applySync";
import { sendPush } from "@/services/notifications/pushService";

const SET = "77881";
const NEW_SET = "77882";
const SKU = `LGO-${SET}-NEW_SEALED`;
const PLACE = "9-SCAN-T01";
const EAN = "5702099778819";
const NEW_EAN = "5702099778826";
const VAR = "gid://shopify/ProductVariant/881";
const OFFER = "6ff736b5-cdd0-4150-8c67-78269ee986f5";
const actor = { actorId: "SYSTEM", actorName: "Scan test" };

const shop = { qty: 5, denied: false, lose: false, buyFirst: 0, sent: [] as any[], keys: new Set<string>() };
const bol = { amount: 6, open: 1, managed: false, lose: false, patches: [] as any[], method: "FBR" };
const catalogue = { calls: 0, limit: false };

describe("scans change stock everywhere", () => {
  const realFetch = global.fetch;
  const env = { ...process.env };
  const client = new BolClient("cid", "csecret", 0);
  let item: string;
  let n = 0;

  const shopVariant = () => ({
    id: VAR, sku: SET, title: "Default Title", barcode: "12345678", price: "100.00", compareAtPrice: null, inventoryQuantity: shop.qty,
    product: { id: "gid://shopify/Product/88", title: `LEGO ${SET} Scan test`, handle: "scan-test", status: "ACTIVE", onlineStoreUrl: null, featuredMedia: null },
  });
  const sheet = (rows: unknown[][]) =>
    runSheetSync({
      lots: [["LotID", "LineID", "PurchaseDate", "Supplier", "SetNumber", "SetName", "QtyPurchased", "UnitCost", "OwnershipClass", "AvailabilityStatus", "QtySold_LotLine", "QtyRemaining_LotLine"], ...rows] as any,
      source: "test", zeroMissing: false, actorId: "SYSTEM", actorName: "Test",
    });
  const lot = (id: string, bought: number, left: number) => [id, "1", "2026-01-05", "Shop", SET, "Scan test", bought, 100, "COMPANY", "AVAILABLE", bought - left, left];
  const work = (type: WorkType, quantity: number, channel?: SaleChannel, more: object = {}) =>
    doWork({ ...actor, id: `scan-test-${++n}-${Date.now()}`, type, channel, lines: [{ item, from: type === "SALE" ? PLACE : null, to: type === "SALE" ? null : PLACE, quantity }], ...more });
  const ours = async () => (await getHouseState()).onHand[item] ?? 0;
  const send = () => pushStock({ bol: client });
  const undoLast = async () => undoMove({ ...actor, id: (await getHouseState()).moves.find((m) => !m.x && ["ARRIVED", "SALE"].includes(m.tp))!.id });
  const now = () => prisma.stockPush.updateMany({ data: { nextTryAt: new Date() } });

  async function clean() {
    await prisma.stockPush.deleteMany();
    await prisma.bolOffer.deleteMany();
    await prisma.placementMove.deleteMany({ where: { actorId: "SYSTEM" } });
    await prisma.unknownBoxCount.deleteMany();
    await prisma.stockPlacement.deleteMany({ where: { location: { name: PLACE } } });
    await prisma.marketplaceListing.deleteMany({ where: { externalListingId: VAR } });
    await prisma.shopifyStoreVariant.deleteMany();
    await prisma.shopifyStockPending.deleteMany();
    await prisma.integrationSync.deleteMany({ where: { id: { in: ["shopify", "live", "stock-pause"] } } });
    await prisma.catalogCache.deleteMany({ where: { OR: [{ key: { startsWith: "search:ean:" } }, { key: SET }] } });
    await prisma.purchaseItem.deleteMany({ where: { purchase: { source: "SHEET" } } });
    await prisma.purchase.deleteMany({ where: { source: "SHEET" } });
    await prisma.alert.deleteMany({ where: { OR: [{ message: { startsWith: "Shop stock" } }, { productVariant: { product: { setNumber: SET } } }] } });
    const ids = (await prisma.productVariant.findMany({ where: { product: { setNumber: { in: [SET, NEW_SET] } } } })).map((v) => v.id);
    await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.inventoryBalance.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: ids } } });
    await prisma.product.deleteMany({ where: { setNumber: { in: [SET, NEW_SET] } } });
  }

  beforeAll(() => {
    Object.assign(process.env, {
      SHOPIFY_STORE_DOMAIN: "scan-shop.myshopify.com", SHOPIFY_CLIENT_ID: "cid", SHOPIFY_CLIENT_SECRET: "s", BOL_CLIENT_ID: "b", BOL_CLIENT_SECRET: "s", BRICKECONOMY_API_KEY: "k", SHOP_PUSH: "on",
    });
    delete process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
    global.fetch = (async (input: string, init?: any) => {
      const url = String(input);
      const json = (data: any, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("login.bol.com")) return json({ access_token: "t", expires_in: 299 });
      if (url.startsWith("https://api.bol.com/retailer/offers")) {
        expect(init.headers.Accept).toBe("application/vnd.retailer.v11+json");
        const offer = {
          offerId: OFFER, ean: EAN, condition: { category: "NEW" }, fulfilment: { method: bol.method },
          stock: { amount: bol.amount, correctedStock: bol.amount - bol.open, managedByRetailer: bol.managed },
        };
        if (init.method === "PATCH") {
          expect(init.headers["Content-Type"]).toBe("application/vnd.retailer.v11+json");
          const body = JSON.parse(init.body);
          bol.patches.push(body);
          bol.amount = body.stock.amount;
          if (bol.lose) throw new Error("socket closed");
          return new Response(null, { status: 204 });
        }
        return json(url.endsWith(OFFER) ? offer : { offers: [offer], page: { nextCursor: null } });
      }
      if (url.includes("brickeconomy.com")) {
        catalogue.calls++;
        if (catalogue.limit) return json({ error: "QuotaExceededError" }, 429);
        const code = new URL(url).searchParams.get("barcode");
        const sets = code === EAN ? [{ set_number: `${SET}-1`, name: "Scan test" }] : code === NEW_EAN ? [{ set_number: `${NEW_SET}-1`, name: "Brand new set" }] : [];
        return json({ data: { sets } });
      }
      if (url.endsWith("/access_token")) return json({ access_token: "tok", expires_in: 86399 });
      const { query, variables } = JSON.parse(init.body);
      const page = { hasNextPage: false, endCursor: null };
      if (query.includes("productVariants(")) return json({ data: { productVariants: { pageInfo: page, nodes: [shopVariant()] } } });
      if (query.includes("orders(")) return json({ data: { orders: { pageInfo: page, nodes: [] } } });
      if (query.includes("StockOfVariant")) {
        return json({ data: { productVariant: { inventoryItem: { id: "gid://item", tracked: true, inventoryLevels: { nodes: [{ location: { id: "gid://loc" }, quantities: [{ quantity: shop.qty }] }] } } } } });
      }
      if (query.includes("inventoryAdjustQuantities")) {
        if (shop.denied) return json({ errors: [{ message: "Access denied for inventoryAdjustQuantities field. Required access: `write_inventory` access scope." }] });
        expect(query).toContain("@idempotent(key: $key)");
        const [c] = variables.input.changes;
        shop.sent.push(c);
        if (shop.buyFirst) {
          shop.qty -= shop.buyFirst;
          shop.buyFirst = 0;
        }
        if (!shop.keys.has(variables.key)) {
          if (c.changeFromQuantity !== shop.qty) return json({ data: { inventoryAdjustQuantities: { userErrors: [{ code: "CHANGE_FROM_QUANTITY_STALE", message: "stale" }] } } });
          shop.qty += c.delta;
          shop.keys.add(variables.key);
        }
        if (shop.lose) throw new Error("socket closed");
        return json({ data: { inventoryAdjustQuantities: { userErrors: [] } } });
      }
      throw new Error(`unexpected request ${url} ${query}`);
    }) as any;
  });

  beforeEach(async () => {
    await clean();
    Object.assign(shop, { qty: 5, denied: false, lose: false, buyFirst: 0, sent: [], keys: new Set() });
    Object.assign(bol, { amount: 6, open: 1, managed: false, lose: false, patches: [], method: "FBR" });
    Object.assign(catalogue, { calls: 0, limit: false });
    await prisma.stockLocation.upsert({ where: { name: PLACE }, create: { name: PLACE }, update: {} });
    await sheet([lot("SCAN-1", 11, 11)]);
    item = (await prisma.productVariant.findUniqueOrThrow({ where: { sku: SKU } })).id;
    await runShopifyStoreSync();
    (sendPush as jest.Mock).mockClear();
  });

  afterAll(async () => {
    await clean();
    await prisma.stockLocation.deleteMany({ where: { name: PLACE } });
    global.fetch = realFetch;
    process.env = env;
    await prisma.$disconnect();
    await pool.end();
  });

  test("arrived boxes go to the tool, Shopify and bol, and our own change does not come back", async () => {
    await work("ARRIVED", 3);
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([14, 8, 9]);
    expect(bol.patches).toEqual([{ stock: { amount: 9 } }]); // price and delivery are not touched
    await runShopifyStoreSync();
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([14, 8, 9]);
    await undoLast();
    await send();
    await runShopifyStoreSync();
    expect([await ours(), shop.qty, bol.amount]).toEqual([11, 5, 6]);
  });

  test("a sale goes to the shops that do not know about it yet", async () => {
    await work("ARRIVED", 4, undefined, { inSheet: true });
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([11, 5, 6]);
    await work("SALE", 1, "DIRECT");
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([10, 4, 5]);
    await work("SALE", 1, "SHOPIFY"); // the order itself lowers Shopify, and then the tool
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([10, 4, 4]);
    shop.qty = 3;
    await runShopifyStoreSync();
    expect(await ours()).toBe(9);
    await work("SALE", 1, "BOL");
    await send();
    expect([shop.qty, bol.amount]).toEqual([2, 4]);
    await runShopifyStoreSync();
    expect(await ours()).toBe(9); // comes off when the bol order is read
    await work("SALE", 1, "ONLINE");
    await send();
    expect([shop.qty, bol.amount]).toEqual([2, 4]);
  });

  test("while stock is changed by hand, a scanned shop sale takes it off, unless the order did before", async () => {
    await work("ARRIVED", 5, undefined, { inSheet: true });
    shop.qty = 4; // an order that is read before the pause, and fetched after it
    await runShopifyStoreSync();
    expect(await ours()).toBe(10);
    await prisma.integrationSync.create({ data: { id: "stock-pause", lastSyncAt: new Date() } });
    expect((await getHouseState()).byHand).toBe(true);
    await work("SALE", 1, "SHOPIFY");
    expect(await ours()).toBe(10);
    await work("SALE", 1, "SHOPIFY");
    expect(await ours()).toBe(9);
    await work("SALE", 1, "BOL");
    expect(await ours()).toBe(8);
    await undoLast();
    expect(await ours()).toBe(9);
    await work("SALE", 1, "ONLINE");
    await work("SALE", 1, "DIRECT");
    expect(await ours()).toBe(8);
  });

  test("a shop never goes below zero, and undo gives back only what it took", async () => {
    shop.qty = 1;
    await runShopifyStoreSync();
    const before = await ours();
    Object.assign(bol, { amount: 2, open: 2 });
    await work("ARRIVED", 3, undefined, { inSheet: true });
    await work("SALE", 3, "DIRECT");
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([before - 3, 0, 2]);
    await undoLast();
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([before, 1, 2]);
  });

  test("an answer that got lost is not counted twice", async () => {
    Object.assign(shop, { lose: true });
    Object.assign(bol, { lose: true });
    await work("ARRIVED", 2);
    await send();
    expect([shop.qty, bol.amount]).toEqual([7, 8]);
    expect((await getHouseState()).shops.open).toHaveLength(2);
    shop.lose = bol.lose = false;
    await now();
    await send();
    expect([shop.qty, bol.amount]).toEqual([7, 8]);
    expect((await getHouseState()).shops.open).toEqual([]);
    await runShopifyStoreSync();
    expect(await ours()).toBe(13);
  });

  test("a customer buying at the same moment: looks again and applies the same units", async () => {
    shop.buyFirst = 1;
    await work("ARRIVED", 2);
    await send();
    expect(shop.qty).toBe(6);
    expect(shop.sent.map((c) => c.changeFromQuantity)).toEqual([5, 4]);
    await runShopifyStoreSync();
    expect(await ours()).toBe(12); // 11 + 2 arrived - 1 bought
  });

  test("without permission it says so once, keeps the change, and sends it later", async () => {
    shop.denied = true;
    await work("ARRIVED", 2);
    await send();
    expect([await ours(), shop.qty, bol.amount]).toEqual([13, 5, 8]);
    expect((await getHouseState()).shops.open).toEqual([{ s: "Shopify", p: item, n: 2, note: NO_SHOPIFY_ACCESS }]);
    await now();
    await send();
    const alerts = { where: { message: { startsWith: "Shop stock: Shopify" }, resolved: false } };
    expect(await prisma.alert.count(alerts)).toBe(1);
    shop.denied = false;
    await now();
    await send();
    expect(shop.qty).toBe(7);
    expect(await prisma.alert.count(alerts)).toBe(0);
  });

  test("undone before it was sent: the shops never hear of it", async () => {
    await work("ARRIVED", 2);
    await undoLast();
    await send();
    expect([await ours(), shop.sent.length, bol.patches.length]).toEqual([11, 0, 0]);
  });

  test("without SHOP_PUSH=on scans stay in the tool; stock that bol holds itself is left alone", async () => {
    bol.method = "FBB";
    await work("ARRIVED", 1);
    await send();
    expect([shop.qty, bol.amount]).toEqual([6, 6]);
    delete process.env.SHOP_PUSH;
    await work("ARRIVED", 1);
    await send();
    process.env.SHOP_PUSH = "on";
    expect([await ours(), shop.qty]).toEqual([13, 6]);
  });

  test("the Google Sheet catches up with scans without counting them twice", async () => {
    await work("ARRIVED", 3);
    await work("SALE", 1, "DIRECT");
    expect(await ours()).toBe(13);
    await sheet([lot("SCAN-1", 11, 11)]);
    expect(await ours()).toBe(13);
    // The sale is written down first: the arrival stays on top
    await sheet([lot("SCAN-1", 11, 10)]);
    expect(await ours()).toBe(13);
    // Then the purchase
    await sheet([lot("SCAN-1", 11, 10), lot("SCAN-2", 3, 3)]);
    expect(await ours()).toBe(13);
    expect(await prisma.shopifyStockPending.findMany({ where: { productVariantId: item } })).toEqual([]);
  });

  test("scanned arrivals and sales wait for the sheet separately", () => {
    const p = (units: number, arrived: number) => ({ units, arrived });
    expect(carryScanned(10, 13, 3, p(2, 3))).toEqual({ carry: -1, arrived: 0, conflict: false }); // purchase noted, sale not yet
    expect(carryScanned(10, 9, 0, p(3, 3))).toEqual({ carry: 3, arrived: 3, conflict: false }); // another sale noted
    expect(carryScanned(10, 9, 0, p(0, 1))).toEqual({ carry: 1, arrived: 1, conflict: false });
    expect(carryScanned(10, 15, 5, p(-2, 0))).toEqual({ carry: -2, arrived: 0, conflict: false }); // as before scans existed
    expect(carryScanned(20, 21, 0, p(-1, 0))).toEqual({ carry: 0, arrived: 0, conflict: true });
  });

  test("selling more than the tool has is reported", async () => {
    await work("ARRIVED", 12, undefined, { inSheet: true });
    await work("SALE", 12, "DIRECT");
    expect(await ours()).toBe(0);
    await new Promise((r) => setTimeout(r, 300));
    await checkStockDiscrepancies();
    expect(await prisma.alert.count({ where: { productVariantId: item, message: { contains: "12 sold in the house, but the tool only had 11" } } })).toBe(1);
  });

  test("box barcodes are found in the catalogue once and remembered", async () => {
    expect(["]C1025702099778819", "05702099778819", `]C102${`0${EAN}`}3710`].map(boxCode)).toEqual(["025702099778819", EAN, EAN]);
    expect([EAN, "5702099778810", "12345678"].map(isBoxBarcode)).toEqual([true, false, false]);
    expect(await recogniseBarcode({ ...actor, barcode: EAN })).toEqual({ status: "FOUND", item, name: "Scan test" });
    expect((await getHouseState()).codes[EAN]).toBe(item);
    await recogniseBarcode({ ...actor, barcode: EAN });
    expect(catalogue.calls).toBe(1);
    // Never seen before: the set is added, without stock
    const found = await recogniseBarcode({ ...actor, barcode: NEW_EAN });
    expect(found).toMatchObject({ status: "FOUND", name: "Brand new set" });
    expect(await recogniseBarcode({ ...actor, barcode: "4006381333931" })).toEqual({ status: "UNKNOWN" });
  });

  test("boxes counted while the catalogue was at its limit are recognised later", async () => {
    catalogue.limit = true;
    await countPlace({ ...actor, location: PLACE, items: [[`e${EAN}`, 2]], whole: true });
    expect(await recogniseBarcode({ ...actor, barcode: EAN })).toEqual({ status: "LATER", today: true });
    catalogue.limit = false;
    await recogniseCounted();
    expect((await getHouseState()).stock.filter(([l]) => l === PLACE)).toEqual([[PLACE, `e${EAN}`, 2]]); // the job rests for a while
    const clock = jest.spyOn(Date, "now").mockReturnValue(new Date().setUTCHours(24, 0, 11, 0)); // the lookups of the next day
    await recogniseCounted();
    clock.mockRestore();
    expect((await getHouseState()).stock.filter(([l]) => l === PLACE)).toEqual([[PLACE, item, 2]]);
  });

  test("barcodes the catalogue already told us are used without asking again", async () => {
    await prisma.catalogCache.create({ data: { key: SET, type: "SET", payload: { ean: EAN } } });
    await learnFromCache();
    expect((await prisma.product.findUniqueOrThrow({ where: { setNumber: SET } })).ean).toBe(EAN);
    expect(catalogue.calls).toBe(0);
  });
});
