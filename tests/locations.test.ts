import { prisma, pool } from "@/lib/prisma";
import { InventoryService } from "@/services/inventoryService";
import { receivePurchaseItem } from "@/services/receivingService";
import { importLocationMaster, linkBarcode, lookupScan, moveStock, parseLocationMaster, putAway, takeOut } from "@/services/locationService";
import { normalizeScanCode } from "@/lib/scanCode";
import { summarizeByLocation } from "@/lib/locationSummary";
import { ActorType, InventoryTransactionType, ProductCondition } from "@prisma/client";

const actor = { actorId: "SYSTEM", actorName: "Location Test" };
const SET = "88882";
const SKU = "LGO-88882-LOC-TEST";
const EAN = "5702099988827";
const HEADER = ["", "Location code", "Floor", "Room", "Storage type", "Status", "Barcode value", "Description", "Notes"];
const row = (code: string, extra: Partial<Record<"status" | "barcode", string>> = {}) => [
  "", code, "Test floor", "Test room", "Rack", extra.status ?? "Fixed", extra.barcode ?? code, "Test rack", "",
];

describe("scan codes", () => {
  test("a US scanner on a Belgian AZERTY computer is translated back", () => {
    expect(normalizeScanCode("9)WQM)R01")).toBe("9)WQM)R01"); // real digits: not garbled, left alone
    expect(normalizeScanCode("ç)WQ?)Rà&")).toBe("9-ZAM-R01");
    expect(normalizeScanCode("(èàéàçççè(è&")).toBe("570209997571");
    expect(normalizeScanCode(" test-loc-a\n")).toBe("TEST-LOC-A");
  });
});

describe("location master file", () => {
  test("reads the table below the title rows and reports problems", () => {
    const { rows, issues } = parseLocationMaster([
      ["", "TITLE"], [], HEADER, row("TEST-LOC-A"), row("TEST-LOC-B", { status: "Temporary", barcode: "WRONG" }), row("test-loc-a"), [],
    ]);
    expect(rows.map((r) => [r.name, r.kind])).toEqual([["TEST-LOC-A", "FIXED"], ["TEST-LOC-B", "TEMPORARY"]]);
    expect(issues).toHaveLength(2);
    expect(() => parseLocationMaster([["a", "b"]])).toThrow(/Location code/);
    expect(() => parseLocationMaster([["", "Location code", "Scan barcode"], ["", "TEST-LOC-A"]])).toThrow(/scan book/);
  });
});

describe("company / personal split per location", () => {
  const bal = (type: string, quantity: number) => ({ quantity, inventoryAccount: { type } });
  test("splits when known, keeps shared items apart", () => {
    const { byLocation, totals } = summarizeByLocation([
      { storageLocation: "Old shelf", balances: [bal("COMPANY", 2)], placements: [] },
      { storageLocation: "A", balances: [bal("COMPANY", 1), bal("PERSONAL", 1)], placements: [{ quantity: 2, location: { name: "A" } }] },
      { storageLocation: "A", balances: [bal("COMPANY", 1), bal("PERSONAL", 2)], placements: [{ quantity: 1, location: { name: "A" } }] },
    ]);
    expect(totals).toMatchObject({ company: 4, personal: 3 });
    expect(byLocation.get("Old shelf")).toEqual({ company: 2, personal: 0, mixed: 0 });
    expect(byLocation.get("A")).toEqual({ company: 1, personal: 1, mixed: 1 });
    expect(byLocation.get("__none")).toEqual({ company: 0, personal: 0, mixed: 2 });
  });
});

