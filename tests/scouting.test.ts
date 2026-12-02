import {
  parseEuroPrice,
  mentionsSet,
  pickReference,
  evaluateOffer,
  suggestQuantity,
} from "@/services/scouting/evaluate";
import { scanWeb } from "@/services/scouting/sources";

describe("price + match parsing", () => {
  it("reads euro prices in EU and EN formats", () => {
    expect(parseEuroPrice("Nu € 1.299,99 incl. btw")).toBe(1299.99);
    expect(parseEuroPrice("Prijs 49,99 €")).toBe(49.99);
    expect(parseEuroPrice("EUR 649.99")).toBe(649.99);
    expect(parseEuroPrice("€680")).toBe(680);
    expect(parseEuroPrice("no price here")).toBeNull();
  });
  it("matches set numbers as whole tokens", () => {
    expect(mentionsSet("LEGO Titanic 10294 kopen", "10294-1")).toBe(true);
    expect(mentionsSet("LEGO 102945", "10294")).toBe(false);
  });
});

describe("evaluation", () => {
  const ctx = { stock: 1, inbound: 0, sold90d: 9 };
  it("takes BrickEconomy first and counts agreeing sources", () => {
    const r = pickReference({ brickEconomyNew: 600, brickLinkSoldNew: 580, ourAvgSale: 900 });
    expect(r).toEqual({ price: 600, basis: "BrickEconomy value (new)", agreeing: 2 });
    expect(pickReference({ brickEconomyNew: null, brickLinkSoldNew: null, ourAvgSale: 90 }).basis).toBe("Our average sale price");
  });
  it("BUY under max buy price, with quantity from velocity", () => {
    const ref = pickReference({ brickEconomyNew: 600, brickLinkSoldNew: 590, ourAvgSale: null });
    const e = evaluateOffer({ askPrice: 400, currency: "EUR", priceFrom: "LISTING", exactMatch: true, quantityAvailable: 10 }, ref, ctx);
    // Shopify: 600 * (1 - 0.029) - 0.30 = 582.30 net; max buy = 582.30 - 120 = 462.30
    expect(e.netResale).toBe(582.3);
    expect(e.maxBuyPrice).toBe(462.3);
    expect(e.verdict).toBe("BUY");
    expect(e.confidence).toBe("HIGH");
    expect(e.suggestedQty).toBe(8); // 3/month * 3 months - 1 in stock
    expect(e.maxBudget).toBe(3200);
    expect(e.discountPct).toBeCloseTo(33.3, 1);
  });
  it("MAYBE when profitable but below target margin; PASS when not", () => {
    const ref = pickReference({ brickEconomyNew: 100, brickLinkSoldNew: null, ourAvgSale: null });
    const o = { currency: "EUR", priceFrom: "SNIPPET" as const, exactMatch: false, quantityAvailable: null };
    expect(evaluateOffer({ ...o, askPrice: 90 }, ref, ctx).verdict).toBe("MAYBE");
    expect(evaluateOffer({ ...o, askPrice: 99 }, ref, ctx).verdict).toBe("PASS");
    expect(evaluateOffer({ ...o, askPrice: 50 }, ref, ctx).confidence).toBe("LOW");
  });
  it("never compares non-EUR prices", () => {
    const ref = pickReference({ brickEconomyNew: 100, brickLinkSoldNew: null, ourAvgSale: null });
    expect(evaluateOffer({ askPrice: 10, currency: "USD", priceFrom: "LISTING", exactMatch: true, quantityAvailable: 1 }, ref, ctx).verdict).toBe("PASS");
  });
  it("quantity: 1 test unit without history, capped by availability", () => {
    expect(suggestQuantity({ stock: 0, inbound: 0, sold90d: 0 }, null).qty).toBe(1);
    expect(suggestQuantity({ stock: 2, inbound: 0, sold90d: 0 }, null).qty).toBe(0);
    expect(suggestQuantity({ stock: 0, inbound: 0, sold90d: 30 }, 4).qty).toBe(4);
  });
});

describe("web scan (Brave, mocked)", () => {
  const env = process.env.BRAVE_SEARCH_API_KEY;
  afterAll(() => {
    if (env === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = env;
  });
  it("keeps shop results with the set number and a price, drops price sites", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      return new Response(
        JSON.stringify({
          web: {
            results: [
              { url: "https://www.bol.com/nl/p/lego-10294/123", title: "LEGO Icons 10294 Titanic", description: "Nu voor € 599,99" },
              { url: "https://www.brickeconomy.com/set/10294-1", title: "10294 Titanic value", description: "€ 700,00" },
              { url: "https://shop.example/other", title: "LEGO 42115", description: "€ 300,00" },
              { url: "https://www.dreamland.be/lego-titanic", title: "LEGO Titanic", description: "Set 10294 — 629,99 €", extra_snippets: ["gratis levering"] },
            ],
          },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const r = await scanWeb("10294", "Titanic", { countries: ["BE"], fetcher });
    expect(calls[0]).toContain("country=BE");
    expect(r.offers.map((o) => [o.host, o.askPrice, o.exactMatch])).toEqual([
      ["bol.com", 599.99, true],
      ["dreamland.be", 629.99, false],
    ]);
  });
});
