/**
 * Regressions from the live test of 27 Dec 2026 (7 sets, 235 shop pages): each
 * page below is a cut-down copy of the structure that made the scouter reject a
 * good offer, misread it, or take something else for the set.
 */
import { judgePage, verifyPage, fetchViaUnlocker } from "@/services/scouting/pageVerify";
import { isAccessory, isBundle, isRental, lotWarnings } from "@/services/scouting/listingText";
import { evaluateOffer, pickReference } from "@/services/scouting/evaluate";
import { scanBrickLink, scanWeb, shopCountry, isShopHost, BrickLinkFacts } from "@/services/scouting/sources";
import { chunkMessage, pushText } from "@/services/scouting/radar/alerts";
import { BrickLinkDirectClient } from "@/services/bricklink/bricklinkDirectClient";

const ENV = ["SCRAPER_API_KEY", "BRAVE_SEARCH_API_KEY", "ANTHROPIC_API_KEY"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => ENV.forEach((k) => ((saved[k] = process.env[k]), delete process.env[k])));
afterEach(() => ENV.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

const FILLER = "LEGO shop. Gratis verzending vanaf 50 euro. Klantenservice en retourneren. ".repeat(10);
const page = (o: { title?: string; ld?: object | string; body?: string; head?: string }) =>
  `<html><head><title>${o.title ?? "Shop"}</title>${o.head ?? ""}${o.ld ? `<script type="application/ld+json">${typeof o.ld === "string" ? o.ld : JSON.stringify(o.ld)}</script>` : ""}</head><body>${o.body ?? ""}${FILLER}</body></html>`;
const product = (name: string, offers: object, extra: object = {}) => ({ "@context": "https://schema.org", "@type": "Product", name, offers, ...extra });
const EUR = (price: unknown, availability = "https://schema.org/InStock") => ({ "@type": "Offer", price, priceCurrency: "EUR", availability });

describe("shop pages that were wrongly rejected or misread", () => {
  it("accepts a US barcode (UPC) next to our European EAN, but not another European one", () => {
    const html = (gtin: string) => page({ ld: product("LEGO 77092 Great Deku Tree", EUR("249.99"), { gtin13: gtin }) });
    expect(judgePage(html("673419391719"), "77092", { ean: "5702017593982" }).status).toBe("VERIFIED");
    expect(judgePage(html("5702017000001"), "77092", { ean: "5702017593982" })).toMatchObject({ status: "REJECTED", reason: expect.stringMatching(/barcode/) });
  });

  it("LEGO.com: the set number is only in the page title", () => {
    const html = page({ title: "De Endurance 10335 | LEGO® Icons", ld: product("De Endurance", EUR("269.99", "https://schema.org/OutOfStock"), { sku: "6470467" }) });
    expect(judgePage(html, "10335")).toMatchObject({ status: "VERIFIED", matchedOn: "page title", product: { price: 269.99, availability: "OUT_OF_STOCK" } });
    // Several products on the page: the title does not say which one is meant.
    const many = page({ title: "LEGO 10335 en meer", ld: [product("De Endurance", EUR(1)), product("Titanic", EUR(2))] });
    expect(judgePage(many, "10335").status).toBe("REJECTED");
  });

  it("reads stock beside the product, not from related products or menu filters", () => {
    const ld = product("LEGO 40499 Santa's Sleigh", EUR("46.99"));
    const related = `<h1>LEGO 40499</h1><p>Op voorraad</p>${"<p>Beschrijving van de set met veel details.</p>".repeat(60)}<div>Andere set: uitverkocht</div>`;
    expect(judgePage(page({ ld, body: related }), "40499").product?.availability).toBe("IN_STOCK");
    const facets = `<h1>LEGO 40499</h1><p>Niet leverbaar (373)</p>`;
    expect(judgePage(page({ ld, body: facets }), "40499").product?.availability).toBe("IN_STOCK");
    const stale = `<h1>LEGO 40499</h1><p>Dit product is uitverkocht</p>`;
    expect(judgePage(page({ ld, body: stale }), "40499").product?.availability).toBe("UNKNOWN");
  });

  it("takes stock from the page text when the data does not state it", () => {
    const ld = product("LEGO 40499", { price: "46.99", priceCurrency: "EUR" });
    const at = (text: string) => judgePage(page({ ld, body: `<h1>LEGO 40499</h1><p>${text}</p>` }), "40499").product?.availability;
    expect(at("Noch 5 Stück auf Lager")).toBe("IN_STOCK");
    expect(at("Sofort verfügbar")).toBe("IN_STOCK");
    expect(at("Nicht mehr auf Lager")).toBe("OUT_OF_STOCK");
    expect(at("Niet op voorraad")).toBe("OUT_OF_STOCK");
    expect(at("Mooi cadeau")).toBe("UNKNOWN");
  });

  it("reads WooCommerce data: priceSpecification lists, and pages with the price only in the HTML", () => {
    const spec = product("LEGO 10294 Titanic", {
      "@type": "Offer",
      availability: "https://schema.org/InStock",
      priceSpecification: [
        { "@type": "UnitPriceSpecification", priceType: "https://schema.org/ListPrice", price: "749.99", priceCurrency: "EUR" },
        { "@type": "UnitPriceSpecification", price: "679.99", priceCurrency: "EUR" },
      ],
    });
    expect(judgePage(page({ ld: spec }), "10294").product).toMatchObject({ price: 679.99, availability: "IN_STOCK" });
    const html = (stock: string, price: string) =>
      `<html><head><title>Shop</title></head><body class="product-template-default single single-product"><h1 class="product_title">LEGO 75192 Millennium Falcon</h1><p class="price">${price}</p><p class="stock ${stock}">x</p>${FILLER}</body></html>`;
    const amount = (v: string) => `<span class="amount"><bdi>${v}&nbsp;<span>&euro;</span></bdi></span>`;
    expect(judgePage(html("in-stock", `<del>${amount("849,99")}</del> <ins>${amount("724,99")}</ins>`), "75192")).toMatchObject({
      status: "VERIFIED",
      product: { price: 724.99, availability: "IN_STOCK", source: "SHOP HTML" },
    });
    expect(judgePage(html("out-of-stock", amount("724,99")), "75192").product?.availability).toBe("OUT_OF_STOCK");
    expect(judgePage(html("in-stock", `${amount("10,00")} – ${amount("724,99")}`), "75192").status).toBe("NO_DATA"); // a range is no price
  });

  it("finds products nested in a page description, skips related ones, repairs broken JSON", () => {
    const nested = { "@type": "WebPage", mainEntity: product("LEGO 21350 Jaws", EUR("149.99"), { isRelatedTo: [product("LEGO 21350 Jaws key ring", EUR("4.99"))] }) };
    expect(judgePage(page({ ld: nested }), "21350").product?.price).toBe(149.99);
    const broken = `{"@type":"Product","name":"LEGO 21350 Jaws","description":"line one\nline two","offers":{"price":"149,99","priceCurrency":"EUR",},}`;
    expect(judgePage(page({ ld: broken }), "21350").product?.price).toBe(149.99);
    expect(judgePage(page({ ld: product("LEGO 75192", EUR("1.299")) }), "75192").product?.price).toBe(1299);
  });

  it("reads the delivery cost for Belgium only", () => {
    const rate = (c: string, v: number) => ({ "@type": "OfferShippingDetails", shippingDestination: { addressCountry: c }, shippingRate: { value: v, currency: "EUR" } });
    const html = page({ ld: product("LEGO 21350", { ...EUR(149.99), shippingDetails: [rate("DE", 4.9), rate("BE", 12.5)] }) });
    expect(judgePage(html, "21350", { shipTo: "BE" }).product?.shipping).toBe(12.5);
    expect(judgePage(html, "21350", { shipTo: "LU" }).product?.shipping).toBeNull();
  });
});

describe("things that are not the set", () => {
  it("rejects light kits, display cases, rentals and bundles", () => {
    const j = (name: string, extra = {}, title = "Shop") => judgePage(page({ title, ld: product(name, EUR("39.99"), extra) }), "21350", { setName: "Jaws" });
    expect(j("Light Kit for LEGO® Jaws #21350", { brand: { name: "Light My Bricks" } })).toMatchObject({ status: "REJECTED", reason: expect.stringMatching(/accessory/) });
    expect(j("LEGO 21350 Jaws", {}, "LEGO 21350 Jaws huren")).toMatchObject({ status: "REJECTED", reason: expect.stringMatching(/rental/) });
    expect(j("LEGO 21350 + 10294 pakket")).toMatchObject({ status: "REJECTED", reason: expect.stringMatching(/bundle/) });
    expect(j("LEGO Ideas 21350 Jaws").status).toBe("VERIFIED");
  });

  it("does not take real sets for accessories, rentals or bundles", () => {
    expect(isAccessory(["LEGO 10335 De Endurance"], "The Endurance")).toBe(false);
    expect(isAccessory(["LEGO 40179 Display Frame"], "Display Frame")).toBe(false);
    expect(isAccessory(["LEGO 21335 Motorised Lighthouse"], "Motorised Lighthouse")).toBe(false);
    expect(isAccessory(["LEGO 21060 Himeji Castle verlichtingsset"])).toBe(true);
    expect(isRental("LEGO 10335 kopen", "https://shop.be/lego-10335")).toBe(false);
    expect(isBundle("LEGO Icons 10335 - 3011 delig", "10335")).toBe(false);
  });

  it("a piece count is not a set number", () => {
    expect(judgePage(page({ ld: product("LEGO 10335 Endurance (3011 stukjes)", EUR(269)) }), "3011").status).toBe("REJECTED");
  });
});

describe("loading a page", () => {
  const respond = (map: Record<string, () => Response>) => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      const r = map[url]?.() ?? new Response("", { status: 404 });
      return r;
    }) as unknown as typeof fetch;
    return { fetcher, calls };
  };

  it("Shopify priced in dollars for our server is read again as a Belgian visitor", async () => {
    const shop = (cur: string, price: string) => new Response(page({ head: `<script src="https://cdn.shopify.com/x.js"></script>`, ld: product("LEGO 10294 Titanic", { price, priceCurrency: cur, availability: "InStock" }) }));
    const { fetcher, calls } = respond({
      "https://shop.nl/products/titanic": () => shop("USD", "743.00"),
      "https://shop.nl/products/titanic?country=BE": () => shop("EUR", "679.99"),
    });
    const v = await verifyPage("https://shop.nl/products/titanic", "10294", { fetcher, country: "BE" });
    expect(v).toMatchObject({ status: "VERIFIED", product: { price: 679.99, currency: "EUR" } });
    expect(calls).toHaveLength(2);
  });

  it("empty shells, 451, 5xx and stalled pages count as blocked, so the unblocker gets a try", async () => {
    const { fetcher } = respond({
      "https://a.nl/x": () => new Response(`<html><head><title>Shop</title></head><body><script>app()</script></body></html>`),
      "https://b.nl/x": () => new Response("", { status: 451 }),
      "https://c.nl/x": () => new Response("", { status: 502 }),
    });
    for (const u of ["https://a.nl/x", "https://b.nl/x", "https://c.nl/x"]) expect((await verifyPage(u, "10294", { fetcher })).status).toBe("BLOCKED");
    const stalled = (async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as unknown as typeof fetch;
    expect((await verifyPage("https://d.nl/x", "10294", { fetcher: stalled })).status).toBe("BLOCKED");
  });

  it("a product page that sends visitors to the home page is gone", async () => {
    const fetcher = (async () => {
      const r = new Response(page({ title: "Brickshop" }));
      Object.defineProperty(r, "url", { value: "https://shop.nl/nl/" });
      return r;
    }) as unknown as typeof fetch;
    expect(await verifyPage("https://shop.nl/lego-77092", "77092", { fetcher })).toMatchObject({ status: "REJECTED", reason: expect.stringMatching(/no longer exists/) });
  });

  it("never opens catawiki.com", async () => {
    const fetcher = jest.fn();
    const v = await verifyPage("https://www.catawiki.com/nl/l/1-lego-10294", "10294", { fetcher: fetcher as unknown as typeof fetch });
    expect(v.status).toBe("REJECTED");
    expect(fetcher).not.toHaveBeenCalled();
    expect(isShopHost("catawiki.com")).toBe(false);
  });

  it("the unblocker retries a temporary failure once, never a refused key, and reports a removed page", async () => {
    process.env.SCRAPER_API_KEY = "k";
    const run = async (...answers: Array<() => Response>) => {
      let n = 0;
      const fetcher = (async () => answers[Math.min(n++, answers.length - 1)]()) as unknown as typeof fetch;
      const r = await fetchViaUnlocker("https://shop.nl/x", { fetcher });
      return { r, n };
    };
    const flaky = await run(() => new Response("busy", { status: 502, headers: { "x-brd-error": "try again" } }), () => new Response("<html>ok</html>"));
    expect(flaky).toMatchObject({ n: 2, r: { ok: true } });
    const refused = await run(() => new Response("Customer not found", { status: 401 }));
    expect(refused.n).toBe(2); // Web Unlocker, then the Fetch API; neither is repeated
    expect(refused.r.error).toMatch(/401: Customer not found/);
    const gone = await run(() => new Response("", { status: 404 }));
    expect(gone).toMatchObject({ n: 1, r: { ok: false, error: "page no longer exists" } });
  });
});

