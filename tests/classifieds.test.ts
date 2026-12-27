/**
 * Marktplaats and 2dehands. The titles, prices and labels are real ads of
 * 27 Dec 2026 for five sets; nothing about the advertisers is in here.
 */
import { adsFromPage, judgeAd, scanAds } from "@/services/scouting/classifieds";

const MP = { name: "Marktplaats", host: "www.marktplaats.nl", country: "NL" };
type Extra = { desc?: string; delivery?: string; reserved?: boolean; cat?: number; id?: string; kNN?: boolean; country?: string };
const ad = (title: string, priceType: string, price: number, condition: string, x: Extra = {}) => ({
  itemId: x.id ?? `m${title.length}${price}`,
  title,
  description: x.desc ?? "",
  categoryId: x.cat ?? 611,
  date: "22 dec 26",
  priceInfo: { priceCents: Math.round(price * 100), priceType },
  attributes: [{ key: "condition", value: condition }, { key: "delivery", value: x.delivery ?? "Ophalen of Verzenden" }],
  location: { countryName: x.country ?? "Nederland" },
  sellerInformation: { sellerName: "Somebody" },
  reserved: !!x.reserved,
  searchType: x.kNN ? "kNN" : "TokenMatch",
  vipUrl: `/v/kinderen-en-baby-s/speelgoed-duplo-en-lego/${x.id ?? "m1"}-x?correlationId=1`,
});
const judge = (set: string, a: ReturnType<typeof ad>, anchor = 0) => {
  const v = judgeAd(a, set, MP, anchor ? { anchor, minPrice: anchor * 0.35, maxPrice: anchor * 3 } : {});
  return "offer" in v ? v.offer.condition : "noPrice" in v ? `no price: ${v.noPrice}` : "rejected" in v ? v.rejected : "other";
};

