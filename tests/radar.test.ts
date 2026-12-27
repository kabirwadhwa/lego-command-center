/**
 * Radar (auto-scouting): scoring, tiers, change detection, alerts, gone detection,
 * budgets and the lock. Network sources are mocked; the database is real.
 */
const bl = { offers: [] as unknown[], error: null as string | null, complete: true };
const ads = { offers: [] as unknown[], sites: [] as unknown[] };
const blOffer = (seller: string, price: number) => ({
  source: "BRICKLINK", seller, host: "bricklink.com", country: "NL", url: `https://store.bricklink.com/${seller}?itemID=1`, title: "Radar set",
  askPrice: price, currency: "EUR", quantityAvailable: 2, condition: "NEW", priceFrom: "LISTING", exactMatch: true,
  availability: "IN_STOCK", evidence: "BrickLink lot", checkedAt: "2026-12-02T10:00:00.000Z", aiStatus: null,
});
jest.mock("@/services/scouting/sources", () => ({
  scanBrickLink: jest.fn(async () => ({ offers: bl.offers, soldNewAvg: 600, soldNewUnits: 40, storesWithStock: 2, skippedNonEur: 0, complete: bl.complete, seenUpTo: 100, loads: 1, error: bl.error })),
  scanWeb: jest.fn(async () => ({ offers: [], unverified: [], queries: 3, pagesChecked: 0, aiChecked: 0, unlockerUsed: 0, unlockerEnabled: false, error: null })),
}));
jest.mock("@/services/scouting/classifieds", () => ({ scanAds: jest.fn(async () => ({ offers: ads.offers, unverified: [], sites: ads.sites })) }));
jest.mock("@/services/pricing/setFacts/setFactsService", () => ({
  lookupSet: jest.fn(async (input: string) => ({
    setNumber: `${input}-1`, input, name: "Radar set", theme: "Icons", subtheme: null, year: 2023, pieces: 100,
    rrp: 500, rrpBasis: "RETAIL_PRICE", releaseDate: null, retirementDate: "2026-07-31", status: "RETIRED",
    currentValueNew: 600, usedValue: null, valueBasis: "MARKET_VALUE_NEW", growthVsRrpPct: 20, annualGrowthPct: null,
    twelveMonthOutlookPct: null, sourceUrl: null, sources: [], resolutionError: null,
  })),
}));

import { prisma, pool } from "@/lib/prisma";
import { scoreSet, assignTiers, themeAllowed, pinSets, rebuildRadar } from "@/services/scouting/radar/universe";
import { radarTick, qualifies, changeKind, getSettings } from "@/services/scouting/radar/radarService";
import { formatOffer } from "@/services/scouting/radar/alerts";

const SET = "88902";

describe("radar — pure rules", () => {
  it("scores recently retired, valuable, selling sets highest and explains why", () => {
    const now = new Date("2026-12-02");
    const hot = scoreSet({ pinned: false, status: "RETIRED", retirementDate: "2026-07-31", rrp: 400, valueNew: 600, forecast2y: 720, sold90d: 6, stock: 1, now });
    const meh = scoreSet({ pinned: false, status: "RETAIL", retirementDate: null, rrp: 100, valueNew: 100, forecast2y: null, sold90d: 0, stock: 0, now });
    expect(hot.score).toBeGreaterThan(70);
    expect(meh.score).toBeLessThan(10);
    expect(hot.notes.join(" ")).toMatch(/retired 4 mo ago \+30/);
    expect(hot.notes.join(" ")).toMatch(/stock 1 < 1 month/);
  });

  it("assigns tiers by rank, pinned always HOT, filtered sets OFF", () => {
    const t = assignTiers(
      [
        { setNumber: "1", score: 90, pinned: false, off: false },
        { setNumber: "2", score: 80, pinned: false, off: false },
        { setNumber: "3", score: 1, pinned: true, off: false },
        { setNumber: "4", score: 70, pinned: false, off: false },
        { setNumber: "5", score: 99, pinned: false, off: true },
      ],
      2,
      1
    );
    expect(Object.fromEntries(t)).toEqual({ "3": "HOT", "1": "HOT", "2": "WARM", "4": "COLD", "5": "OFF" });
  });

  it("theme filters", () => {
    expect(themeAllowed("Icons", "icons, ideas", null)).toBe(true);
    expect(themeAllowed("Duplo", "icons, ideas", null)).toBe(false);
    expect(themeAllowed("Friends", null, "friends")).toBe(false);
    expect(themeAllowed(null, null, null)).toBe(true);
  });

  it("change detection: new, gone-then-back, ≥2% drop only", () => {
    expect(changeKind(null, 100)).toBe("NEW");
    expect(changeKind({ gone: true, lastSeenPrice: 100, alertedPrice: 100 }, 100)).toBe("NEW");
    expect(changeKind({ gone: false, lastSeenPrice: 100, alertedPrice: 100 }, 99)).toBeNull();
    expect(changeKind({ gone: false, lastSeenPrice: 100, alertedPrice: 100 }, 97)).toBe("PRICE_DROP");
  });

  it("alert text carries price, seller, why and link", () => {
    const t = formatOffer({ setNumber: "10326", name: "NHM", seller: "Shop", country: "BE", source: "WEB", askPrice: 240, referencePrice: 320, discountPct: 25, expectedProfit: 40, verdict: "BUY", confidence: "HIGH", url: "https://x", why: "PRICE_DROP", previousPrice: 260 });
    expect(t).toMatch(/BUY · 10326 NHM/);
    expect(t).toMatch(/€240.00 at Shop \(BE\).*price drop from €260.00/);
    expect(t).toMatch(/https:\/\/x/);
  });
});

