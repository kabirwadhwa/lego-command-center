/**
 * Regression: BrickLink shows visitors outside the EU the prices of VAT-registered
 * EU sellers without VAT. Kabir's test (10326, MATTOncinoStore, IT, lot 433797870):
 * the store shows EUR 299.99, our US server read EUR 245.89 (= 299.99 / 1.22).
 * BrickLink must always be read as a buyer in Belgium.
 */
import { scanBrickLink } from "@/services/scouting/sources";
import { euBrickLinkClient, serverSeesEuPrices } from "@/services/bricklink/euClient";

const ENV = ["SCRAPER_API_KEY", "SCRAPER_ZONE", "RAILWAY_REPLICA_REGION", "BRICKLINK_EU_VIEW"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => ENV.forEach((k) => ((saved[k] = process.env[k]), delete process.env[k])));
afterEach(() => ENV.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

const search = {
  returnCode: 0,
  result: { typeList: [{ type: "S", count: 1, items: [{ idItem: 205513, typeItem: "S", strItemNo: "10326-1", strItemName: "Natural History Museum" }] }] },
};
// What a Belgian visitor gets: the seller's price incl. their VAT.
const listingsBE = {
  returnCode: 0,
  list: [
    { idInv: 433797870, codeNew: "N", codeComplete: "S", n4Qty: 1, mDisplaySalePrice: "EUR 299.99", mInvSalePrice: "EUR 299.99", strSellerUsername: "mattoncino", strStorename: "MATTOncinoStore", strSellerCountryCode: "IT" },
  ],
};

function brightDataMock() {
  const calls: { url: string; country: string }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    if (url !== "https://api.brightdata.com/request") return new Response("direct BrickLink access must not happen", { status: 500 });
    const body = JSON.parse(String(init?.body));
    calls.push({ url: body.url, country: body.country });
    if (body.url.includes("searchproduct.ajax")) return new Response(JSON.stringify(search), { status: 200 });
    if (body.url.includes("catalogifs.ajax")) return new Response(JSON.stringify(listingsBE), { status: 200 });
    return new Response("<html></html>", { status: 200 }); // price guide tab
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe("BrickLink is always read as a buyer in Belgium", () => {
  it("never shows BrickLink prices when the server would see non-EU (VAT-less) prices", async () => {
    expect(serverSeesEuPrices()).toBe(false);
    expect(euBrickLinkClient()).toBeNull();
    const r = await scanBrickLink("10326");
    expect(r.offers).toEqual([]);
    expect(r.soldNewAvg).toBeNull();
    expect(r.error).toMatch(/outside the EU/);
  });

  it("goes through the unblocker from Belgium and shows the store's own price (299.99, not 245.89)", async () => {
    process.env.SCRAPER_API_KEY = "k";
    const { fetcher, calls } = brightDataMock();
    const r = await scanBrickLink("10326", { fetcher });
    expect(r.error).toBeNull();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.country === "be" && c.url.startsWith("https://www.bricklink.com/"))).toBe(true);
    expect(r.offers).toHaveLength(1);
    expect(r.offers[0]).toMatchObject({
      seller: "MATTOncinoStore",
      askPrice: 299.99,
      url: "https://store.bricklink.com/mattoncino?itemID=433797870",
    });
  });

  it("an EU-hosted server may read BrickLink directly", () => {
    process.env.RAILWAY_REPLICA_REGION = "europe-west4-drams3a";
    expect(serverSeesEuPrices()).toBe(true);
    expect(euBrickLinkClient()).not.toBeNull();
  });

  it("an unblocker failure is an error, never a price", async () => {
    process.env.SCRAPER_API_KEY = "k";
    const fetcher = (async () => new Response("zone not found", { status: 400 })) as unknown as typeof fetch;
    const r = await scanBrickLink("10326", { fetcher });
    expect(r.offers).toEqual([]);
    expect(r.error).toMatch(/Bright Data HTTP 400/);
  });

  // 27 Dec 2026: asked for Belgium, Bright Data answered 3 of 7 loads from the US.
  // Same lot, same minute: EUR 280.99 for an EU visitor, EUR 236.126 for an American one.
  describe("when Bright Data does not keep to Belgium", () => {
    const eu = [280.99, 299.95, 299, 300, 313.31, 261];
    const us = [236.126, 247.8926, 251.2605, 252.1008, 263.2857, 261];
    const lots = (prices: number[], shown: string) => ({
      returnCode: 0,
      list: prices.map((p, i) => ({ idInv: i + 1, codeNew: "N", codeComplete: "S", n4Qty: 1, mInvSalePrice: `EUR ${p}`, mDisplaySalePrice: `${shown}${p}`, strSellerUsername: `s${i}`, strStorename: `S${i}`, strSellerCountryCode: "DE" })),
    });
    const table = (avg: number) => `<TABLE CLASS="pcipgSummaryTable"><TR><TD>Times Sold:</TD><TD><b>12</b></TD></TR><TR><TD>Total Qty:</TD><TD><b>15</b></TD></TR><TR><TD>Qty Avg Price:</TD><TD><b>EUR ${avg}</b></TD></TR></TABLE>`;
    const guide = (prices: number[], avg: number) => `<html>${table(avg)}${prices.map((p) => `<tr><td></td><td colspan=2>1</td><td>EUR ${p.toFixed(2)}</td></tr>`).join("")}<td>~EUR 999.99</td></html>`;
    /** Answers in turn; the last one repeats. */
    const run = async (listings: object[], guides: string[]) => {
      process.env.SCRAPER_API_KEY = "k";
      const urls: string[] = [];
      const next = <T,>(a: T[]) => (a.length > 1 ? a.shift()! : a[0]);
      const fetcher = (async (_: string, init?: RequestInit) => {
        const { url } = JSON.parse(String(init?.body));
        urls.push(url);
        if (url.includes("searchproduct")) return new Response(JSON.stringify(search));
        return new Response(url.includes("catalogifs") ? JSON.stringify(next(listings)) : next(guides));
      }) as unknown as typeof fetch;
      const saved: unknown[] = [];
      const r = await scanBrickLink("10326", { fetcher, cache: { get: async () => null, set: async (_, f) => void saved.push(f) } });
      return { r, urls, saved };
    };

    it("asks again until the prices are an EU buyer's, whatever EU currency they are shown in", async () => {
      const { r, urls } = await run([lots(us, "US $"), lots(us, "US $"), lots(eu, "RON ")], [guide(eu, 278.77)]);
      expect(r).toMatchObject({ error: null, soldError: null, soldNewAvg: 278.77, loads: 5 });
      expect(r.offers.map((o) => o.askPrice)).toEqual(eu);
      expect(new Set(urls).size).toBe(urls.length); // never the same address twice: a stored answer would come back
    });

    it("shows no BrickLink price at all when every answer is a non-EU buyer's", async () => {
      const { r } = await run([lots(us, "US $")], [guide(eu, 278.77)]);
      expect(r).toMatchObject({ offers: [], soldNewAvg: null, error: expect.stringMatching(/without VAT/) });
    });

    it("sold prices count only when their page shows the same lots at the same prices", async () => {
      const { r, saved } = await run([lots(eu, "EUR ")], [guide(us, 234.26), guide(eu, 278.77)]);
      expect(r).toMatchObject({ soldNewAvg: 278.77, soldError: null });
      expect(saved).toMatchObject([{ soldNewAvg: 278.77 }]);
      const never = await run([lots(eu, "EUR ")], [guide(us, 234.26)]);
      expect(never.r).toMatchObject({ error: null, soldNewAvg: null, soldError: expect.stringMatching(/without VAT/) });
      expect(never.r.offers).toHaveLength(6);
      expect(never.saved).toEqual([]);
    });
  });
});
