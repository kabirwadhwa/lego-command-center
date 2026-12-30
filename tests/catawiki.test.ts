import { exportTime, parseManualSets, parseOrdersFile, readTitle, FileCell } from "@/services/catawiki/ordersFile";
import { changesMessage, compareUpload, importCatawikiOrders, pairSheetSales, rebuildCatawikiSales, setCatawikiSets } from "@/services/catawiki/catawikiSales";
import { APPROVAL_UNITS, outgoingUnits, shortChannelSets, updateChannelStock, waitingChannelStock } from "@/services/marketplace/channelStock";
import { loadSales, saleFigures, summarise, PerfSale } from "@/services/performance/salesPerformance";
import { averageCost } from "@/services/performance/lotCosts";
import { isPushEndpoint } from "@/services/notifications/pushService";
import prisma, { pool } from "@/lib/prisma";

const HEAD = ["Object name", "Object number", "Auction", "Auction end date", "Order status", "Cancellation reason", "Order date", "Order", "Name", "Address line 1", "ISO Country code", "Highest bid", "Shipping costs", "Payment status", "Payment", "Payment planned", "Payment date", "Commission (incl. VAT)"];
interface Obj { no: string; title?: string; status?: string | null; reason?: string; day?: number; bid?: number; paid?: boolean }
const DAY0 = 73000; // far from any seeded sale
const line = ({ no, title = "LEGO Set - 997701 - Icons - Test - MISB", status = "Delivered", reason, day = DAY0, bid = 100, paid = false }: Obj): FileCell[] => {
  const ordered = !!status;
  return [title, Number(no), "LEGO Auction", day, status, reason ?? null, ordered ? day + 0.5 : null, ordered ? Number(`5${no}`) : null, "Secret Buyer", "Secret Street 1", "BE", bid, 10, paid ? "Paid" : "Pending", ordered ? bid + 10 - 13.5 : null, null, null, 13.5];
};
const file = (...o: Obj[]) => parseOrdersFile([HEAD, ...o.map(line)]).rows;

describe("Catawiki Orders file", () => {
  it("reads statuses and drops buyer details", () => {
    const { rows, unknownStatuses } = parseOrdersFile([
      HEAD,
      ...[
        { no: "1", status: "Ready to ship" },
        { no: "2", status: null },
        { no: "3", status: null, reason: "Buyer | Payment request expired" },
        { no: "4", status: null, reason: "Buyer | CPA, buyer remorse" },
        { no: "5", status: "Beamed up" },
      ].map(line),
    ]);
    expect(rows.map((r) => r.status)).toEqual(["READY_TO_SHIP", "WAITING_PAYMENT", "UNPAID", "CANCELLED", "OTHER"]);
    expect(unknownStatuses).toEqual(["Beamed up"]);
    expect(JSON.stringify(rows)).not.toContain("Secret");
    expect(rows[0].auctionEnd).toBe(new Date(Date.UTC(1899, 11, 30) + DAY0 * 86400_000).toISOString());
  });

  it("refuses the wrong file with a clear reason", () => {
    expect(() => parseOrdersFile([["a", "b"], [1, 2]])).toThrow("not a Catawiki export");
    expect(() => parseOrdersFile([HEAD.filter((h) => h !== "Highest bid"), []])).toThrow("Highest bid");
    expect(() => file({ no: "1" }, { no: "1" })).toThrow("Payments export");
    expect(exportTime("Orders_1798313510_f69da2c.xlsx")).toBe("2026-12-26T19:31:50.000Z");
    expect(exportTime("orders.xlsx")).toBeNull();
  });

  it("reads the Dutch export of another account the same way", () => {
    const nl = ["Objectnaam", "Objectnummer", "Veiling", "Einddatum veiling", "Bestelstatus", "Reden annulering", "Besteldatum", "Bestelling", "Naam", "Adresregel 1", "ISO-landcode", "Hoogste bod", "Verzendkosten", "Betalingsstatus", "Uitbetaling", "Betaling gepland", "Betaaldatum", "Commissie (incl. btw)"];
    const states = [["Delivered", "Bezorgd"], ["Shipped", "Verzonden"], ["Picked up", "Afgehaald"], ["Cancelled", "Geannuleerd"], [null, null]] as const;
    const en = states.map(([s], i) => line({ no: String(i + 1), status: s, paid: i === 0 }));
    const dutch = en.map((l, i) => l.map((c, j) => (nl[j] === "Bestelstatus" ? states[i][1] : c === "Paid" ? "Betaald" : c === "Pending" ? "In afwachting" : c)));
    expect(parseOrdersFile([nl, ...dutch])).toEqual(parseOrdersFile([HEAD, ...en]));
    expect(exportTime("Bestellingen_1798335259_7ac25c5.xlsx")).toBe("2026-12-27T01:34:19.000Z");
  });

  it("finds set numbers in titles", () => {
    const known = (s: string) => ["9676", "4194"].includes(s);
    const read = (t: string) => readTitle(t, known);
    expect(read("LEGO Set - 4194 - Pirates - Whitecap Bay - Used")).toEqual({ sets: ["4194"], units: 1, condition: "USED" });
    expect(read("LEGO Set - 42130 - Technic - BMW M 1000 RR - 99% Complete").sets).toEqual(["42130"]);
    expect(read("Lego Set - 2025 - Ideas - Gremlins: Gizmo").sets).toEqual([]);
    expect(read("Lego Set - 5702015540629 - Star Wars - MISB")).toEqual({ sets: [], units: 1, condition: "NEW" });
    expect(read("Lego Set - Disney - 43291 - 43284 - 43283 - Bundle").sets).toEqual(["43291", "43284", "43283"]);
    expect(read("Batman 2x 31205 - MISB").units).toBe(2);
    expect(read("2x LEGO set 75320 – Snowtrooper").units).toBe(2);
    expect(read("Micro Rocket Launchpad 40712 x 2 - MISB").units).toBe(2);
    expect(read("Star Wars - 75412 x2 - Death Trooper").units).toBe(2);
    expect(read("LEGO Set - 42099 - Technic - 4x4 X-treme Off-Roader").units).toBe(1);
    expect(parseManualSets("60404, 60386-1  60404")).toEqual(["60404", "60386"]);
  });
});

