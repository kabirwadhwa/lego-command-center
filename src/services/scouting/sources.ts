/**
 * Where scouting finds offers.
 *
 *  - BrickLink stores: live "for sale" listings per store (price, qty, seller
 *    country) plus the 6-month sold average used as a reference price.
 *  - Web shops: Brave Search per market (BE/NL/DE/FR…), price read from the
 *    result. Marked as SNIPPET prices: they must be checked on the page.
 */

import { BrickLinkDirectClient } from "@/services/bricklink/bricklinkDirectClient";
import { mentionsSet, parseEuroPrice } from "./evaluate";

export interface RawOffer {
  source: "BRICKLINK" | "WEB";
  seller: string;
  host: string | null;
  country: string | null;
  url: string | null;
  title: string;
  askPrice: number;
  currency: string;
  quantityAvailable: number | null;
  condition: "NEW" | "USED";
  priceFrom: "LISTING" | "SNIPPET";
  exactMatch: boolean;
}

export interface BrickLinkScan {
  offers: RawOffer[];
  soldNewAvg: number | null;
  soldNewUnits: number;
  storesWithStock: number;
  error: string | null;
}

/** Live BrickLink store listings for one set (new + used). */
export async function scanBrickLink(
  setNumber: string,
  opts: { sellerCountries?: string[]; client?: BrickLinkDirectClient } = {}
): Promise<BrickLinkScan> {
  const client = opts.client ?? new BrickLinkDirectClient({ defaultCurrency: "EUR" });
  try {
    const data = await client.getFullPriceGuideData(setNumber, "SET", "EUR");
    if (!data) return { offers: [], soldNewAvg: null, soldNewUnits: 0, storesWithStock: 0, error: "Not found on BrickLink" };
    const allowed = opts.sellerCountries?.map((c) => c.toUpperCase()).filter(Boolean) ?? [];
    const offers: RawOffer[] = data.activeListings
      .filter((l) => allowed.length === 0 || allowed.includes(l.sellerCountryCode))
      .map((l) => ({
        source: "BRICKLINK" as const,
        seller: l.storeName || l.sellerUsername,
        host: "bricklink.com",
        country: l.sellerCountryCode || null,
        url: l.sellerUsername ? `https://store.bricklink.com/${encodeURIComponent(l.sellerUsername)}` : null,
        title: `${data.item.itemName}${l.description ? ` — ${l.description}` : ""}`,
        askPrice: l.unitPrice,
        currency: l.currency,
        quantityAvailable: l.quantity,
        condition: l.codeNew === "N" ? ("NEW" as const) : ("USED" as const),
        priceFrom: "LISTING" as const,
        exactMatch: true,
      }));
    const sold = data.soldNewSummary;
    return {
      offers,
      soldNewAvg: sold.currencyCode === "EUR" ? sold.qtyAvgPrice ?? sold.avgPrice : null,
      soldNewUnits: sold.unitQuantity ?? 0,
      storesWithStock: new Set(data.activeListings.map((l) => l.sellerUsername)).size,
      error: null,
    };
  } catch (err) {
    return { offers: [], soldNewAvg: null, soldNewUnits: 0, storesWithStock: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Sites that publish prices about sets but do not sell them. */
const NOT_SHOPS = [
  "brickeconomy.com",
  "brickset.com",
  "rebrickable.com",
  "bricklink.com", // scanned separately
  "reddit.com",
  "youtube.com",
  "wikipedia.org",
  "facebook.com",
  "instagram.com",
  "pinterest.",
  "tweakers.net",
  "pricespy",
  "idealo.",
  "kieskeurig.",
  "brickwatch",
  "brickworld.be", // our own shop
];

const MARKET_LANG: Record<string, string> = { BE: "nl", NL: "nl", DE: "de", FR: "fr", LU: "fr", AT: "de", ES: "es", IT: "it" };
const BUY_WORD: Record<string, string> = { nl: "kopen", de: "kaufen", fr: "acheter", es: "comprar", it: "comprare", en: "buy" };

export interface WebScan {
  offers: RawOffer[];
  queries: number;
  error: string | null;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Shop offers on the open web, one Brave query per market. */
export async function scanWeb(
  setNumber: string,
  name: string | null,
  opts: { countries: string[]; hosts?: string[]; fetcher?: typeof fetch } = { countries: ["BE", "NL", "DE"] }
): Promise<WebScan> {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) return { offers: [], queries: 0, error: "BRAVE_SEARCH_API_KEY not set" };
  const doFetch = opts.fetcher ?? fetch;
  const base = setNumber.replace(/-\d+$/, "");
  const allow = (opts.hosts ?? []).map((h) => h.trim().toLowerCase().replace(/^www\./, "")).filter(Boolean);
  const offers: RawOffer[] = [];
  const seen = new Set<string>();
  let queries = 0;
  let lastError: string | null = null;

  for (const country of opts.countries.map((c) => c.toUpperCase())) {
    const lang = MARKET_LANG[country] ?? "en";
    const q = `LEGO ${base}${name ? ` ${name}` : ""} ${BUY_WORD[lang] ?? "buy"}`;
    const url =
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=20` +
      `&country=${country}&search_lang=${lang}&extra_snippets=true`;
    queries++;
    try {
      const res = await doFetch(url, {
        headers: { Accept: "application/json", "X-Subscription-Token": key },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        lastError = `Brave Search HTTP ${res.status}`;
        continue;
      }
      const data = await res.json();
      for (const r of data?.web?.results ?? []) {
        const link: string = r.url ?? "";
        const host = hostOf(link);
        if (!host || NOT_SHOPS.some((n) => host.includes(n))) continue;
        if (allow.length && !allow.some((a) => host === a || host.endsWith(`.${a}`))) continue;
        const title: string = (r.title ?? "").replace(/<[^>]+>/g, "");
        const text = [title, r.description ?? "", ...(r.extra_snippets ?? [])].join(" ").replace(/<[^>]+>/g, "");
        const exactMatch = mentionsSet(`${title} ${link}`, base);
        if (!exactMatch && !mentionsSet(text, base)) continue;
        const price = parseEuroPrice(text);
        if (price === null) continue;
        const dedupe = `${host}|${price}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        const used = /\b(gebruikt|used|gebraucht|occasion|tweedehands)\b/i.test(text);
        offers.push({
          source: "WEB",
          seller: host,
          host,
          country,
          url: link,
          title,
          askPrice: price,
          currency: "EUR",
          quantityAvailable: null,
          condition: used ? "USED" : "NEW",
          priceFrom: "SNIPPET",
          exactMatch,
        });
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return { offers, queries, error: lastError };
}
