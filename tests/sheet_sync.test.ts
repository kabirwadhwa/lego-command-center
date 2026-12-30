import { prisma, pool } from "@/lib/prisma";
import { parseNumber, parseDate, normaliseSetNumber, parseLots } from "@/services/sheetSync/parse";
import { putAway } from "@/services/locationService";
import { importSheetSales, runSheetSync, sheetSku } from "@/services/sheetSync/applySync";
import { parseCsv, toCsvUrl, extractSpreadsheetId } from "@/services/sheetSync/sources";

const H = ["LotID", "SetNumber", "SetName", "QtyPurchased", "PurchaseDate", "Supplier", "UnitCost", "VAT_Regime        ", "Invoice", "CapitalRole      ", "Location", "AvailabilityStatus ", "Ownership", "QtySold_LotLine", "QtyRemaining_LotLine", "Notes"];
const SETS = ["77771", "77772", "77773"];
const actor = { actorId: "SYSTEM", actorName: "Sheet test" };

function lots(rows: (string | number | null)[][]) {
  return [H, ...rows];
}

async function qty(set: string, type: "COMPANY" | "PERSONAL") {
  const rows = await prisma.inventoryBalance.findMany({
    where: { productVariant: { sku: sheetSku(set) }, inventoryAccount: { type } },
  });
  return rows.reduce((a, b) => a + b.quantity, 0);
}

describe("parsing helpers", () => {
  test("numbers in EU / US formats", () => {
    expect(parseNumber("124,83")).toBe(124.83);
    expect(parseNumber("1.234,50")).toBe(1234.5);
    expect(parseNumber("$205,00")).toBe(205);
    expect(parseNumber("??")).toBeNull();
    expect(parseNumber("-")).toBeNull();
  });
  test("dates", () => {
    expect(parseDate(46347)?.toISOString().slice(0, 10)).toBe("2026-11-21");
    expect(parseDate("21/11/2026")?.toISOString().slice(0, 10)).toBe("2026-11-21");
    expect(parseDate("Can't find")).toBeNull();
  });
  test("set numbers", () => {
    expect(normaliseSetNumber(10316)).toBe("10316");
    expect(normaliseSetNumber("10316.0")).toBe("10316");
    expect(normaliseSetNumber("sw0158")).toBe("sw0158");
    expect(normaliseSetNumber("N/A")).toBeNull();
    expect(normaliseSetNumber("MOC")).toBeNull();
  });
  test("lots: statuses, fallbacks, issues", () => {
    const { lines, issues } = parseLots(
      lots([
        ["L-1", 77771, "A", 3, 46000, "S", 10, "INVOICE", null, null, null, "DELIVERY", "COMPANY", 0, 3, null],
        ["L-1", 77771, "A", 2, 46000, "S", 10, "INVOICE", null, null, null, "SOLD", "COMPANY", 0, 2, null],
        ["L-2", "N/A", "Bulk bricks", 100, 46000, "S", "0,05", "MARGIN", null, null, null, null, null, 0, null, null],
      ])
    );
    expect(lines[0].qtyRemaining).toBe(0);
    expect(lines[1].qtyRemaining).toBe(0);
    expect(lines[2].qtyRemaining).toBe(100);
    expect(lines[2].remainingComputed).toBe(true);
    expect(lines[2].setKey).toMatch(/^ITEM-L-2-BULK-BRICKS$/);
    expect(issues.some((i) => i.message.includes("SOLD"))).toBe(true);
  });
  test("csv + urls", () => {
    expect(parseCsv('a,"b,c"\n1,"x ""y"""')).toEqual([["a", "b,c"], ["1", 'x "y"']]);
    expect(toCsvUrl("https://docs.google.com/spreadsheets/d/abcdefghijklmnopqrstuv/edit#gid=42")).toBe(
      "https://docs.google.com/spreadsheets/d/abcdefghijklmnopqrstuv/export?format=csv&gid=42"
    );
    expect(extractSpreadsheetId("https://docs.google.com/spreadsheets/d/1AbC_dEfGhIjKlMnOpQrStUv/edit")).toBe("1AbC_dEfGhIjKlMnOpQrStUv");
  });
});

