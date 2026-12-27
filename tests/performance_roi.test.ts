import { CapitalLine, CostLot, costOf, summariseCapital } from "@/services/performance/lotCosts";
import prisma, { pool } from "@/lib/prisma";
import { PerfSale, loadSales, moneyByMonth, noMoney, roi, saleFigures, summarise } from "@/services/performance/salesPerformance";

const d = (s: string) => new Date(s);
const item = { productId: "p", setNumber: "1", name: "x", quantity: 1, revenue: 121, unitCost: 60 as number | null };
const sale: PerfSale = { channel: "SHOPIFY", date: d("2026-10-10"), gross: 121, shippingCharged: 0, shippingCost: 0, discount: 0, fees: null, net: null, complete: true, items: [item] };

describe("profit and ROI", () => {
  it("takes VAT off the whole price of a set bought on an invoice", () => {
    const f = saleFigures(sale);
    expect(f.vat).toBeCloseTo(21);
    expect(f.profit).toBeCloseTo(40);
    expect(roi(summarise([sale]).total)).toBeCloseTo(40 / 60);
  });

  it("takes VAT off the difference only under the margin scheme, and never below zero", () => {
    expect(saleFigures({ ...sale, items: [{ ...item, unitCost: 60.5, marginShare: 1 }] }).vat).toBeCloseTo(10.5);
    expect(saleFigures({ ...sale, items: [{ ...item, unitCost: 200, marginShare: 1 }] }).vat).toBe(0);
    expect(saleFigures({ ...sale, items: [{ ...item, personal: true }] }).vat).toBe(0);
  });

  it("takes refunds off and drops sales that brought in nothing", () => {
    expect(saleFigures({ ...sale, refunded: 60.5 })).toMatchObject({ value: 60.5 });
    expect(noMoney({ ...sale, refunded: 121 }, null)).toBe(true);
    expect(noMoney({ ...sale, refunded: 60 }, null)).toBe(false);
    expect(noMoney(sale, "Shopify #1 · VOIDED · UNFULFILLED")).toBe(true);
    expect(noMoney(sale, "Shopify #1 · PAID · FULFILLED")).toBe(false);
  });

  it("keeps sales without a known cost out of profit and ROI", () => {
    const t = summarise([sale, { ...sale, items: [{ ...item, unitCost: null }] }]).total;
    expect(t.value).toBe(242);
    expect(t.cost).toBe(60);
    expect(t.profit).toBeCloseTo(40);
  });

  it("splits a bundle so that its sets add up to the sale", () => {
    const s = summarise([{ ...sale, items: [{ ...item, revenue: 100, unitCost: 30 }, { ...item, productId: "q", revenue: 21, unitCost: 10, marginShare: 1 }] }]);
    expect(s.products.reduce((a, p) => a + p.profit!, 0)).toBeCloseTo(s.total.profit);
    expect(s.products.reduce((a, p) => a + p.cost!, 0)).toBeCloseTo(s.total.cost);
  });
});

describe("what was paid", () => {
  const lots: CostLot[] = [
    { date: d("2026-01-01"), quantity: 1, unitCost: 40, margin: true },
    { date: d("2026-02-01"), quantity: 3, unitCost: 60, margin: false },
    { date: d("2026-11-01"), quantity: 5, unitCost: 90, margin: true },
  ];
  it("finds a cost for a sale without one, and the VAT scheme of its lots", () => {
    expect(costOf(lots, d("2026-03-01"), null)).toEqual({ unitCost: 55, marginShare: 40 / 220 });
    expect(costOf(lots, d("2026-03-01"), 40)).toEqual({ unitCost: 40, marginShare: 1 });
    expect(costOf([], d("2026-03-01"), null)).toEqual({ unitCost: null, marginShare: 0 });
  });

  it("adds up purchases, and leaves out a box price typed per piece", () => {
    const line: CapitalLine = { date: d("2026-05-01"), dated: true, ref: "L", setNumber: "1", name: "x", quantity: 2, waiting: 0, remaining: 1, unitCost: 50 };
    const c = summariseCapital(
      {
        lines: [line, { ...line, date: d("2025-05-01"), waiting: 1 }, { ...line, dated: false }, { ...line, quantity: 500, waiting: 500, unitCost: 300 }],
        extra: [{ date: d("2026-06-01"), cost: 7 }],
      },
      d("2026-01-01")
    );
    expect(c).toMatchObject({ paid: 307, paidInPeriod: 107, undated: 100, onTheWay: 50 });
    expect(c.boxPrices).toHaveLength(1);
    expect(moneyByMonth([sale], c.dated).at(-1)).toEqual({ month: "2026-10", values: { IN: 121 } });
  });
});

describe("sales from the database", () => {
  const SET = "996601";
  const clean = async () => {
    await prisma.saleItem.deleteMany({ where: { sale: { externalOrderId: { startsWith: "ROI-" } } } });
    await prisma.sale.deleteMany({ where: { externalOrderId: { startsWith: "ROI-" } } });
    await prisma.purchaseItem.deleteMany({ where: { purchase: { externalRef: "ROI-LOT" } } });
    await prisma.purchase.deleteMany({ where: { externalRef: "ROI-LOT" } });
    await prisma.productVariant.deleteMany({ where: { product: { setNumber: SET } } });
    await prisma.product.deleteMany({ where: { setNumber: SET } });
  };
  beforeAll(clean);
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  it("gives Shopify and bol sales the cost of their lots, but not a Catawiki sale left without one", async () => {
    const product = await prisma.product.create({ data: { setNumber: SET, name: "ROI test", theme: "Test", variants: { create: { sku: `LGO-${SET}` } } }, include: { variants: true } });
    const productVariantId = product.variants[0].id;
    const account = await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "COMPANY" } });
    await prisma.purchase.create({
      data: {
        supplier: "Test", externalRef: "ROI-LOT", source: "SHEET", purchaseDate: d("2099-01-01"), totalCost: 120,
        items: { create: { productVariantId, inventoryAccountId: account.id, quantity: 2, unitCost: 60, vatRegime: "MARGIN" } },
      },
    });
    const add = (marketplaceId: "SHOPIFY" | "BOL" | "CATAWIKI", n: number, notes: string) =>
      prisma.sale.create({
        data: {
          marketplaceId, externalOrderId: `ROI-${n}`, saleDate: d("2099-02-01"), grossRevenue: 121, notes,
          items: { create: { productVariantId, inventoryAccountId: account.id, quantity: 1, unitSalePrice: 121, lineRevenue: 121 } },
        },
      });
    await add("SHOPIFY", 1, "Shopify #1 · PARTIALLY_REFUNDED · FULFILLED · refunded €21.00");
    await add("SHOPIFY", 2, "Shopify #2 · REFUNDED · FULFILLED · refunded €121.00");
    await add("BOL", 3, "bol 3 · SHIPPED");
    await add("CATAWIKI", 4, "Catawiki order 4 · DELIVERED");
    const sales = await loadSales({ from: d("2099-01-15") });
    expect(sales.map((s) => [s.channel, saleFigures(s).value, s.items[0].unitCost, s.items[0].marginShare]).sort()).toEqual([
      ["BOL", 121, 60, 1],
      ["CATAWIKI", 121, null, 0],
      ["SHOPIFY", 100, 60, 1],
    ]);
  });
});