describe("judging an ad", () => {
  it.each([
    ["10335", "Lego Icons 10335 Endurance", "FIXED", 244.95, "Nieuw"],
    ["10335", "NIEUW | LEGO Icons 10335 De Endurance | SEALED OMDOOS", "MIN_BID", 244.95, "Nieuw"],
    ["10335", "Te Koop: LEGO Icons 10335 – The Endurance Nieuw", "FIXED", 250, "Nieuw"],
    ["10335", "De Endurance 10335 | Icons | LEGO", "FIXED", 319.99, "Nieuw"],
    ["21350", "Lego JAWS 21350 new misb", "MIN_BID", 185, "Nieuw"],
    ["21350", "Lego Ideas Jaws 21350 Sealed in doos", "MIN_BID", 140, "Zo goed als nieuw"],
    ["75192", "LEGO Star Wars - Millennium Falcon UCS - 75192 (verzegeld)", "FIXED", 595, "Gebruikt"],
    ["40499", "Lego 40499 Kerstmis Santa's Sleigh NIEUW", "FIXED", 28, "Nieuw"],
    ["910062", "LEGO 910062 Alchemist's Shop (Bricklink series 7)", "FIXED", 350, "Nieuw"],
  ])("%s for sale, new: %s", (set, title, type, price, condition) => {
    expect(judge(set, ad(title, type, price, condition))).toBe("NEW");
  });

  it.each([
    ["10335", ad("Lego 10335 De Endurance", "FIXED", 190, "Zo goed als nieuw"), "USED"],
    ["75192", ad("75192 Millennium Falcon op een Efferman standaard!", "FIXED", 500, "Gebruikt"), "USED"],
    // Ticked "new", but the words say otherwise.
    ["21350", ad("LEGO Ideas Jaws 21350 - Compleet en in uitstekende staat", "FIXED", 60, "Nieuw"), "USED"],
    ["10335", ad("Lego 10335", "FIXED", 200, "Nieuw", { desc: "De set is eenmalig zorgvuldig in elkaar gezet." }), "USED"],
    ["10335", ad("lego   Endurance  (  10335 )", "FAST_BID", 0, "Nieuw"), "no price: no asking price, open to bids"],
    ["10335", ad("Lego De Endurance 10335 (nieuw)", "FIXED", 250, "Nieuw", { reserved: true }), "reserved for another buyer"],
    ["10335", ad("LEGO The Endurance 10335 huren", "FIXED", 12.5, "Zo goed als nieuw"), "rental, not for sale"],
    ["10335", ad("WickedBrick Display case Limited voor:  Lego Endurance 10335", "FIXED", 229, "Nieuw"), "an accessory for the set, not the set"],
    ["10335", ad("LED Verlichting voor De Endurance 10335 Nieuw", "MIN_BID", 69.95, "Nieuw"), "an accessory for the set, not the set"],
    ["10335", ad("Bouwstenen The Endurance (zie ook 10335)", "MIN_BID", 90, "Zo goed als nieuw", { cat: 2157 }), "does not say it is LEGO"],
    ["75192", ad("Lepin millennium falcon (lego kloon 75192)", "FIXED", 300, "Zo goed als nieuw"), "a copy, not LEGO"],
    ["10335", ad("Lego Icons 10335 Endurance & 40729 Shackleton's Lifeboat", "FIXED", 340, "Nieuw"), "several sets for one price"],
    ["40499", ad("Lego Kerst 40499 40573 40809 allen nieuw in ongeopende doos", "MIN_BID", 114, "Nieuw"), "several sets for one price"],
    ["910062", ad("Lego Castle Minifigs 910062 Alchemist's Shop (NIEUW)", "MIN_BID", 7.5, "Nieuw"), "parts of the set, or not complete"],
    ["21350", ad("lego 21350 jaws zonder standaard", "FIXED", 90, "Zo goed als nieuw"), "parts of the set, or not complete"],
    ["10335", ad("Gezocht: Lego 10335", "FIXED", 200, "Nieuw"), "someone looking for the set, not selling it"],
    ["10335", ad("LEGO Icons 40729 Shackleton's Lifeboat", "FIXED", 85, "Nieuw"), "other"],
    ["910062", ad("Lego shuttlepod 40768", "MIN_BID", 179.99, "Nieuw", { kNN: true }), "other"],
  ])("%s: not a new set for sale at a price (%#)", (set, a, expected) => {
    expect(judge(set, a)).toBe(expected);
  });

  it("piece counts and years are not other sets; a box or booklet that comes along is not 'parts'", () => {
    expect(judge("10335", ad("Lego 10335 Endurance 3011 stukjes 2024 nieuw", "FIXED", 250, "Nieuw"))).toBe("NEW");
    expect(judge("10335", ad("Lego 10335 Endurance 3011 stukken, 2024", "FIXED", 250, "Nieuw"))).toBe("NEW");
    expect(judge("40499", ad("Lego 40499 kerst compleet met boekje en doos", "FIXED", 25, "Zo goed als nieuw"))).toBe("USED");
  });

  it("tells the buyer what to sort out, and a bait price is no offer", () => {
    const offer = (a: ReturnType<typeof ad>, anchor = 260) => {
      const v = judgeAd(a, "10335", MP, { anchor, minPrice: anchor * 0.35, maxPrice: anchor * 3 });
      if (!("offer" in v)) throw new Error(JSON.stringify(v));
      return v.offer;
    };
    expect(offer(ad("Lego 10335 sealed", "FIXED", 245, "Nieuw")).warnings).toEqual([]);
    expect(offer(ad("Lego 10335 Endurance", "MIN_BID", 120, "Nieuw", { delivery: "Ophalen" })).warnings).toEqual([
      "Pick-up only",
      "Open to bids from this price: the seller may want more",
      "Not stated as sealed",
      "Very cheap for a new set: check the seller before paying",
    ]);
    expect(offer(ad("Lego 10335 verzegeld", "FIXED", 230, "Gebruikt")).warnings).toEqual(['Title says sealed, but the ad is marked "Gebruikt"']);
    expect(judge("10335", ad("Lego 10335 sealed", "FIXED", 1, "Nieuw"), 260)).toMatch(/implausibly low/);
    const o = offer(ad("Lego 10335 sealed", "FIXED", 245, "Nieuw", { id: "m77", country: "België" }));
    expect(o).toMatchObject({ source: "ADS", lotId: "m77", country: "BE", quantityAvailable: 1, url: "https://www.marktplaats.nl/v/kinderen-en-baby-s/speelgoed-duplo-en-lego/m77-x" });
    expect(JSON.stringify(o)).not.toMatch(/Somebody/);
  });
});