describe("radar — scanning with the database", () => {
  const fetchSpy = jest.spyOn(global, "fetch");
  const slackPosts: string[] = [];
  let slackDown = false;

  beforeAll(async () => {
    process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.test/x";
    fetchSpy.mockImplementation(async (url, init) => {
      if (String(url).startsWith("https://hooks.slack.test")) {
        if (slackDown) return new Response("down", { status: 500 });
        slackPosts.push(JSON.parse(String(init?.body)).text);
        return new Response("ok", { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    await prisma.radarUsage.deleteMany();
    await prisma.radarSettings.deleteMany();
    await prisma.radarSet.deleteMany({ where: { setNumber: SET } });
    await prisma.scoutItem.deleteMany({ where: { setNumber: SET } });
    await getSettings();
    await prisma.radarSettings.update({ where: { id: "default" }, data: { enabled: true, minDiscountPct: 20, minProfit: 15, dailyFactsCap: 0, lastRebuildAt: new Date() } });
  });
  afterAll(async () => {
    delete process.env.SLACK_WEBHOOK_URL;
    fetchSpy.mockRestore();
    await prisma.scoutItem.deleteMany({ where: { setNumber: SET } });
    await prisma.radarSet.deleteMany({ where: { setNumber: SET } });
    await prisma.radarRun.deleteMany();
    await prisma.radarUsage.deleteMany();
    await prisma.radarSettings.deleteMany();
    await prisma.$disconnect();
    await pool.end();
  });

  it("only offers passing the rules are queued; a BUY alerts once", async () => {
    expect(await pinSets(`${SET}, abc, ${SET}-1`)).toEqual([SET]);
    bl.offers = [blOffer("cheap", 400), blOffer("pricey", 590)];
    const r = await radarTick("SCHEDULE", { onlySet: SET });
    expect(r.status).toBe("OK");
    expect(r.setsScanned).toBe(1);
    expect(r.newOrDropped).toBe(1);
    const items = await prisma.scoutItem.findMany({ where: { setNumber: SET } });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ seller: "cheap", status: "TO_REVIEW", origin: "AUTO", verdict: "BUY", gone: false });
    expect(Number(items[0].lastSeenPrice)).toBe(400);
    expect(items[0].alertedAt).not.toBeNull();
    expect(slackPosts).toHaveLength(1);
    expect(slackPosts[0]).toMatch(/BUY · 88902/);

    const set = await prisma.radarSet.findUniqueOrThrow({ where: { setNumber: SET } });
    expect(set.bestPrice).toBe(400);
    expect(set.nextScanAt!.getTime()).toBeGreaterThan(Date.now() + 5 * 3600 * 1000); // HOT: +6 h
    const usage = await prisma.radarUsage.findFirstOrThrow();
    expect(usage.braveQueries).toBe(3);
    expect(usage.setsScanned).toBe(1);
  });

  it("same price again: no new alert; a real price drop alerts again", async () => {
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(slackPosts).toHaveLength(1);
    bl.offers = [blOffer("cheap", 399)]; // −0.25%: not a drop
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(slackPosts).toHaveLength(1);
    bl.offers = [blOffer("cheap", 370)];
    const r = await radarTick("SCHEDULE", { onlySet: SET });
    expect(r.newOrDropped).toBe(1);
    expect(slackPosts).toHaveLength(2);
    expect(slackPosts[1]).toMatch(/price drop from €400.00/);
  });

  it("a BrickLink lot that disappears is marked gone — but not when BrickLink failed", async () => {
    bl.offers = [];
    bl.error = "BrickLink blocked this server";
    await radarTick("SCHEDULE", { onlySet: SET });
    expect((await prisma.scoutItem.findFirstOrThrow({ where: { setNumber: SET } })).gone).toBe(false);
    bl.error = null;
    const r = await radarTick("SCHEDULE", { onlySet: SET });
    expect(r.goneMarked).toBe(1);
    const it = await prisma.scoutItem.findFirstOrThrow({ where: { setNumber: SET } });
    expect(it.gone).toBe(true);
    expect(it.notes).toMatch(/lot no longer listed/);
    // It comes back: alerted as NEW again.
    bl.offers = [blOffer("cheap", 370)];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(slackPosts).toHaveLength(3);
  });

  it("private ads are followed one by one, and gone only when every ad was read", async () => {
    const ad = (lotId: string, askPrice: number) => ({ ...blOffer("Marktplaats ad", askPrice), source: "ADS", host: "marktplaats.nl", lotId, url: `https://www.marktplaats.nl/v/${lotId}` });
    const site = { site: "Marktplaats", host: "marktplaats.nl", adsRead: 2, offers: 2, noPrice: 0, unlockerUsed: 0, complete: true, error: null };
    const rows = () => prisma.scoutItem.findMany({ where: { setNumber: SET, source: "ADS" }, orderBy: { askPrice: "asc" }, select: { askPrice: true, gone: true } }).then((l) => l.map((i) => [Number(i.askPrice), i.gone]));
    ads.offers = [ad("m1", 350), ad("m2", 360)];
    ads.sites = [site];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(await rows()).toEqual([[350, false], [360, false]]);
    ads.offers = [ad("m2", 360)];
    ads.sites = [{ ...site, complete: false, error: "Marktplaats: HTTP 403" }];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(await rows()).toEqual([[350, false], [360, false]]);
    ads.sites = [site];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(await rows()).toEqual([[350, true], [360, false]]);
    ads.offers = [];
    ads.sites = [];
    await prisma.scoutItem.deleteMany({ where: { setNumber: SET, source: "ADS" } });
  });

  const item = () => prisma.scoutItem.findFirstOrThrow({ where: { setNumber: SET, seller: "cheap" } });

  it("an offer that got too expensive shows today's price and verdict, and alerts when it is a deal again", async () => {
    const before = slackPosts.length;
    bl.offers = [blOffer("cheap", 590)];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(await item()).toMatchObject({ gone: false, verdict: "PASS", suggestedQty: 0 });
    expect(Number((await item()).askPrice)).toBe(590);
    expect(slackPosts).toHaveLength(before);
    bl.offers = [blOffer("cheap", 370)];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect((await item()).verdict).toBe("BUY");
    expect(slackPosts).toHaveLength(before + 1);
  });

  it("an alert that could not be sent goes out with the next run", async () => {
    const before = slackPosts.length;
    slackDown = true;
    bl.offers = [blOffer("cheap", 340)];
    const failed = await radarTick("SCHEDULE", { onlySet: SET });
    expect(failed.alertsSent).toBe(0);
    expect(failed.errors.join()).toMatch(/Slack: HTTP 500/);
    expect((await item()).alertedAt).toBeNull();
    slackDown = false;
    expect((await radarTick("SCHEDULE", { onlySet: SET })).alertsSent).toBe(1);
    expect(slackPosts).toHaveLength(before + 1);
    expect(slackPosts[before]).toMatch(/price drop from €370.00/);
  });

  it("a sold-out offer is marked gone; one BrickLink did not return is not", async () => {
    bl.offers = [];
    bl.complete = false;
    await radarTick("SCHEDULE", { onlySet: SET });
    expect((await item()).gone).toBe(false);
    bl.complete = true;
    bl.offers = [{ ...blOffer("cheap", 340), availability: "OUT_OF_STOCK" }];
    await radarTick("SCHEDULE", { onlySet: SET });
    expect(await item()).toMatchObject({ gone: true, notes: expect.stringMatching(/gone: sold out$/) });
  });

  it("a run cut off by a restart is closed, and a failed scan is tried again within the hour", async () => {
    const dead = await prisma.radarRun.create({ data: { trigger: "SCHEDULE" } });
    bl.error = "BrickLink blocked this server";
    await radarTick("SCHEDULE", { onlySet: SET });
    bl.error = null;
    expect(await prisma.radarRun.findUniqueOrThrow({ where: { id: dead.id } })).toMatchObject({ status: "ERROR", error: expect.stringMatching(/Interrupted/) });
    const set = await prisma.radarSet.findUniqueOrThrow({ where: { setNumber: SET } });
    expect(set.nextScanAt!.getTime()).toBeLessThan(Date.now() + 61 * 60 * 1000);
    expect((await prisma.radarSettings.findUniqueOrThrow({ where: { id: "default" } })).lockUntil).toBeNull();
  });

  it("respects the switch, the lock and the daily budget", async () => {
    await prisma.radarSettings.update({ where: { id: "default" }, data: { enabled: false } });
    expect((await radarTick("SCHEDULE")).status).toBe("SKIPPED");
    expect((await radarTick("MANUAL", { onlySet: SET })).status).toBe("OK"); // manual runs while off

    await prisma.radarSettings.update({ where: { id: "default" }, data: { enabled: true, lockUntil: new Date(Date.now() + 60_000) } });
    const locked = await radarTick("SCHEDULE", { onlySet: SET });
    expect(locked).toMatchObject({ status: "SKIPPED", note: "another radar run is in progress" });

    await prisma.radarSettings.update({ where: { id: "default" }, data: { lockUntil: null, dailyBraveCap: 0 } });
    const r = await radarTick("SCHEDULE", { onlySet: SET });
    expect(r.setsScanned).toBe(1); // BrickLink still scanned (direct, no unblocker in tests)
    expect(r.braveQueries).toBe(0); // web skipped: no Brave budget left
  });

  it("rebuild: catalogue + sales become candidates, pinned stays HOT, theme filter turns sets OFF", async () => {
    const st = await prisma.radarSettings.update({ where: { id: "default" }, data: { hotSize: 5, warmSize: 10, excludeThemes: "zzz-no-such-theme" } });
    const sum = await rebuildRadar(st, async () => false); // no paid BrickEconomy calls
    expect(sum.factsFetched).toBe(0);
    expect(sum.candidates).toBeGreaterThan(0);
    expect(sum.hot).toBeGreaterThanOrEqual(1);
    const pinned = await prisma.radarSet.findUniqueOrThrow({ where: { setNumber: SET } });
    expect(pinned).toMatchObject({ tier: "HOT", pinned: true });
    expect(pinned.sources).toMatch(/PINNED/);
    const products = await prisma.product.count();
    if (products > 0) expect(await prisma.radarSet.count({ where: { sources: { contains: "CATALOG" } } })).toBeGreaterThan(0);
    await prisma.radarSet.deleteMany({ where: { setNumber: { not: SET } } });
  });

  it("qualifies(): sold out, low profit and low confidence never pass", () => {
    const st = { minDiscountPct: 20, minProfit: 15, maxUnitPrice: null, minConfidence: "MEDIUM" };
    const base = { askPrice: 400, availability: "IN_STOCK", evaluation: { verdict: "BUY", discountPct: 30, expectedProfit: 50, confidence: "HIGH" } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = (o: any) => qualifies(o, st);
    expect(q(base)).toBe(true);
    expect(q({ ...base, availability: "OUT_OF_STOCK" })).toBe(false);
    expect(q({ ...base, evaluation: { ...base.evaluation, expectedProfit: 5 } })).toBe(false);
    expect(q({ ...base, evaluation: { ...base.evaluation, confidence: "LOW" } })).toBe(false);
    expect(q({ ...base, evaluation: { ...base.evaluation, verdict: "PASS" } })).toBe(false);
    expect(qualifies(base as never, { ...st, maxUnitPrice: 300 })).toBe(false);
  });
});
