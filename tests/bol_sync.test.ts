import { bolTick, finalTransportEvent, newOrderMessage, orderWindows, runBolSync, recordBolSyncFailure } from "@/services/marketplace/bolSync";
import { BolApiError, BolClient, BolOrder, orderTotals } from "@/services/marketplace/bolClient";
import { isPushEndpoint, sendPush } from "@/services/notifications/pushService";
import webpush from "web-push";
import prisma, { pool } from "@/lib/prisma";

const now = new Date();
const iso = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();
const MINUTE = 60_000;
const HOUR = 3600_000;

const order = (over: Partial<BolOrder> = {}, item: Partial<BolOrder["orderItems"][0]> = {}): BolOrder => ({
  orderId: "BOLT-1",
  orderPlacedDateTime: iso(HOUR),
  orderItems: [
    {
      orderItemId: "i1",
      quantity: 2,
      quantityShipped: 0,
      quantityCancelled: 0,
      unitPrice: 50,
      totalPrice: 100,
      commission: 12.4,
      offer: { reference: "" },
      product: { ean: "5700000077888", title: "LEGO bol test set" },
      fulfilment: { method: "FBR", latestDeliveryDate: "2026-12-29" },
      ...item,
    },
  ],
  ...over,
});

describe("bol helpers", () => {
  it("leaves no gap between runs", () => {
    const ago = (ms: number) => orderWindows(new Date(now.getTime() - ms), now);
    expect(ago(5 * 60_000)).toEqual([{ changedWithinMinutes: 10 }]);
    expect(ago(30 * 60_000)).toEqual([{ changedWithinMinutes: 35 }]);
    expect(ago(20 * HOUR)).toEqual([{}]);
    expect(ago(5 * 24 * HOUR)).toHaveLength(7);
    expect(orderWindows(null, now)).toHaveLength(91);
  });

  it("counts only what was not cancelled and never invents fees", () => {
    expect(orderTotals(order())).toEqual({ gross: 100, fees: 12.4, cancelled: false });
    expect(orderTotals(order({}, { quantityCancelled: 1 }))).toEqual({ gross: 50, fees: 6.2, cancelled: false });
    expect(orderTotals(order({}, { quantityCancelled: 2 }))).toEqual({ gross: 100, fees: 0, cancelled: true });
    expect(orderTotals(order({}, { commission: undefined })).fees).toBeNull();
  });

  it("writes a short message", () => {
    expect(newOrderMessage(order())).toEqual({
      title: "New bol order: €100.00",
      body: "2x LEGO bol test set · deliver by 29/12/2026",
      tag: "bol-order-BOLT-1",
    });
    expect(newOrderMessage(order({}, { fulfilment: { method: "FBB" } })).body).toContain("bol ships it");
  });

  it("knows when a parcel is finished", () => {
    expect(finalTransportEvent([{ eventCode: "IN_TRANSIT" }])).toBeNull();
    expect(finalTransportEvent([{ eventCode: "IN_TRANSIT" }, { eventCode: "DELIVERED_AT_CUSTOMER" }])?.kind).toBe("DELIVERED");
    expect(finalTransportEvent([{ eventCode: "RETURNED_TO_SENDER" }])?.kind).toBe("RETURNED");
  });

  it("only posts to real push services", () => {
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://evilpush.apple.com.example.org/abc")).toBe(false);
    expect(isPushEndpoint("https://notpush.apple.com/abc")).toBe(false);
    expect(isPushEndpoint("http://127.0.0.1/abc")).toBe(false);
  });
});