it("stops asking Bright Data in a scan once it refuses the key", async () => {
  process.env.SCRAPER_API_KEY = "k";
  const fetcher = (async (u: string) => (u.includes("brightdata") ? new Response("Customer not found", { status: 401 }) : new Response("", { status: 403 }))) as unknown as typeof fetch;
  const unlockerBudget = { remaining: 30 };
  const v = await verifyPage("https://shop.nl/x", "10294", { fetcher, unlockerBudget });
  expect(v).toMatchObject({ status: "BLOCKED", reason: expect.stringMatching(/check SCRAPER_API_KEY/) });
  expect(unlockerBudget.remaining).toBe(0);
});

it.each([
  ["Customer not found", 401, {}],
  ["", 403, { "x-brd-error": "Access denied: zone_not_found" }], // what the live account answers
  ['zone "web_unlocker1" not found', 400, {}],
])("an account without a Web Unlocker (%s, HTTP %i) is served by the Fetch API, also when the answer comes later", async (body, status, headers) => {
  jest.resetModules();
  process.env.SCRAPER_API_KEY = "k";
  const { fetchViaUnlocker: load } = await import("@/services/scouting/pageVerify");
  const calls: string[] = [];
  let answer: () => Response = () => Response.json([{ page_html: '{"returnCode":0}' }]);
  const fetcher = (async (u: string, init?: RequestInit) => {
    calls.push(u.replace("https://api.brightdata.com", "").split("?")[0]);
    if (u.endsWith("/request")) return new Response(body, { status, headers });
    if (u.includes("/snapshot/s_1")) return Response.json([{ page_html: "<html>late</html>" }]);
    expect(JSON.parse(String(init?.body))).toEqual({ input: [{ url: "https://x.nl/a", country: "BE" }] });
    return answer();
  }) as unknown as typeof fetch;
  const get = () => load("https://x.nl/a", { country: "be", fetcher });
  expect(await get()).toMatchObject({ ok: true, html: '{"returnCode":0}' });
  answer = () => Response.json({ snapshot_id: "s_1" }, { status: 202, headers: { "retry-after": "0.01" } });
  expect(await get()).toMatchObject({ ok: true, html: "<html>late</html>" });
  // The refused Web Unlocker is not asked again.
  expect(calls).toEqual(["/request", "/datasets/v3/scrape", "/datasets/v3/scrape", "/datasets/v3/snapshot/s_1"]);
  answer = () => Response.json([{ error_code: "dead_page", error: "Page not found" }]);
  expect(await get()).toMatchObject({ ok: false, status: 404, error: "page no longer exists" });
});