describe("Scanning boxes to locations", () => {
  let variantId: string;
  let productId: string;
  let companyId: string;
  let a: string;
  let b: string;

  async function clean() {
    await prisma.saleItem.deleteMany({ where: { productVariantId: variantId } });
    await prisma.sale.deleteMany({ where: { notes: "LOC-TEST" } });
    const lines = await prisma.purchaseItem.findMany({ where: { productVariantId: variantId } });
    await prisma.purchaseItem.deleteMany({ where: { productVariantId: variantId } });
    await prisma.purchase.deleteMany({ where: { id: { in: lines.map((l) => l.purchaseId) } } });
    await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: variantId } });
    await prisma.inventoryBalance.deleteMany({ where: { productVariantId: variantId } });
    await prisma.stockPlacement.deleteMany({ where: { productVariantId: variantId } });
    await prisma.stockLocation.deleteMany({ where: { name: { startsWith: "TEST-SCAN" } } });
    await prisma.product.update({ where: { id: productId }, data: { ean: null } });
  }

  const adjust = (quantityChange: number) =>
    InventoryService.adjustStock({
      ...actor, productVariantId: variantId, inventoryAccountId: companyId, type: InventoryTransactionType.MANUAL_ADJUSTMENT, quantityChange,
    });
  const placed = async () =>
    Object.fromEntries(
      (await prisma.stockPlacement.findMany({ where: { productVariantId: variantId }, include: { location: true } })).map((p) => [p.location.name, p.quantity])
    );
  const stock = async () =>
    (await prisma.inventoryBalance.aggregate({ where: { productVariantId: variantId }, _sum: { quantity: true } }))._sum.quantity;
  const mainLocation = async () => (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).storageLocation;
  const put = (locationId: string, quantity = 1) => putAway({ ...actor, productVariantId: variantId, locationId, quantity });

  beforeAll(async () => {
    const product = await prisma.product.upsert({
      where: { setNumber: SET }, update: {}, create: { setNumber: SET, name: "Location test set", theme: "Test" },
    });
    productId = product.id;
    variantId = (
      await prisma.productVariant.upsert({
        where: { sku: SKU }, update: {}, create: { productId, sku: SKU, condition: ProductCondition.NEW_SEALED },
      })
    ).id;
    companyId = (await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "COMPANY" } })).id;
  });

  beforeEach(async () => {
    await clean();
    a = (await prisma.stockLocation.create({ data: { name: "TEST-SCAN-A" } })).id;
    b = (await prisma.stockLocation.create({ data: { name: "TEST-SCAN-B" } })).id;
  });

  afterAll(async () => {
    await clean();
    await prisma.productVariant.delete({ where: { id: variantId } });
    await prisma.product.delete({ where: { id: productId } });
    await prisma.$disconnect();
    await pool.end();
  });

  test("tells location labels, boxes and unknown codes apart; a new barcode can be linked", async () => {
    expect(await lookupScan("test-scan-a")).toMatchObject({ type: "LOCATION", location: { id: a } });
    expect(await lookupScan(EAN)).toEqual({ type: "UNKNOWN", code: EAN });
    await linkBarcode({ ...actor, code: EAN, setNumber: SET });
    expect(await lookupScan(EAN)).toMatchObject({ type: "ITEM", items: [{ sku: SKU }] });
    // A box from another country has a second barcode
    await linkBarcode({ ...actor, code: "5702099988834", setNumber: SET });
    expect(await lookupScan("5702099988834")).toMatchObject({ type: "ITEM", items: [{ sku: SKU }] });
    expect(await lookupScan(EAN)).toMatchObject({ type: "ITEM", items: [{ sku: SKU }] });
  });

  test("put away, move and take out change places but never stock", async () => {
    await adjust(5);
    await put(a, 3);
    await put(b, 1);
    expect(await placed()).toEqual({ "TEST-SCAN-A": 3, "TEST-SCAN-B": 1 });
    await expect(put(b, 2)).rejects.toThrow(/Only 1/);
    await put(b);
    await expect(put(b)).rejects.toThrow(/already have a place/);

    await moveStock({ ...actor, productVariantId: variantId, fromLocationId: a, toLocationId: b, quantity: 2 });
    expect(await placed()).toEqual({ "TEST-SCAN-A": 1, "TEST-SCAN-B": 4 });
    expect(await mainLocation()).toBe("TEST-SCAN-B");
    await expect(moveStock({ ...actor, productVariantId: variantId, fromLocationId: a, toLocationId: b, quantity: 2 })).rejects.toThrow(/Only 1/);

    await takeOut({ ...actor, productVariantId: variantId, locationId: a, quantity: 1 });
    expect(await placed()).toEqual({ "TEST-SCAN-B": 4 });
    expect(await stock()).toBe(5);
  });

  test("items without stock cannot be put away", async () => {
    await expect(put(a)).rejects.toThrow(/0 in stock/);
  });

  test("two people scanning the last box: only one succeeds", async () => {
    await adjust(1);
    const results = await Promise.allSettled([put(a), put(b)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(Object.values(await placed())).toEqual([1]);
  });

  const sell = (quantity: number) =>
    InventoryService.recordSale({
      actorType: ActorType.USER, ...actor, saleDate: new Date(), notes: "LOC-TEST", grossRevenue: 10 * quantity,
      items: [{ productVariantId: variantId, inventoryAccountId: companyId, quantity, unitSalePrice: 10 }],
    });

  test("a sale empties the only location, and asks when there are several", async () => {
    await adjust(4);
    await put(a, 4);
    await sell(1);
    expect(await placed()).toEqual({ "TEST-SCAN-A": 3 });

    await moveStock({ ...actor, productVariantId: variantId, fromLocationId: a, toLocationId: b, quantity: 1 });
    await sell(1);
    expect(await placed()).toEqual({ "TEST-SCAN-A": 2, "TEST-SCAN-B": 1 }); // unknown which one left

    await adjust(-2);
    expect(await placed()).toEqual({});
    expect(await mainLocation()).toBeNull();
  });

  test("picking before the sale is recorded ends up right", async () => {
    await adjust(3);
    await put(a, 2);
    await put(b, 1);
    await takeOut({ ...actor, productVariantId: variantId, locationId: a, quantity: 1 });
    await sell(1);
    expect(await placed()).toEqual({ "TEST-SCAN-A": 1, "TEST-SCAN-B": 1 });
    expect(await stock()).toBe(2);
  });

  test("receiving with a location places the received boxes", async () => {
    const p = await InventoryService.recordPurchase({
      ...actor, supplier: "Test", purchaseDate: new Date(), receiveNow: false,
      items: [{ productVariantId: variantId, inventoryAccountId: companyId, quantity: 2, unitCost: 5 }],
    });
    const line = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: p.id } });
    await receivePurchaseItem({ ...actor, purchaseItemId: line.id, quantity: 2, location: "TEST-SCAN-A" });
    expect(await placed()).toEqual({ "TEST-SCAN-A": 2 });
  });

  test("importing the master twice updates instead of duplicating, and keeps placements", async () => {
    await adjust(1);
    await put(a);
    const grid = [HEADER, row("TEST-SCAN-A"), row("TEST-SCAN-C")];
    expect(await importLocationMaster({ ...actor, grid })).toMatchObject({ created: 1, updated: 1 });
    expect(await importLocationMaster({ ...actor, grid })).toMatchObject({ created: 0, updated: 2 });
    expect(await prisma.stockLocation.findUniqueOrThrow({ where: { id: a } })).toMatchObject({ name: "TEST-SCAN-A", room: "Test room", kind: "FIXED" });
    expect(await placed()).toEqual({ "TEST-SCAN-A": 1 });
  });
});
