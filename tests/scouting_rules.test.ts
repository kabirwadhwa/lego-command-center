jest.mock("@/services/scouting/sources", () => ({
  scanBrickLink: jest.fn(async () => ({
    offers: [
      { source: "BRICKLINK", seller: "Cheap Bricks", host: "bricklink.com", country: "NL", url: "https://store.bricklink.com/cheap", title: "Titanic", askPrice: 400, currency: "EUR", quantityAvailable: 3, condition: "NEW", priceFrom: "LISTING", exactMatch: true, availability: "IN_STOCK", evidence: "BrickLink lot", checkedAt: "2026-12-02T10:00:00.000Z", aiStatus: null },
      { source: "BRICKLINK", seller: "Pricey", host: "bricklink.com", country: "DE", url: null, title: "Titanic", askPrice: 590, currency: "EUR", quantityAvailable: 1, condition: "NEW", priceFrom: "LISTING", exactMatch: true, availability: "IN_STOCK", evidence: "BrickLink lot", checkedAt: "2026-12-02T10:00:00.000Z", aiStatus: null },
    ],
    soldNewAvg: 610,
    soldNewUnits: 40,
    storesWithStock: 2,
    skippedNonEur: 0,
    error: null,
  })),
  scanWeb: jest.fn(async () => ({ offers: [], unverified: [], queries: 3, pagesChecked: 0, aiChecked: 0, unlockerUsed: 0, unlockerEnabled: false, error: null })),
}));
jest.mock("@/services/scouting/classifieds", () => ({ scanAds: jest.fn(async () => ({ offers: [], unverified: [], sites: [] })) }));
jest.mock("@/services/pricing/setFacts/setFactsService", () => ({
  lookupSet: jest.fn(async () => ({
    setNumber: "88801-1", input: "88801", name: "Rule test set", theme: "Test", subtheme: null, year: 2021, pieces: 100,
    rrp: 500, rrpBasis: "RETAIL_PRICE", releaseDate: null, retirementDate: null, status: "RETIRED",
    currentValueNew: 600, usedValue: null, valueBasis: "MARKET_VALUE_NEW", growthVsRrpPct: 20, annualGrowthPct: null,
    twelveMonthOutlookPct: null, sourceUrl: null, sources: [], resolutionError: null,
  })),
}));

import { prisma, pool } from "@/lib/prisma";
import { runScoutRule, runDueRules } from "@/services/scouting/scoutService";

describe("scouting rules (demo automation)", () => {
  let ruleId = "";
  beforeAll(async () => {
    const r = await prisma.scoutRule.create({
      data: { name: "test rule", active: true, setNumbers: "88801", minDiscountPct: 20, minConfidence: "MEDIUM", intervalHours: 3 },
    });
    ruleId = r.id;
  });
  afterAll(async () => {
    await prisma.scoutItem.deleteMany({ where: { setNumber: "88801" } });
    await prisma.scoutRule.deleteMany({ where: { id: ruleId } });
    await prisma.$disconnect();
    await pool.end();
  });

  it("puts only qualifying offers in To review, never twice", async () => {
    const rule = await prisma.scoutRule.findUniqueOrThrow({ where: { id: ruleId } });
    const s = await runScoutRule(rule, "MANUAL");
    expect(s.offersSeen).toBe(2);
    expect(s.qualifying).toBe(1);
    expect(s.itemsCreated).toBe(1);
    const items = await prisma.scoutItem.findMany({ where: { setNumber: "88801" } });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: "TO_REVIEW", origin: "AUTO", seller: "Cheap Bricks", verdict: "BUY" });

    const again = await runScoutRule(rule, "MANUAL");
    expect(again.itemsCreated).toBe(0);
    const runs = await prisma.scoutRun.count({ where: { ruleId } });
    expect(runs).toBe(2);
  });

  it("scheduler only runs rules whose interval elapsed", async () => {
    expect((await runDueRules()).length).toBe(0); // just ran
    await prisma.scoutRule.update({ where: { id: ruleId }, data: { lastRunAt: new Date(Date.now() - 4 * 3600 * 1000) } });
    expect((await runDueRules()).length).toBe(1);
  });
});