it("one slow shop does not hold up a search, and its page is there for the next one without a second load", async () => {
  process.env.SCRAPER_API_KEY = "k";
  let loads = 0;
  let arrive: () => void = () => undefined;
  const slow = new Promise<void>((r) => (arrive = r));
  const html = page({ ld: product("LEGO 10335 Endurance", EUR("229.99")) });
  const fetcher = (async (u: string) => {
    if (!u.includes("brightdata")) return new Response("", { status: 403 });
    loads++;
    await slow;
    return new Response(html);
  }) as unknown as typeof fetch;
  const check = (ms: number) => verifyPage("https://slow.nl/10335", "10335", { fetcher, country: "NL", answerBy: Date.now() + ms });
  expect(await check(30)).toMatchObject({ status: "BLOCKED", reason: expect.stringMatching(/still loading/) });
  arrive();
  expect(await check(2000)).toMatchObject({ status: "VERIFIED", product: { price: 229.99 } });
  expect(loads).toBe(1);
  // Taken once: a later search reads the page again.
  await check(2000);
  expect(loads).toBe(2);
});

describe("BrickLink", () => {
  const lot = (o: object) => ({ idInv: 1, codeNew: "N", codeComplete: "S", n4Qty: 1, mInvSalePrice: "EUR 700.00", mDisplaySalePrice: "EUR 700.00", strSellerUsername: "a", strStorename: "A", strSellerCountryCode: "BE", ...o });
  const setup = (list: object[], o: { total?: number; returnCode?: number; itemNo?: string } = {}) => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url.includes("searchproduct")) return new Response(JSON.stringify({ returnCode: 0, result: { typeList: [{ type: "S", items: [{ idItem: 9, typeItem: "S", strItemNo: o.itemNo ?? "75192-1", strItemName: "Falcon" }] }] } }));
      if (url.includes("catalogifs")) return new Response(JSON.stringify({ returnCode: o.returnCode ?? 0, list: o.returnCode ? undefined : list, total_count: o.total ?? list.length }));
      return new Response(`<TABLE CLASS="pcipgSummaryTable"><TR><TD>Times Sold:</TD><TD><b>12</b></TD></TR><TR><TD>Total Qty:</TD><TD><b>15</b></TD></TR><TR><TD>Qty Avg Price:</TD><TD><b>EUR 720.50</b></TD></TR></TABLE>`);
    };
    return { client: new BrickLinkDirectClient({ fetchImpl }), calls };
  };

  it("sold prices that did not load are reported, not shown as 'never sold'", async () => {
    const { client } = setup([lot({})]);
    const inner = (client as unknown as { fetchImpl: (u: string) => Promise<Response> }).fetchImpl;
    (client as unknown as { fetchImpl: unknown }).fetchImpl = (u: string) => (u.includes("pgtab") ? Promise.resolve(new Response("<html>one moment</html>")) : inner(u));
    const r = await scanBrickLink("75192", { client });
    expect(r).toMatchObject({ error: null, soldNewAvg: null, soldError: expect.stringMatching(/did not load/) });
    expect(r.offers).toHaveLength(1);
  });

  it("stores that cannot be read now do not wipe the sold prices we know: the resale value stays right", async () => {
    const { client } = setup([], { returnCode: 5 });
    const facts: BrickLinkFacts = { idItem: 9, itemNo: "75192-1", itemName: "Falcon", soldNewAvg: 678.39, soldNewUnits: 97, soldUsedAvg: 461.88 };
    const cache = (f: BrickLinkFacts | null) => ({ get: async () => f, set: async () => undefined });
    expect(await scanBrickLink("75192", { client, cache: cache(facts) })).toMatchObject({ offers: [], soldNewAvg: 678.39, soldNewUnits: 97, soldError: null, error: expect.any(String) });
    expect(await scanBrickLink("75192", { client, cache: cache(null) })).toMatchObject({ soldNewAvg: null, soldError: expect.any(String), error: expect.any(String) });
  });

  it("one offer per store: its best lot, never an incomplete one", async () => {
    const { client } = setup([
      lot({ idInv: 1, codeComplete: "B", mInvSalePrice: "EUR 500.00", strDesc: "no Minifigs" }),
      lot({ idInv: 2, mInvSalePrice: "EUR 800.00" }),
      lot({ idInv: 3, mInvSalePrice: "EUR 735.00" }),
      lot({ idInv: 4, strSellerUsername: "b", strStorename: "B", strSellerCountryCode: "UK", strDesc: "Box damaged" }),
    ]);
    const r = await scanBrickLink("75192", { client });
    expect(r.offers.map((o) => [o.seller, o.askPrice, o.country, o.warnings])).toEqual([
      ["A", 735, "BE", []],
      ["B", 700, "GB", ["Seller mentions box damage"]],
    ]);
    expect(r).toMatchObject({ skippedIncomplete: 1, complete: true, soldNewAvg: 720.5, soldNewUnits: 15, loads: 3 });
  });

  it("says when BrickLink has more lots than it returned", async () => {
    const { client } = setup([lot({})], { total: 900 });
    expect(await scanBrickLink("75192", { client })).toMatchObject({ complete: false, seenUpTo: 700 });
  });

  it("an error answer is an error, not 'no lots', and another set is never taken for this one", async () => {
    expect((await scanBrickLink("75192", { client: setup([], { returnCode: 3 }).client })).error).toMatch(/did not return the store listings/);
    expect((await scanBrickLink("75192", { client: setup([lot({})], { itemNo: "7519-1" }).client })).error).toMatch(/not found/);
  });

  it("asks BrickLink once when the set is already known, and reads used lots on request", async () => {
    const store = new Map<string, BrickLinkFacts>();
    const cache = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, f: BrickLinkFacts) => void store.set(k, f) };
    const { client, calls } = setup([lot({ codeNew: "U", codeComplete: "C" })]);
    await scanBrickLink("75192", { client, cache });
    calls.length = 0;
    const r = await scanBrickLink("75192", { client, cache, condition: "USED" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/cond=U&rpp=500/);
    expect(r.offers[0]).toMatchObject({ condition: "USED", warnings: [] });
    expect(r.soldNewAvg).toBe(720.5);
  });

  it("reads warnings from the seller's own words", () => {
    expect(lotWarnings("Box has small dents")).toEqual(["Seller mentions box damage"]);
    expect(lotWarnings("New, no damage to the box")).toEqual([]);
    expect(lotWarnings("Pick up only in Gent")).toEqual(["Pick-up only"]);
    expect(lotWarnings("Shipping within Germany only")).toEqual(["Seller may not ship to Belgium"]);
    expect(lotWarnings("Shipping to EU only")).toEqual([]);
    expect(lotWarnings("Sealed, box in perfect condition")).toEqual([]);
  });
});

