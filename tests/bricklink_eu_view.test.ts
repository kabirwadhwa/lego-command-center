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
});