describe("changes and cost", () => {
  it("reports only what changed", () => {
    const now = file({ no: "1", status: "Delivered", paid: true }, { no: "2", status: "Ready to ship" }, { no: "3", status: null, reason: "Buyer | Payment request expired" });
    const before = new Map([
      ["1", { status: "SHIPPED", paidOut: false }],
      ["2", { status: "WAITING_PAYMENT", paidOut: false }],
      ["3", { status: "UNPAID", paidOut: false }],
    ]);
    const c = compareUpload(now, before);
    expect(c).toMatchObject({ first: false, newSales: 1, toShip: 1, delivered: 1, unpaid: 0, paidOut: 1, paidOutAmount: 96.5 });
    expect(changesMessage(c)).toEqual({ title: "Catawiki: 1 order to ship", body: "1 delivered · €96.50 paid out" });
    const same = new Map(now.map((r) => [r.objectNumber, { status: r.status, paidOut: r.paidOut }]));
    expect(changesMessage(compareUpload(now, same))).toBeNull();
    expect(compareUpload(now, new Map())).toMatchObject({ first: true, delivered: 0, toShip: 1 });
  });

  it("uses lots bought before the sale and never a zero cost", () => {
    const d = (s: string) => new Date(s);
    const lots = [
      { date: d("2026-01-01"), quantity: 1, unitCost: 40 },
      { date: d("2026-02-01"), quantity: 3, unitCost: 60 },
      { date: d("2026-09-01"), quantity: 5, unitCost: 90 },
      { date: d("2026-01-01"), quantity: 9, unitCost: 0 },
    ];
    expect(averageCost(lots, d("2026-03-01"))).toBe(55);
    expect(averageCost(lots.slice(2, 3), d("2026-03-01"))).toBe(90);
    expect(averageCost(lots.slice(3), d("2026-03-01"))).toBeNull();
  });

  it("keeps shipping out of profit and unknown cost out of the margin", () => {
    const item = { productId: "p", setNumber: "1", name: "x", quantity: 1, revenue: 100, unitCost: 50 as number | null };
    const sale: PerfSale = { channel: "CATAWIKI", date: new Date("2026-10-31T23:30:00Z"), gross: 110, shippingCharged: 10, shippingCost: 0, discount: 0, fees: 13.5, net: 96.5, complete: true, items: [item] };
    const vat = (100 * 0.21) / 1.21;
    expect(saleFigures(sale)).toMatchObject({ value: 100, cost: 50, vat: expect.closeTo(vat), profit: expect.closeTo(36.5 - vat), units: 1 });
    const s = summarise([sale, { ...sale, date: new Date("2026-12-05"), items: [{ ...item, unitCost: null }] }]);
    expect(s.total).toMatchObject({ sales: 2, value: 200, valueWithCost: 100, profit: expect.closeTo(36.5 - vat) });
    expect(s.months.map((m) => m.month)).toEqual(["2026-11", "2026-12"]); // Belgian time
    expect(s.products[0]).toMatchObject({ units: 2, unitsWithCost: 1, cost: 50 });
  });
});