describe("web search", () => {
  it("shares the pages between the markets, reads at most 2 per shop, retries a rate limit, and reads LEGO.com once", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const read: string[] = [];
    let limited = false;
    const fetcher = (async (u: string) => {
      const url = new URL(u);
      if (url.hostname !== "api.search.brave.com") {
        read.push(u);
        return new Response("", { status: 404 });
      }
      const c = url.searchParams.get("country");
      if (c === "NL" && !limited) {
        limited = true;
        return new Response("", { status: 429, headers: { "retry-after": "0.01" } });
      }
      expect(url.searchParams.get("q")).toMatch(/-site:lego\.com/);
      const own = Array.from({ length: 20 }, (_, i) => ({ url: `https://${c}${i}.example/lego-10335`, title: "x" }));
      return new Response(JSON.stringify({ web: { results: [...Array.from({ length: 5 }, (_, i) => ({ url: `https://big.${String(c).toLowerCase()}/p/${i}`, title: "x" })), ...own] } }));
    }) as unknown as typeof fetch;
    const r = await scanWeb("10335", "The Endurance", { countries: ["BE", "NL", "DE"], fetcher });
    expect(r).toMatchObject({ queries: 4, pagesChecked: 40, error: null });
    expect(read.filter((u) => u.includes("lego.com"))).toEqual(["https://www.lego.com/nl-be/product/10335"]);
    expect(read.filter((u) => u.startsWith("https://big.be/"))).toHaveLength(2);
    expect(read.filter((u) => /\/\/de\d/i.test(u)).length).toBeGreaterThanOrEqual(10);
  });

  it("known pages are read again without a search", async () => {
    const fetcher = (async (u: string) => {
      if (u.includes("brave")) throw new Error("no search expected");
      return new Response(page({ ld: product("LEGO 10335 Endurance", EUR("199.99")) }));
    }) as unknown as typeof fetch;
    const r = await scanWeb("10335", null, { countries: ["BE"], discover: false, knownPages: [{ url: "https://shop.de/a", country: "BE", title: "t" }], fetcher });
    expect(r).toMatchObject({ queries: 0, error: null, offers: [{ askPrice: 199.99, country: "DE" }], pages: [{ url: "https://shop.de/a" }] });
  });

  it("the shop's own country wins over the market it was found in", () => {
    expect(shopCountry("https://www.x.de/p/1", "BE")).toBe("DE");
    expect(shopCountry("https://www.x.com/nl-be/p/1", "NL")).toBe("BE");
    expect(shopCountry("https://www.x.com/p/1", "NL")).toBe("NL");
  });
});

