import { judgePage } from "@/services/scouting/pageVerify";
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
  it("takes the lowest of the agreeing sources", () => {
    const r = pickReference({ brickEconomyNew: 600, brickLinkSoldNew: 580, ourAvgSale: 900 });
    expect(r).toEqual({ price: 580, basis: "BrickLink 6-month sold average (new)", agreeing: 2 });
    expect(pickReference({ brickEconomyNew: null, brickLinkSoldNew: null, ourAvgSale: 90 }).basis).toBe("Our average sale price");
  });
  it("BUY under max buy price, with quantity from velocity", () => {
    const ref = pickReference({ brickEconomyNew: 600, brickLinkSoldNew: 610, ourAvgSale: null });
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
    const o = { currency: "EUR", priceFrom: "PAGE" as const, exactMatch: true, quantityAvailable: null };
    expect(evaluateOffer({ ...o, askPrice: 90 }, ref, ctx).verdict).toBe("MAYBE");
    expect(evaluateOffer({ ...o, askPrice: 99 }, ref, ctx).verdict).toBe("PASS");
    // a sold-out offer is never a buy, however cheap
    expect(evaluateOffer({ ...o, askPrice: 50, availability: "OUT_OF_STOCK" }, ref, ctx).verdict).toBe("PASS");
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

describe("web scan: every price proven on the live page (mocked network)", () => {
  const env = process.env.BRAVE_SEARCH_API_KEY;
  afterAll(() => {
    if (env === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = env;
  });

  const ld = (o: object) => `<html><head><title>t</title><script type="application/ld+json">${JSON.stringify(o)}</script></head><body>x</body></html>`;
  const pages: Record<string, { status: number; body: string }> = {
    // real shop page, set confirmed by name, in stock
    "https://www.dreamland.be/lego-icons-de-endurance-10335": {
      status: 200,
      body: ld({ "@context": "https://schema.org", "@graph": [{ "@type": "Product", name: "LEGO Icons De Endurance - 10335", sku: "5702017583", offers: { "@type": "Offer", price: "269.99", priceCurrency: "EUR", availability: "https://schema.org/InStock" } }] }),
    },
    // shop that blocks servers
    "https://www.bol.com/nl/p/lego-10335/123": { status: 403, body: "denied" },
    // page whose structured data is ANOTHER set (search engine was wrong)
    "https://shop.example/the-endurance-lego-10335": {
      status: 200,
      body: ld({ "@type": "Product", name: "Sagrada Família LEGO 21065-1", offers: { price: "799.99", priceCurrency: "EUR", availability: "InStock" } }),
    },
    // product removed
    "https://gone.example/10335": { status: 404, body: "" },
    // placeholder price 0
    "https://zero.example/lego-10335": { status: 200, body: ld({ "@type": "Product", name: "LEGO 10335 Endurance", offers: { price: 0, priceCurrency: "EUR" } }) },
    // sold out: kept, but marked
    "https://sold.example/lego-10335": {
      status: 200,
      body: ld({ "@type": "Product", name: "LEGO 10335 Endurance", offers: { price: "279.99", priceCurrency: "EUR", availability: "http://schema.org/OutOfStock" } }),
    },
  };

  it("shows only prices read from the page itself; everything else is listed with a reason", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const fetcher = (async (url: string) => {
      if (url.startsWith("https://api.search.brave.com")) {
        return new Response(
          JSON.stringify({
            web: {
              results: [
                ...Object.keys(pages).map((u) => ({ url: u, title: "LEGO 10335", description: "€ 1,00" })),
                { url: "https://www.marktplaats.nl/q/lego+10335/", title: "lego 10335", description: "€ 1" },
                { url: "https://www.brickeconomy.com/set/10335-1", title: "10335 value", description: "€ 300" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      const p = pages[url];
      return new Response(p?.body ?? "", { status: p?.status ?? 404 });
    }) as unknown as typeof fetch;

    const r = await scanWeb("10335", "The Endurance", { countries: ["BE"], fetcher, minPrice: 80, maxPrice: 900 });
    expect(r.offers.map((o) => [o.host, o.askPrice, o.availability, o.priceFrom])).toEqual([
      ["dreamland.be", 269.99, "IN_STOCK", "PAGE"],
      ["sold.example", 279.99, "OUT_OF_STOCK", "PAGE"],
    ]);
    const why = Object.fromEntries(r.unverified.map((u) => [u.host, u.status]));
    expect(why).toEqual({ "bol.com": "BLOCKED", "shop.example": "REJECTED", "gone.example": "REJECTED", "zero.example": "REJECTED", "lego.com": "REJECTED" });
    expect(r.pagesChecked).toBe(7); // the search listing and the price site were never treated as shops
  });

  it("blocked shops are re-loaded through the unblocker and proven with the same rules", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    process.env.SCRAPER_API_KEY = "bd-key";
    process.env.SCRAPER_ZONE = "my_zone";
    const unlockerCalls: { auth: string; body: Record<string, string> }[] = [];
    const bolPage = ld({ "@type": "Product", name: "LEGO Icons 10335 The Endurance", offers: { price: "249,99", priceCurrency: "EUR", availability: "InStock" } });
    const fetcher = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("https://api.search.brave.com"))
        return new Response(
          JSON.stringify({ web: { results: [{ url: "https://www.bol.com/nl/p/lego-10335/123", title: "x" }, { url: "https://www.lego.com/nl-be/product/10335", title: "y" }] } }),
          { status: 200 }
        );
      if (url === "https://api.brightdata.com/request") {
        const body = JSON.parse(String(init?.body));
        unlockerCalls.push({ auth: String((init?.headers as Record<string, string>).Authorization), body });
        if (body.url.includes("bol.com")) return new Response(bolPage, { status: 200 });
        return new Response("zone not found", { status: 400 });
      }
      return new Response("denied", { status: 403 });
    }) as unknown as typeof fetch;
    try {
      const r = await scanWeb("10335", "The Endurance", { countries: ["BE"], fetcher, minPrice: 80, maxPrice: 900 });
      expect(r.offers.map((o) => [o.host, o.askPrice])).toEqual([["bol.com", 249.99]]);
      expect(r.offers[0].evidence).toMatch(/via unblocker/);
      expect(r.unlockerUsed).toBe(1); // successful loads only (failed ones are not billed)
      expect(r.unverified[0]).toMatchObject({ host: "lego.com", status: "BLOCKED" });
      expect(r.unverified[0].reason).toMatch(/unblocker failed \(Bright Data HTTP 400/);
      expect(unlockerCalls[0].auth).toBe("Bearer bd-key");
      expect(unlockerCalls[0].body).toMatchObject({ zone: "my_zone", format: "raw", country: "be" });

      // cost guard: no paid loads beyond the per-search cap
      process.env.SCRAPER_MAX_PER_SCAN = "0";
      unlockerCalls.length = 0;
      const capped = await scanWeb("10335", "The Endurance", { countries: ["BE"], fetcher, minPrice: 80, maxPrice: 900 });
      expect(unlockerCalls).toHaveLength(0);
      expect(capped.unverified.every((u) => /limit for this search/.test(u.reason))).toBe(true);
    } finally {
      delete process.env.SCRAPER_API_KEY;
      delete process.env.SCRAPER_ZONE;
      delete process.env.SCRAPER_MAX_PER_SCAN;
    }
  });

  it("EAN mismatch rejects a page even when the name looks right", () => {
    const html = ld({ "@type": "Product", name: "LEGO 10335", gtin13: "5702017999999", offers: { price: "250", priceCurrency: "EUR" } });
    expect(judgePage(html, "10335", { ean: "5702017583808" }).status).toBe("REJECTED");
    expect(judgePage(html.replace("5702017999999", "5702017583808"), "10335", { ean: "5702017583808" }).status).toBe("VERIFIED");
  });
});
