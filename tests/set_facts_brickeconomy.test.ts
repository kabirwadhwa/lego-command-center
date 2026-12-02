import {
  fetchSetFacts,
  fetchUsage,
  baseSetNumber,
  isMinifigNumber,
  mapSet,
  imageUrlFor,
  Fetcher,
  ApiError,
} from "@/services/pricing/setFacts/brickEconomyClient";

/** Shape copied from the official API reference (GET /set/10236-1). */
const EWOK = {
  retired: true,
  set_number: "10236-1",
  name: "Ewok Village",
  theme: "Star Wars",
  subtheme: "Ultimate Collector Series",
  year: 2013,
  pieces_count: 1990,
  minifigs_count: 17,
  availability: "exclusive",
  retail_price_us: 249.99,
  retail_price_eu: 249.99,
  ean: "5702014974777",
  released_date: "2013-09-01",
  retired_date: "2016-11-29",
  current_value_new: 604.61,
  current_value_used: 519.99,
  current_value_used_low: 475,
  current_value_used_high: 623.99,
  forecast_value_new_2_years: 723.35,
  forecast_value_new_5_years: 863.23,
  rolling_growth_12months: 7.23,
  currency: "EUR",
};

function fake(routes: Array<[RegExp, number, unknown]>, calls: string[] = []): Fetcher {
  return async (url) => {
    calls.push(url);
    for (const [re, status, json] of routes) if (re.test(url)) return { ok: status < 400, status, json };
    return { ok: false, status: 404, json: { error: "NotFoundError" } };
  };
}

describe("identifiers", () => {
  it("normalises set and minifig numbers", () => {
    expect(baseSetNumber("10255-1")).toBe("10255");
    expect(baseSetNumber(" LEGO 10255 ")).toBe("10255");
    expect(baseSetNumber("SW0509")).toBe("sw0509");
    expect(isMinifigNumber("sw0509")).toBe(true);
    expect(isMinifigNumber("10255")).toBe(false);
  });
  it("builds image URLs from the number", () => {
    expect(imageUrlFor("10255", "SET")).toBe("https://images.brickset.com/sets/images/10255-1.jpg");
    expect(imageUrlFor("sw0509", "MINIFIG")).toBe("https://img.bricklink.com/ItemImage/MN/0/sw0509.png");
  });
});

describe("mapping the API payload", () => {
  it("fills every required column from the set endpoint", () => {
    const f = mapSet("10236", EWOK);
    expect(f).toMatchObject({
      type: "SET",
      setNumber: "10236-1",
      name: "Ewok Village",
      year: 2013,
      pieces: 1990,
      rrp: 249.99,
      rrpBasis: "RETAIL_PRICE",
      releaseDate: "2013-09-01",
      retirementDate: "2016-11-29",
      status: "RETIRED",
      currentValueNew: 604.61,
      usedValue: 519.99,
      valueBasis: "MARKET_VALUE_NEW",
      annualGrowthPct: 7.23,
      ean: "5702014974777",
      imageUrl: "https://images.brickset.com/sets/images/10236-1.jpg",
    });
    expect(f.growthVsRrpPct).toBeCloseTo(141.85, 2);
    expect(f.resolutionError).toBeNull();
  });

  it("leaves absent nodes null (never 0) for a set still at retail", () => {
    const f = mapSet("99999", { retired: false, set_number: "99999-1", name: "X", retail_price_eu: 50, current_value_new: 50, currency: "EUR" });
    expect(f.status).toBe("RETAIL");
    expect(f.retirementDate).toBeNull();
    expect(f.usedValue).toBeNull();
    expect(f.valueBasis).toBe("RETAIL_PRICE");
    expect(f.growthVsRrpPct).toBe(0);
  });

  it("refuses non-EUR values", () => {
    const f = mapSet("10236", { ...EWOK, currency: "USD" });
    expect(f.currentValueNew).toBeNull();
    expect(f.resolutionError).toMatch(/USD/);
  });

  it("treats promotional sets as free, not €0", () => {
    const f = mapSet("40601", { retired: true, set_number: "40601-1", availability: "promotional", current_value_new: 30, currency: "EUR" });
    expect(f.rrp).toBeNull();
    expect(f.rrpBasis).toBe("FREE_PROMOTIONAL");
    expect(f.growthVsRrpPct).toBeNull();
  });
});

describe("transport", () => {
  it("calls the set endpoint in EUR and the minifig endpoint for fig numbers", async () => {
    const calls: string[] = [];
    const f = fake(
      [
        [/\/set\/10236\?currency=EUR/, 200, { data: EWOK }],
        [/\/minifig\/sw0509\?currency=EUR/, 200, { data: { minifig_number: "sw0509", name: "Luke", current_value_new: 7.27, currency: "EUR" } }],
      ],
      calls
    );
    expect((await fetchSetFacts("10236-1", f)).name).toBe("Ewok Village");
    const fig = await fetchSetFacts("sw0509", f);
    expect(fig.type).toBe("MINIFIG");
    expect(fig.currentValueNew).toBe(7.27);
    expect(calls).toHaveLength(2);
  });

  it("returns facts with an error for an unknown set", async () => {
    const f = await fetchSetFacts("12345", fake([[/set/, 400, { error: "UnknownObject" }]]));
    expect(f.resolutionError).toBe("Not found on BrickEconomy");
  });

  it("throws a typed error when the daily quota is used up", async () => {
    await expect(fetchSetFacts("10236", fake([[/set/, 429, { error: "QuotaExceededError" }]]))).rejects.toMatchObject({
      code: "QUOTA_EXCEEDED",
    });
  });

  it("reads the usage endpoint", async () => {
    const u = await fetchUsage(fake([[/usage/, 200, { data: { quota: 100, used_today: 37, remaining: 63, resets_at: "x" } }]]));
    expect(u).toEqual({ quota: 100, usedToday: 37, remaining: 63, resetsAt: "x" });
  });

  it("without a key the default fetcher refuses rather than calling out", async () => {
    delete process.env.BRICKECONOMY_API_KEY;
    await expect(fetchSetFacts("10236")).rejects.toBeInstanceOf(ApiError);
  });
});