describe("reading both sites", () => {
  const html = (ads: object[], pages = 1) =>
    `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { searchRequestAndResponse: { listings: ads, maxAllowedPageNumber: pages, hasErrors: false } } } })}</script></html>`;
  const run = async (answer: (url: string) => Response, opts = {}) => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => (urls.push(url), answer(url))) as unknown as typeof fetch;
    return { r: await scanAds("10335", { fetcher, ...opts }), urls };
  };
  const key = process.env.SCRAPER_API_KEY;
  beforeEach(() => void delete process.env.SCRAPER_API_KEY);
  afterAll(() => void (key === undefined ? delete process.env.SCRAPER_API_KEY : (process.env.SCRAPER_API_KEY = key)));

  it("reads every page of both, and an ad that runs on both counts once", async () => {
    const both = ad("Lego 10335 sealed", "FIXED", 245, "Nieuw", { id: "m1" });
    const { r, urls } = await run((u) => {
      if (u.includes("2dehands")) return new Response(html([both]));
      return new Response(u.includes("/p/2/") ? html([ad("Lego 10335 nieuw", "FIXED", 260, "Nieuw", { id: "m3" })], 2) : html([both, ad("Lego 10335", "FAST_BID", 0, "Nieuw", { id: "m2" })], 2));
    });
    expect(urls.sort()).toEqual(["https://www.2dehands.be/q/lego+10335/", "https://www.marktplaats.nl/q/lego+10335/", "https://www.marktplaats.nl/q/lego+10335/p/2/"]);
    expect(r.offers.map((o) => [o.host, o.askPrice])).toEqual([["2dehands.be", 245], ["marktplaats.nl", 260]]);
    expect(r.sites).toMatchObject([{ site: "2dehands", adsRead: 1, complete: true }, { site: "Marktplaats", adsRead: 3, noPrice: 1, complete: true, error: null }]);
    expect(r.unverified).toMatchObject([{ status: "NO_DATA", reason: "no asking price, open to bids" }]);
  });

  it("only suggestions = nothing for sale, and no further pages", async () => {
    const { r, urls } = await run(() => new Response(html([ad("Lego 60488", "FIXED", 16, "Nieuw", { kNN: true })], 5)));
    expect(urls).toHaveLength(2);
    expect(r.sites.every((s) => s.complete && s.adsRead === 0)).toBe(true);
  });

  it("a refusal is an error, not 'no ads'; with the unblocker the page is loaded through it", async () => {
    const refused = await run(() => new Response("", { status: 403 }), { hosts: ["marktplaats.nl"] });
    expect(refused.r).toMatchObject({ offers: [], sites: [{ site: "Marktplaats", complete: false, error: "Marktplaats: HTTP 403" }] });
    process.env.SCRAPER_API_KEY = "k";
    const paid = await run((u) => (u.includes("brightdata") ? new Response(html([ad("Lego 10335 sealed", "FIXED", 245, "Nieuw")], 5)) : new Response("", { status: 403 })), { hosts: ["marktplaats.nl"], unlockerMax: 4 });
    expect(paid.r.offers).toHaveLength(1);
    expect(paid.r.sites).toMatchObject([{ unlockerUsed: 2, complete: false, error: null }]);
  });

  it("other pages are not results", () => expect(adsFromPage("<html>Even geduld</html>")).toBeNull());
});