describe("runSheetSync", () => {
  async function clean() {
    const variants = await prisma.productVariant.findMany({ where: { sku: { in: SETS.map(sheetSku) } } });
    const ids = variants.map((v) => v.id);
    await prisma.integrationSync.deleteMany({ where: { id: "stock-pause" } });
    await prisma.purchaseItem.deleteMany({ where: { purchase: { source: "SHEET" } } });
    await prisma.purchase.deleteMany({ where: { source: "SHEET" } });
    await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.inventoryBalance.deleteMany({ where: { productVariantId: { in: ids } } });
  }
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  const base = [
    ["T-1", 77771, "Test set one", 5, 46000, "Supp", 20, "INVOICE", null, "ENGINE", "Shelf T1", "AVAILABLE", "COMPANY", 1, 4, null],
    ["T-1", 77772, "Test set two", 2, 46000, "Supp", 30, "INVOICE", null, null, null, "AVAILABLE", "PRIVATE", 0, 2, null],
    ["T-2", 77773, "Test set three", 3, 46001, "Supp", 40, "MARGIN", null, null, null, "DELIVERY", "COMPANY", 0, 3, null],
  ];

  test("a file with only sales refreshes the sales and leaves lots and stock alone", async () => {
    const SH = ["SaleID", "SaleDate", "Channel", "OrderRef", "SetNumber", "LotID", "QtySold", "UnitSalePrice", "UnitCost"];
    const sale = (order: number, set: number) => ["2026-CW-Q2", "2026-04-15", "Catawiki - Q2 2026", order, set, null, 1, 50, 20];
    const sales = [SH, sale(46288121, 77771), sale(46288121, 77772), sale(46334583, 77771)];
    const sheetSales = () =>
      prisma.sale.findMany({ where: { externalOrderId: { startsWith: "SHEET:" } }, select: { externalOrderId: true, items: { select: { quantity: true } } }, orderBy: { externalOrderId: "asc" } });
    await runSheetSync({ lots: lots(base), sales, source: "test", zeroMissing: false, ...actor });
    const full = await sheetSales();
    expect(full.map((s) => s.items.length)).toEqual([2, 1]);
    const stock = [await qty("77771", "COMPANY"), await qty("77772", "PERSONAL")];
    expect(await importSheetSales({ sales, source: "test", ...actor })).toMatchObject({ sales: 2, lines: 3 });
    expect(await sheetSales()).toEqual(full);
    expect([await qty("77771", "COMPANY"), await qty("77772", "PERSONAL")]).toEqual(stock);
    expect(await prisma.purchase.count({ where: { source: "SHEET" } })).toBe(2);
    await expect(importSheetSales({ sales: [SH, sale(1, 7777999)], source: "test", ...actor })).rejects.toThrow("Not in the inventory yet");
    expect(await sheetSales()).toEqual(full);
    await prisma.saleItem.deleteMany({ where: { sale: { externalOrderId: { startsWith: "SHEET:" } } } });
    await prisma.sale.deleteMany({ where: { externalOrderId: { startsWith: "SHEET:" } } });
  });

  test("mirrors stock per owner, pending deliveries, idempotent", async () => {
    const s = await runSheetSync({ lots: lots(base), source: "test", zeroMissing: false, ...actor });
    expect(s.lotLines).toBe(3);
    expect(await qty("77771", "COMPANY")).toBe(4);
    expect(await qty("77772", "PERSONAL")).toBe(2);
    expect(await qty("77772", "COMPANY")).toBe(0);
    expect(await qty("77773", "COMPANY")).toBe(0);
    const pending = await prisma.purchase.findFirstOrThrow({ where: { externalRef: "T-2" }, include: { items: true } });
    expect(pending.status).toBe("PENDING");
    expect(pending.items[0].receivedQuantity).toBe(0);
    const v = await prisma.productVariant.findUniqueOrThrow({ where: { sku: sheetSku("77771") } });
    expect(v.storageLocation).toBe("Shelf T1");
    const b = await prisma.inventoryBalance.findFirstOrThrow({ where: { productVariantId: v.id, quantity: { gt: 0 } } });
    expect(Number(b.averageCost)).toBeCloseTo(20);

    const again = await runSheetSync({ lots: lots(base), source: "test", zeroMissing: false, ...actor });
    expect(again.balancesChanged).toBe(0);
    expect(await prisma.purchase.count({ where: { source: "SHEET", externalRef: { in: ["T-1", "T-2"] } } })).toBe(2);
  });

  test("delivery arrives in the sheet → stock appears; sold out → stock goes to 0", async () => {
    await runSheetSync({ lots: lots(base), source: "test", zeroMissing: false, ...actor });
    const arrived = base.map((r) => (r[0] === "T-2" ? [...r.slice(0, 11), "AVAILABLE", ...r.slice(12)] : r));
    await runSheetSync({ lots: lots(arrived), source: "test", zeroMissing: false, ...actor });
    expect(await qty("77773", "COMPANY")).toBe(3);

    const soldOut = arrived.map((r) => (r[1] === 77771 ? [...r.slice(0, 11), "SOLD", ...r.slice(12)] : r));
    await runSheetSync({ lots: lots(soldOut), source: "test", zeroMissing: false, ...actor });
    expect(await qty("77771", "COMPANY")).toBe(0);
    const ledger = await prisma.inventoryTransaction.findMany({ where: { productVariant: { sku: sheetSku("77771") } } });
    expect(ledger.reduce((a, t) => a + t.quantity, 0)).toBe(0);
  });

  test("a location scanned in the tool wins over the sheet, and sold-out items leave it", async () => {
    await runSheetSync({ lots: lots(base), source: "test", zeroMissing: false, ...actor });
    const v = await prisma.productVariant.findUniqueOrThrow({ where: { sku: sheetSku("77771") } });
    const loc = await prisma.stockLocation.upsert({ where: { name: "Shelf T2" }, update: {}, create: { name: "Shelf T2" } });
    await putAway({ ...actor, productVariantId: v.id, locationId: loc.id, quantity: 4 });

    await runSheetSync({ lots: lots(base), source: "test", zeroMissing: false, ...actor });
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: v.id } })).storageLocation).toBe("Shelf T2");

    const soldOut = base.map((r) => (r[1] === 77771 ? [...r.slice(0, 11), "SOLD", ...r.slice(12)] : r));
    await runSheetSync({ lots: lots(soldOut), source: "test", zeroMissing: false, ...actor });
    expect(await prisma.stockPlacement.count({ where: { productVariantId: v.id } })).toBe(0);
    await prisma.stockLocation.delete({ where: { id: loc.id } });
  });
});