describe("phone endpoints", () => {
  it("only accepts real push services", () => {
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    for (const bad of ["http://web.push.apple.com/a", "https://localhost/a", "https://fcm.googleapis.com.evil.test/a", "nope"]) expect(isPushEndpoint(bad)).toBe(false);
  });
});

describe("import into the database", () => {
  const SETS = ["997701", "997702"];
  const at = (day: number) => new Date(Date.UTC(1899, 11, 30) + day * 86400_000);
  const clean = async () => {
    const mine = { OR: [{ externalOrderId: { startsWith: "CW:" } }, { externalOrderId: { startsWith: "SHEET:CWTEST" } }] };
    await prisma.saleItem.deleteMany({ where: { sale: mine } });
    await prisma.sale.deleteMany({ where: mine });
    await prisma.catawikiObject.deleteMany();
    const mineToo = { productVariant: { product: { setNumber: { in: SETS } } } };
    await prisma.inventoryTransaction.deleteMany({ where: mineToo });
    await prisma.inventoryBalance.deleteMany({ where: mineToo });
    await prisma.shopifyStockPending.deleteMany();
    await prisma.catawikiImport.deleteMany();
    await prisma.purchaseItem.deleteMany({ where: { purchase: { externalRef: "CWTEST" } } });
    await prisma.purchase.deleteMany({ where: { externalRef: "CWTEST" } });
  };
  const upload = (rows: ReturnType<typeof file>, exportedAt: string | null = null) =>
    importCatawikiOrders({ rows, fileName: "Orders.xlsx", exportedAt, actorId: "t", actorName: "t" });
  let variant = "";
  let company = "";

  beforeAll(async () => {
    await prisma.integrationSync.deleteMany({ where: { id: "stock-pause" } });
    await clean();
    for (const s of SETS) {
      await prisma.product.upsert({ where: { setNumber: s }, update: {}, create: { setNumber: s, name: `Test ${s}`, theme: "T", variants: { create: { sku: `LGO-${s}-NEW_SEALED` } } } });
    }
    variant = (await prisma.productVariant.findUniqueOrThrow({ where: { sku: "LGO-997701-NEW_SEALED" } })).id;
    company = (
      (await prisma.inventoryAccount.findFirst({ where: { type: "COMPANY", status: "ACTIVE" }, orderBy: { createdAt: "asc" } })) ??
      (await prisma.inventoryAccount.create({ data: { name: "CW company", type: "COMPANY" } }))
    ).id;
    await prisma.purchase.create({
      data: { supplier: "T", externalRef: "CWTEST", source: "TEST", totalCost: 120, purchaseDate: at(DAY0 - 30), items: { create: { productVariantId: variant, inventoryAccountId: company, quantity: 3, unitCost: 40 } } },
    });
    const sheetSale = (id: string, day: number, price: number, unitCost: number | null) =>
      prisma.sale.create({
        data: {
          marketplaceId: "CATAWIKI", externalOrderId: `SHEET:CWTEST-${id}`, saleDate: at(day), grossRevenue: price,
          items: { create: { productVariantId: variant, inventoryAccountId: company, quantity: 1, unitSalePrice: price, unitCostAtSale: unitCost, lineRevenue: price } },
        },
      });
    await sheetSale("same", DAY0 + 2, 100, 33);
    await sheetSale("inside", DAY0 + 1, 777, 33);
    await sheetSale("before", DAY0 - 60, 100, 33);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  const objects: Obj[] = [
    { no: "9001" },
    { no: "9002", day: DAY0 + 3, bid: 250, status: "Shipped" },
    { no: "9003", title: "Lego Set - City - 997701 A & 997702 B", day: DAY0 + 3 },
    { no: "9004", title: "Lego - no number", day: DAY0 + 3 },
    { no: "9005", status: "Cancelled", reason: "Shipment | Lost in mail" },
    { no: "9006", status: null },
    { no: "9007", title: "Lego Set - 997701 - Icons - Used - 99% Complete", day: DAY0 + 3, bid: 60 },
  ];
  const mine = async () => (await loadSales({ from: at(DAY0 - 90), channel: "CATAWIKI" })).filter((s) => s.date >= at(DAY0 - 90));

  it("counts every sale once and takes the best cost", async () => {
    const r = await upload(file(...objects), "2099-01-02T00:00:00Z");
    expect(r.rebuild).toEqual({ sales: 5, matched: 4, withCost: 2, linkedToSheet: 1 });

    const sale = (no: string) => prisma.sale.findFirstOrThrow({ where: { externalOrderId: `CW:${no}` }, include: { items: true } });
    const first = await sale("9001");
    expect([Number(first.grossRevenue), Number(first.marketplaceFees), Number(first.netRevenue)]).toEqual([110, 13.5, 96.5]);
    expect(first.saleDate.toISOString()).toBe(at(DAY0 + 0.5).toISOString());
    expect(Number(first.items[0].unitCostAtSale)).toBe(33); // from the sheet's lot
    expect(Number((await sale("9002")).items[0].unitCostAtSale)).toBe(40); // lot average
    expect((await sale("9007")).items[0].unitCostAtSale).toBeNull(); // used, and only new lots were bought
    const bundle = await sale("9003");
    expect(bundle.items.map((i) => Number(i.lineRevenue))).toEqual([50, 50]);
    expect((await sale("9005")).status).toBe("CANCELLED");
    expect(await prisma.sale.count({ where: { externalOrderId: "CW:9006" } })).toBe(0);

    // 5 from the file + the sheet sale from before the file's period
    const counted = await mine();
    expect(counted).toHaveLength(6);
    expect(counted.reduce((a, s) => a + s.gross - s.shippingCharged, 0)).toBe(100 + 250 + 100 + 100 + 100 + 60);
  });

  it("gives a sheet sale to the real sale, not to a cancelled order of the same day", () => {
    const base = { orderNumber: null, soldAt: at(DAY0), bid: 100, shipping: 10, units: 1, variantIds: ["v"] };
    const sheet = [{ id: "s", notes: "", saleDate: at(DAY0), items: [{ productVariantId: "v", inventoryAccountId: "a", quantity: 1, unitSalePrice: 100, unitCost: 5 }] }];
    const pairs = pairSheetSales(sheet, [{ ...base, objectNumber: "1", sold: false }, { ...base, objectNumber: "2", sold: true, soldAt: at(DAY0 + 2) }]);
    expect([...pairs.keys()]).toEqual(["2"]);
  });

  it("changes nothing when the same file is uploaded again", async () => {
    const before = await mine();
    const r = await upload(file(...objects), "2099-01-02T00:00:00Z");
    expect(changesMessage(r.changes)).toBeNull();
    expect((await mine()).map((s) => s.gross).sort()).toEqual(before.map((s) => s.gross).sort());
  });

  it("refuses an older file and keeps the newer statuses", async () => {
    await expect(upload(file({ no: "9002", day: DAY0 + 3, bid: 250, status: "Ready to ship" }), "2099-01-01T00:00:00Z")).rejects.toThrow("older");
    expect((await prisma.catawikiObject.findUniqueOrThrow({ where: { objectNumber: "9002" } })).status).toBe("SHIPPED");
  });

  it("links a sale by hand, and keeps the link on the next upload", async () => {
    expect(await setCatawikiSets("9004", "123123123")).toEqual({ missing: ["123123123"] });
    expect(await setCatawikiSets("9004", "997702")).toEqual({ missing: [] });
    await upload(file(...objects), "2099-01-03T00:00:00Z");
    expect(await prisma.saleItem.count({ where: { sale: { externalOrderId: "CW:9004" } } })).toBe(1);
    expect((await rebuildCatawikiSales()).matched).toBe(5);
  });

  describe("stock", () => {
    const setStock = async (quantity: number) => {
      await prisma.inventoryBalance.deleteMany({ where: { productVariantId: variant } });
      await prisma.inventoryBalance.create({ data: { productVariantId: variant, inventoryAccountId: company, quantity } });
    };
    const left = async () => (await prisma.inventoryBalance.aggregate({ where: { productVariantId: variant }, _sum: { quantity: true } }))._sum.quantity;
    const today = Date.now() / 86400_000 + 25569;

    beforeEach(async () => {
      await prisma.catawikiObject.deleteMany();
      await prisma.catawikiImport.deleteMany();
      await prisma.shopifyStockPending.deleteMany();
      await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: variant } });
      await setStock(10);
    });

    it("a sale leaves stock once, unpaid and cancelled ones come back, lost parcels do not", async () => {
      const day = DAY0 + 200;
      const sold: Obj[] = [
        { no: "1", day },
        { no: "2", day, status: null },
        { no: "3", day, status: "Shipped" },
        { no: "4", day, status: "Shipped" },
        { no: "5", day, title: "LEGO Set - 997701 - Test - Used - 99% Complete" },
        { no: "6", day, title: "2x 997701 - MISB" },
      ];
      expect((await upload(file(...sold))).stock).toEqual({ moved: 6, waiting: 0, short: 0 });
      expect((await upload(file(...sold))).stock.moved).toBe(0);
      expect(await left()).toBe(4);
      sold[1] = { ...sold[1], reason: "Buyer | Payment request expired" };
      sold[2] = { ...sold[2], status: "Cancelled", reason: "Shipment | Returned to seller" };
      sold[3] = { ...sold[3], status: "Cancelled", reason: "Shipment | Lost in mail" };
      expect((await upload(file(...sold))).stock.moved).toBe(2);
      expect(await left()).toBe(6);
      expect((await prisma.shopifyStockPending.findUniqueOrThrow({ where: { productVariantId: variant } })).units).toBe(-4);
    });

    it("leaves out what the sheet took off, but not a sheet line without a lot", async () => {
      await upload(file({ no: "9001" })); // the sheet has it, with a cost
      expect(await left()).toBe(10);
      await prisma.catawikiObject.deleteMany();
      await prisma.saleItem.updateMany({ where: { sale: { externalOrderId: "SHEET:CWTEST-same" } }, data: { unitCostAtSale: null } });
      await upload(file({ no: "9001" }));
      expect(await left()).toBe(9);
      await prisma.saleItem.updateMany({ where: { sale: { externalOrderId: "SHEET:CWTEST-same" } }, data: { unitCostAtSale: 33 } });
      await rebuildCatawikiSales();
      expect((await updateChannelStock()).moved).toBe(0); // a lot added later lowers the sheet itself
    });

    it("a large list waits for a person", async () => {
      const day = DAY0 + 300;
      const many = Array.from({ length: APPROVAL_UNITS + 1 }, (_, i) => ({ no: String(500 + i), day }));
      await setStock(APPROVAL_UNITS + 1);
      expect((await upload(file(...many))).stock).toEqual({ moved: 0, waiting: APPROVAL_UNITS + 1, short: 0 });
      expect(await left()).toBe(APPROVAL_UNITS + 1);
      expect(outgoingUnits(await waitingChannelStock())).toBe(APPROVAL_UNITS + 1);
      await updateChannelStock({ approvedBy: "T" });
      expect(await left()).toBe(0);
      expect(await waitingChannelStock()).toEqual([]);
      const r = await upload(file({ no: "700", day }));
      expect(r.stock).toEqual({ moved: 0, waiting: 0, short: 1 });
      expect(await shortChannelSets()).toEqual([{ setNumber: "997701", name: "Test 997701", units: 1 }]);
      expect(await prisma.alert.count({ where: { productVariantId: variant, message: { contains: "1 sold on Catawiki or bol" } } })).toBe(1);
      await prisma.alert.deleteMany({ where: { productVariantId: variant } });
    });

    it("a unit already taken off on Shopify by hand does not count twice, in either order", async () => {
      const byHand = () =>
        prisma.inventoryTransaction.create({
          data: { productVariantId: variant, inventoryAccountId: company, type: "IMPORT", channel: "SHOPIFY", quantity: -1, actorType: "MARKETPLACE", actorId: "SHOPIFY", actorName: "Shopify", notes: "Shopify stock 5 → 4: 11 → 10", createdAt: new Date(Date.now() - 11 * 60_000) },
        });
      await byHand();
      await upload(file({ no: "800", day: today }));
      expect(await left()).toBe(10);
      await upload(file({ no: "800", day: today }, { no: "801", day: today }));
      expect(await left()).toBe(9);
      await byHand(); // and now the shop is lowered for the second one: the test only logs it
      await setStock(8);
      await upload(file({ no: "800", day: today }, { no: "801", day: today }));
      expect(await left()).toBe(9);
    });

    it("another account's older file is accepted; an older file of the same account is not", async () => {
      await upload(file({ no: "900", day: DAY0 + 400 }), "2099-02-02T00:00:00Z");
      const r = await upload(file({ no: "901", day: DAY0 + 400 }), "2099-02-01T00:00:00Z");
      expect(r.changes).toMatchObject({ first: true, newSales: 1, delivered: 0 });
      await expect(upload(file({ no: "900", day: DAY0 + 400 }), "2099-02-01T00:00:00Z")).rejects.toThrow("older");
    });
  });
});