describe("runBolSync (mocked bol API)", () => {
  const realFetch = global.fetch;
  const push = jest.spyOn(webpush, "sendNotification");
  const pushed = () => push.mock.calls.map((c) => JSON.parse(String(c[1])).title);
  let orders: BolOrder[] = [];
  let shipments: { shipmentId: string; shipmentDateTime: string; events: { eventCode: string; eventDateTime: string }[] }[] = [];
  let tokenCalls = 0;
  let userId = "";
  const client = () => new BolClient("cid", "csecret", 0);
  const BOL = { marketplaceId: "BOL" as const, externalOrderId: { startsWith: "BOLT-" } };

  const stock = async () => (await prisma.inventoryBalance.aggregate({ where: { productVariant: { sku: "LGO-77888-NEW_SEALED" } }, _sum: { quantity: true } }))._sum.quantity;
  const clean = async () => {
    const mine = { productVariant: { sku: "LGO-77888-NEW_SEALED" } };
    await prisma.inventoryTransaction.deleteMany({ where: mine });
    await prisma.inventoryBalance.deleteMany({ where: mine });
    await prisma.shopifyStockPending.deleteMany();
    await prisma.saleItem.deleteMany({ where: { sale: BOL } });
    await prisma.sale.deleteMany({ where: BOL });
    await prisma.marketplaceEvent.deleteMany({ where: { marketplaceId: "BOL" } });
    await prisma.integrationSync.deleteMany({ where: { id: { in: ["bol", "stock-pause"] } } });
    await prisma.alert.deleteMany({ where: { message: { startsWith: "bol " } } });
    await prisma.user.deleteMany({ where: { email: "bol-push@test.local" } });
  };

  beforeAll(async () => {
    await clean();
    await prisma.product.upsert({
      where: { setNumber: "77888" },
      create: { setNumber: "77888", name: "bol test", theme: "Test", ean: "5700000077888", variants: { create: { sku: "LGO-77888-NEW_SEALED" } } },
      update: {},
    });
    if (!(await prisma.inventoryAccount.findFirst({ where: { type: "COMPANY", status: "ACTIVE" } }))) {
      await prisma.inventoryAccount.create({ data: { name: "bol test company", type: "COMPANY" } });
    }
    const variant = await prisma.productVariant.findUniqueOrThrow({ where: { sku: "LGO-77888-NEW_SEALED" } });
    const company = await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "COMPANY", status: "ACTIVE" }, orderBy: { createdAt: "asc" } });
    await prisma.inventoryBalance.create({ data: { productVariantId: variant.id, inventoryAccountId: company.id, quantity: 10 } });
    const user = await prisma.user.create({
      data: {
        email: "bol-push@test.local",
        name: "Test",
        role: "ADMIN",
        pushSubscriptions: { create: { endpoint: "https://web.push.apple.com/bol-test", p256dh: "x", auth: "y" } },
      },
    });
    userId = user.id;
    push.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
    global.fetch = (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.host === "login.bol.com") {
        tokenCalls++;
        return json({ access_token: "tok", expires_in: 299 });
      }
      expect((init.headers as Record<string, string>).Accept).toBe("application/vnd.retailer.v10+json");
      const path = url.pathname.replace("/retailer", "");
      if (path === "/orders") return json(url.searchParams.has("latest-change-date") ? {} : { orders: orders.map((o) => ({ orderId: o.orderId })) });
      if (path === "/shipments") return json({ shipments });
      const id = path.split("/")[2];
      if (path.startsWith("/orders/")) return json(orders.find((o) => o.orderId === id));
      const s = shipments.find((x) => x.shipmentId === id)!;
      return json({ shipmentId: id, order: { orderId: "BOLT-1" }, transport: { transportEvents: s.events } });
    }) as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    push.mockRestore();
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  beforeEach(() => push.mockClear());

  it("stores orders once, without customer details, and announces only fresh ones", async () => {
    const withCustomer = { ...order(), shipmentDetails: { firstName: "Secretname" } } as BolOrder;
    orders = [withCustomer, order({ orderId: "BOLT-OLD", orderPlacedDateTime: iso(72 * HOUR) })];
    const first = await runBolSync(client());
    expect(first).toMatchObject({ orders: 2, salesCreated: 2, linesUnmatched: 0, pushes: 1 });
    expect(tokenCalls).toBe(1);
    expect(pushed()).toEqual(["New bol order: €100.00"]);

    const sale = await prisma.sale.findFirstOrThrow({ where: { externalOrderId: "BOLT-1" }, include: { items: true } });
    expect(Number(sale.netRevenue)).toBeCloseTo(87.6);
    expect(sale.items).toHaveLength(1);
    expect(sale.items[0].quantity).toBe(2);
    expect(JSON.stringify(sale)).not.toContain("Secretname");

    expect(await stock()).toBe(6); // two orders of two

    const second = await runBolSync(client());
    expect(await stock()).toBe(6);
    expect(second).toMatchObject({ salesCreated: 0, salesUpdated: 2, pushes: 0 });
    expect(await prisma.saleItem.count({ where: { sale: { externalOrderId: "BOLT-1" } } })).toBe(1);
  });

  it("announces a cancellation request once, then records the cancellation", async () => {
    orders = [order({}, { cancellationRequest: true })];
    await runBolSync(client());
    await runBolSync(client());
    expect(pushed()).toEqual(["bol customer wants to cancel"]);
    orders = [order({}, { cancellationRequest: true, quantityCancelled: 2 })];
    await runBolSync(client());
    expect((await prisma.sale.findFirstOrThrow({ where: { externalOrderId: "BOLT-1" } })).status).toBe("CANCELLED");
    expect(await stock()).toBe(8);
  });

  it("while stock is changed by hand, orders and notifications go on but stock stays, also afterwards", async () => {
    const before = await stock();
    await prisma.integrationSync.create({ data: { id: "stock-pause", lastSyncAt: new Date() } });
    orders = [order({ orderId: "BOLT-HAND" })];
    expect(await runBolSync(client())).toMatchObject({ salesCreated: 1, stockWaiting: 0 });
    expect(pushed()).toEqual(["New bol order: €100.00"]);
    expect(await stock()).toBe(before);

    await prisma.integrationSync.delete({ where: { id: "stock-pause" } });
    await runBolSync(client());
    expect(await stock()).toBe(before);
    orders = [order({ orderId: "BOLT-HAND" }, { quantityCancelled: 2 })];
    await runBolSync(client());
    expect(await stock()).toBe(before);
    orders = [order({ orderId: "BOLT-AFTER" })];
    await runBolSync(client());
    expect(await stock()).toBe(before! - 2);
  });

  it("the schedule reads every 30 minutes", async () => {
    const keys = { id: process.env.BOL_CLIENT_ID, secret: process.env.BOL_CLIENT_SECRET };
    Object.assign(process.env, { BOL_CLIENT_ID: "cid", BOL_CLIENT_SECRET: "csecret" });
    const last = async () => (await prisma.integrationSync.findUniqueOrThrow({ where: { id: "bol" } })).lastSyncAt!.getTime();
    const setLast = (minutes: number) => prisma.integrationSync.update({ where: { id: "bol" }, data: { lastSyncAt: new Date(Date.now() - minutes * MINUTE) } });
    orders = [];
    await setLast(25);
    await bolTick();
    expect(Date.now() - (await last())).toBeGreaterThan(24 * MINUTE);
    await setLast(31);
    await bolTick();
    expect(Date.now() - (await last())).toBeLessThan(5 * MINUTE);
    // The next read is due half an hour later, not later than that.
    await setLast(5);
    const later = Date.now() + 31 * MINUTE;
    const clock = jest.spyOn(Date, "now").mockReturnValue(later);
    await bolTick();
    clock.mockRestore();
    expect(Date.now() - (await last())).toBeLessThan(MINUTE);
    for (const [k, v] of [["BOL_CLIENT_ID", keys.id], ["BOL_CLIENT_SECRET", keys.secret]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("announces a delivery once", async () => {
    orders = [];
    shipments = [
      { shipmentId: "s1", shipmentDateTime: iso(30 * HOUR), events: [{ eventCode: "DELIVERED_AT_CUSTOMER", eventDateTime: iso(HOUR) }] },
      { shipmentId: "s2", shipmentDateTime: iso(30 * HOUR), events: [{ eventCode: "IN_TRANSIT", eventDateTime: iso(HOUR) }] },
    ];
    const forget = () => prisma.integrationSync.update({ where: { id: "bol" }, data: { lastSummaryJson: null } });
    await forget();
    expect((await runBolSync(client())).shipmentsChecked).toBe(2);
    await forget();
    expect((await runBolSync(client())).shipmentsChecked).toBe(1);
    expect(pushed()).toEqual(["bol parcel delivered"]);
  });

  it("raises one alert when the keys stop working", async () => {
    await recordBolSyncFailure(new BolApiError(401, "refused"));
    await recordBolSyncFailure(new BolApiError(401, "refused"));
    expect(await prisma.alert.count({ where: { message: { startsWith: "bol connection" }, resolved: false } })).toBe(1);
    expect(pushed()).toEqual(["bol connection stopped"]);
  });

  it("forgets phones that removed the app", async () => {
    push.mockRejectedValueOnce(Object.assign(new Error("gone"), { statusCode: 410 }));
    expect(await sendPush({ title: "x", body: "y" }, userId)).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { userId } })).toBe(0);
  });
});
