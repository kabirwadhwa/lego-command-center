import { extractSetNumber } from "@/services/marketplace/shopifyStoreSync";
import { normaliseShopDomain } from "@/services/marketplace/shopify";
import { parseFreeText, parseSheetRows, parseCondition } from "@/services/pricing/bulkInputParser";

describe("Shopify matching helpers", () => {
  it("pulls a set number out of SKUs and titles, ignoring years", () => {
    expect(extractSetNumber("LGO-10294-NEW_SEALED")).toBe("10294");
    expect(extractSetNumber(null, "LEGO Icons 10294 Titanic")).toBe("10294");
    expect(extractSetNumber(null, "LEGO 2024 Advent Calendar 75395")).toBe("75395");
    expect(extractSetNumber("BW-75192-1")).toBe("75192");
    expect(extractSetNumber(null, "Gift card")).toBeNull();
  });
  it("normalises store domains", () => {
    expect(normaliseShopDomain("https://Brickworld.myshopify.com/")).toBe("brickworld.myshopify.com");
    expect(normaliseShopDomain("brickworld")).toBe("brickworld.myshopify.com");
  });
});

describe("pricing input: condition + minifigs", () => {
  it("reads condition words and headings", () => {
    expect(parseCondition("100% complete used")).toBe("USED");
    expect(parseCondition("MISB")).toBe("NEW");
    expect(parseCondition("")).toBeNull();
    const { rows } = parseFreeText("New:\n10255\nUsed:\n10294 x2\nsw0509");
    expect(rows.map((r) => [r.input, r.owned, r.condition])).toEqual([
      ["10255", 1, "NEW"],
      ["10294", 2, "USED"],
      ["sw0509", 1, "USED"],
    ]);
  });
  it("picks up a condition column in a spreadsheet", () => {
    const { rows, columnsUsed } = parseSheetRows([
      { "Set number": "10255", Qty: 1, Condition: "Sealed" },
      { "Set number": "10294-1", Qty: 2, Condition: "used, no box" },
    ]);
    expect(columnsUsed?.condition).toBe("Condition");
    expect(rows.map((r) => r.condition)).toEqual(["NEW", "USED"]);
  });
});

describe("runShopifyStoreSync (mocked Shopify API)", () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const { prisma, pool } = jest.requireActual("@/lib/prisma");
  const realFetch = global.fetch;
  const env = { ...process.env };
  let tokenCalls = 0;

  beforeAll(async () => {
    await prisma.integrationSync.deleteMany({ where: { id: "stock-pause" } });
    process.env.SHOPIFY_STORE_DOMAIN = "test-shop.myshopify.com";
    process.env.SHOPIFY_CLIENT_ID = "cid";
    process.env.SHOPIFY_CLIENT_SECRET = "csecret";
    delete process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
    await prisma.product.upsert({
      where: { setNumber: "77999" },
      create: { setNumber: "77999", name: "Sync test set", theme: "Test", variants: { create: { sku: "LGO-77999-NEW_SEALED" } } },
      update: {},
    });
    global.fetch = (async (url: string, init?: any) => {
      if (url.endsWith("/admin/oauth/access_token")) {
        tokenCalls++;
        const body = JSON.parse(init.body);
        expect(body.grant_type).toBe("client_credentials");
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 86399 }), { status: 200 });
      }
      expect(init.headers["X-Shopify-Access-Token"]).toBe("tok");
      const { query } = JSON.parse(init.body);
      if (query.includes("productVariants")) {
        return new Response(
          JSON.stringify({
            data: {
              productVariants: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  { id: "gid://shopify/ProductVariant/1", sku: "BW-77999", title: "Default Title", barcode: null, price: "149.95", compareAtPrice: "179.99", inventoryQuantity: 3, product: { id: "gid://shopify/Product/1", title: "LEGO 77999 Sync test set", handle: "x", status: "ACTIVE", onlineStoreUrl: "https://shop/x", featuredMedia: null } },
                  { id: "gid://shopify/ProductVariant/2", sku: "", title: "Default Title", barcode: null, price: "25.00", compareAtPrice: null, inventoryQuantity: 9, product: { id: "gid://shopify/Product/2", title: "Gift card", handle: "g", status: "ACTIVE", onlineStoreUrl: null, featuredMedia: null } },
                ],
              },
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            orders: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                { id: "gid://shopify/Order/9001", name: "#9001", createdAt: "2026-11-30T10:00:00Z", cancelledAt: null, displayFinancialStatus: "PAID", displayFulfillmentStatus: "FULFILLED", currencyCode: "EUR", totalPriceSet: { shopMoney: { amount: "154.90" } }, totalShippingPriceSet: { shopMoney: { amount: "4.95" } }, totalDiscountsSet: { shopMoney: { amount: "0" } }, totalRefundedSet: { shopMoney: { amount: "0" } }, lineItems: { nodes: [{ sku: "BW-77999", name: "LEGO 77999 Sync test set", quantity: 1, variant: { id: "v", barcode: null }, discountedUnitPriceSet: { shopMoney: { amount: "149.95" } } }] } },
              ],
            },
          },
        }),
        { status: 200 }
      );
    }) as any;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    process.env = env;
    const sale = await prisma.sale.findFirst({ where: { externalOrderId: "gid://shopify/Order/9001" } });
    if (sale) {
      await prisma.saleItem.deleteMany({ where: { saleId: sale.id } });
      await prisma.sale.delete({ where: { id: sale.id } });
    }
    await prisma.marketplaceListing.deleteMany({ where: { externalListingId: { startsWith: "gid://shopify/" } } });
    await prisma.shopifyStoreVariant.deleteMany({});
    await prisma.integrationSync.deleteMany({ where: { id: "shopify" } });
    await prisma.productVariant.deleteMany({ where: { sku: "LGO-77999-NEW_SEALED" } });
    await prisma.product.deleteMany({ where: { setNumber: "77999" } });
    await prisma.$disconnect();
    await pool.end();
  });

  it("mirrors products, matches by set number, imports orders as sales without moving stock, idempotently", async () => {
    const { runShopifyStoreSync } = await import("@/services/marketplace/shopifyStoreSync");
    const before = await prisma.inventoryTransaction.count();
    const s = await runShopifyStoreSync();
    expect(s.variants).toBe(2);
    expect(s.matched).toBe(1);
    expect(s.salesCreated).toBe(1);
    const listing = await prisma.marketplaceListing.findFirstOrThrow({ where: { externalListingId: "gid://shopify/ProductVariant/1" } });
    expect(Number(listing.price)).toBe(149.95);
    expect(listing.quantity).toBe(3);
    const sale = await prisma.sale.findFirstOrThrow({ where: { externalOrderId: "gid://shopify/Order/9001" }, include: { items: true } });
    expect(Number(sale.grossRevenue)).toBe(154.9);
    expect(sale.items).toHaveLength(1);
    expect(await prisma.inventoryTransaction.count()).toBe(before);

    const again = await runShopifyStoreSync();
    expect(again.salesCreated).toBe(0);
    expect(again.salesUpdated).toBe(1);
    expect(tokenCalls).toBe(1);
  });
});