describe("judging an offer", () => {
  const ref = pickReference({ brickEconomyNew: 400, brickLinkSoldNew: 390, ourAvgSale: null });
  const ctx = { stock: 0, inbound: 0, sold90d: 6 };
  const offer = { askPrice: 200, currency: "EUR", priceFrom: "PAGE" as const, exactMatch: true, quantityAvailable: null, availability: "IN_STOCK" as const };

  it("disagreeing sources: the lowest counts; a confirmed value beats an outlier", () => {
    expect(pickReference({ brickEconomyNew: 600, brickLinkSoldNew: 300, ourAvgSale: null })).toMatchObject({ price: 300, agreeing: 1, basis: expect.stringMatching(/disagree/) });
    expect(pickReference({ brickEconomyNew: 900, brickLinkSoldNew: 600, ourAvgSale: 580 })).toMatchObject({ price: 580, agreeing: 2 });
    // 75192, live: valued at 824 while it really sells for 678. A lot at 680 is no deal.
    const falcon = pickReference({ brickEconomyNew: 824.43, brickLinkSoldNew: 678.39, ourAvgSale: null });
    expect(falcon).toMatchObject({ price: 678.39, agreeing: 2 });
    expect(evaluateOffer({ ...offer, askPrice: 680 }, falcon, ctx).verdict).toBe("PASS");
  });

  it("a warning or no need to buy is never a BUY; stated delivery counts", () => {
    expect(evaluateOffer(offer, ref, ctx).verdict).toBe("BUY");
    expect(evaluateOffer({ ...offer, warnings: ["Pick-up only"] }, ref, ctx)).toMatchObject({ verdict: "MAYBE", confidence: "MEDIUM" });
    expect(evaluateOffer(offer, ref, { ...ctx, stock: 50 })).toMatchObject({ verdict: "MAYBE", suggestedQty: 0 });
    const plain = evaluateOffer(offer, ref, ctx).expectedProfit!;
    expect(evaluateOffer({ ...offer, shipping: 12.5 }, ref, ctx).expectedProfit).toBeCloseTo(plain - 12.5, 2);
  });

  it("without a reference nothing is trusted", () => {
    expect(evaluateOffer(offer, pickReference({ brickEconomyNew: null, brickLinkSoldNew: null, ourAvgSale: null }), ctx)).toMatchObject({ verdict: "PASS", confidence: "LOW" });
  });
});

describe("alert texts", () => {
  it("long messages are cut between offers; the phone shows three", () => {
    const parts = chunkMessage(Array.from({ length: 10 }, (_, i) => `offer ${i} ${"x".repeat(90)}`).join("\n\n"), 250);
    expect(parts.every((p) => p.length <= 250 && p.startsWith("offer"))).toBe(true);
    expect(parts.join("\n\n").match(/offer \d/g)).toHaveLength(10);
    const o = { setNumber: "10335", name: "Endurance", seller: "A", country: "BE", source: "WEB", askPrice: 200, referencePrice: 300, discountPct: 30, expectedProfit: 50, verdict: "BUY", confidence: "HIGH", url: null, why: "NEW" as const };
    expect(pushText("t", [o, o, o, o, o]).body.split("\n")).toEqual([...Array(3).fill("10335 Endurance: €200.00 at A, profit €50.00"), "+2 more"]);
  });
});
