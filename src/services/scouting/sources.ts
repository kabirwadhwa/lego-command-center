/**
 * Where scouting finds offers — and how each one is proven before it is shown.
 *
 *  BrickLink stores
 *    Every live "for sale" lot for the set (up to 500). Only lots priced by the
 *    seller in EUR are used (BrickLink's own "~EUR" conversions are not a price
 *    anyone set). Incomplete lots are left out; damage, opened boxes and
 *    pick-up-only are read from the seller's description and shown. One offer
 *    per store and condition (its best lot), linked to that exact lot.
 *
 *  Web shops
 *    Brave Search finds candidate pages (one query per market), added to the
 *    pages already known to sell the set and to LEGO's own shop. Nothing from
 *    the search result is trusted: every candidate page is fetched live and
 *    must prove, from its own structured product data, that it sells this set
 *    in EUR at a stated price (see pageVerify.ts). Optionally an AI model
 *    re-reads the page as a second check. Pages that block automated access,
 *    no longer exist, or sell something else are not priced; they are listed
 *    with the reason so nothing is hidden.
 *
 *  Marktplaats and 2dehands
 *    Their own search is read directly, see classifieds.ts.
 */

import { BrickLinkDirectClient } from "@/services/bricklink/bricklinkDirectClient";
import { startVerify, unlockerEnabled, Verification } from "./pageVerify";
import { euBrickLinkClient, NON_EU_PRICES_ERROR } from "@/services/bricklink/euClient";
import { aiEnabled, aiVerifyOffer } from "./aiVerify";
import { lotWarnings } from "./listingText";
import type { BrickLinkDirectItem, BrickLinkDirectListing } from "@/services/bricklink/bricklinkDirectClient";

export interface RawOffer {
  /** ADS = Marktplaats / 2dehands, see classifieds.ts. */
  source: "BRICKLINK" | "WEB" | "ADS";
  /** Number of the ad: one seller label stands for many ads. */
  lotId?: string;
  seller: string;
  host: string | null;
  country: string | null;
  url: string | null;
  title: string;
  askPrice: number;
  currency: string;
  quantityAvailable: number | null;
  condition: "NEW" | "USED";
  /** LISTING = BrickLink lot price set by the seller; PAGE = read from the live product page. */
  priceFrom: "LISTING" | "PAGE";
  exactMatch: boolean;
  availability: "IN_STOCK" | "OUT_OF_STOCK" | "PREORDER" | "UNKNOWN";
  /** How the offer was proven, for display. */
  evidence: string;
  checkedAt: string;
  aiStatus: "CONFIRMED" | "REJECTED" | "SKIPPED" | null;
  /** Delivery cost to the buyer's country when the shop publishes it. */
  shipping?: number | null;
  /** What to sort out with the seller first (damage, pick-up only…). */
  warnings?: string[];
}

export interface Unverified {
  host: string;
  url: string;
  title: string;
  status: Verification["status"];
  reason: string;
}

/* ------------------------------------------------------------------ */
/* BrickLink                                                           */
/* ------------------------------------------------------------------ */

export interface BrickLinkScan {
  offers: RawOffer[];
  soldNewAvg: number | null;
  soldNewUnits: number;
  soldUsedAvg?: number | null;
  /** Why the 6-month sold prices are missing, when they could not be read. */
  soldError?: string | null;
  storesWithStock: number;
  skippedNonEur: number;
  /** Lots left out because the seller marks them incomplete. */
  skippedIncomplete?: number;
  /** False when BrickLink holds more lots than were read: a missing lot then proves nothing. */
  complete?: boolean;
  /** Highest price read, when not complete: lots under it were all seen. */
  seenUpTo?: number | null;
  /** Requests made to BrickLink (each is one paid load through the unblocker). */
  loads?: number;
  error: string | null;
}

/** What hardly changes between scans: BrickLink's id for the set and its 6-month sold prices. */
export interface BrickLinkFacts {
  idItem: number;
  itemNo: string;
  itemName: string;
  soldNewAvg: number | null;
  soldNewUnits: number;
  soldUsedAvg: number | null;
}

export interface BrickLinkFactsCache {
  get(setNumber: string): Promise<BrickLinkFacts | null>;
  set(setNumber: string, facts: BrickLinkFacts): Promise<void>;
}

/** Most lots BrickLink returns in one request. */
const MAX_LOTS = 500;
const BL_COUNTRY_ALIAS: Record<string, string> = { UK: "GB" };
const isoCountry = (c: string) => BL_COUNTRY_ALIAS[c.toUpperCase()] ?? c.toUpperCase();

export async function scanBrickLink(
  setNumber: string,
  opts: {
    sellerCountries?: string[];
    condition?: "NEW" | "USED" | "ANY";
    client?: BrickLinkDirectClient;
    fetcher?: typeof fetch;
    cache?: BrickLinkFactsCache;
    /** See VerifyOptions.answerBy. */
    answerBy?: number;
  } = {}
): Promise<BrickLinkScan> {
  let loads = 0;
  // Sold prices read on an earlier day still count when the stores cannot be read now.
  let remembered: BrickLinkFacts | null = null;
  const failed = (error: string): BrickLinkScan => ({
    offers: [], soldNewAvg: remembered?.soldNewAvg ?? null, soldNewUnits: remembered?.soldNewUnits ?? 0, soldUsedAvg: remembered?.soldUsedAvg ?? null,
    soldError: remembered ? null : error, storesWithStock: 0, skippedNonEur: 0, complete: false, loads, error,
  });
  // Seen as a buyer in Belgium, so prices include the seller's VAT exactly as the store shows them.
  const client = opts.client ?? euBrickLinkClient(opts.fetcher, opts.answerBy);
  if (!client) return failed(NON_EU_PRICES_ERROR);
  try {
    const cached = (await opts.cache?.get(setNumber).catch(() => null)) ?? null;
    remembered = cached;
    let known: BrickLinkFacts;
    let item: BrickLinkDirectItem | null = null;
    if (cached) known = cached;
    else {
      loads++;
      item = await client.resolveItem(setNumber, /^[a-z]/i.test(setNumber) ? "MINIFIG" : "SET");
      if (!item || item.itemType === "PART") return failed("Set not found on BrickLink");
      known = { idItem: item.idItem, itemNo: item.itemNo, itemName: item.itemName, soldNewAvg: null, soldNewUnits: 0, soldUsedAvg: null };
    }
    const conditions = opts.condition === "USED" ? (["U"] as const) : opts.condition === "ANY" ? (["N", "U"] as const) : (["N"] as const);
    loads += conditions.length;
    const listed = Promise.all(conditions.map((c) => client.fetchListings(known.idItem, c, MAX_LOTS)));

    let soldError: string | null = null;
    const readGuide = async (it: BrickLinkDirectItem): Promise<BrickLinkFacts> => {
      loads++;
      const g = await client.fetchEuPriceGuide(it.idItem, it, "EUR", listed.then((all) => all.flatMap((p) => p.listings)));
      const avg = (s: typeof g.soldNewSummary) => (s.currencyCode === "EUR" ? s.qtyAvgPrice ?? s.avgPrice : null);
      const full = { ...known, soldNewAvg: avg(g.soldNewSummary), soldNewUnits: g.soldNewSummary.totalQuantity || g.soldNewSummary.unitQuantity || 0, soldUsedAvg: avg(g.soldUsedSummary) };
      if (full.soldNewAvg !== null || full.soldUsedAvg !== null) await opts.cache?.set(setNumber, full).catch(() => undefined);
      return full;
    };
    const [pages, facts] = await Promise.all([
      listed,
      item
        ? readGuide(item).catch((err) => {
            soldError = err instanceof Error ? err.message : String(err);
            return known;
          })
        : known,
    ]);

    const listings = pages.flatMap((p) => p.listings);
    const complete = pages.every((p) => p.received >= p.total);
    const allowed = opts.sellerCountries?.map(isoCountry).filter(Boolean) ?? [];
    const checkedAt = new Date().toISOString();
    let skippedNonEur = 0;
    let skippedIncomplete = 0;
    const bySeller = new Map<string, Array<{ lot: BrickLinkDirectListing; warnings: string[] }>>();
    for (const lot of listings) {
      if (allowed.length && !allowed.includes(isoCountry(lot.sellerCountryCode))) continue;
      if (lot.invCurrency !== "EUR" || !lot.invPrice || lot.invPrice <= 0) {
        skippedNonEur++;
        continue;
      }
      if (lot.codeComplete === "B") {
        skippedIncomplete++;
        continue;
      }
      const k = `${lot.sellerUsername || lot.storeName}|${lot.codeNew}`;
      bySeller.set(k, [...(bySeller.get(k) ?? []), { lot, warnings: lotWarnings(lot.description) }]);
    }

    const offers: RawOffer[] = [];
    for (const lots of bySeller.values()) {
      // The store's best lot: one without remarks first, then the cheapest.
      lots.sort((x, y) => x.warnings.length - y.warnings.length || (x.lot.invPrice ?? 0) - (y.lot.invPrice ?? 0));
      const { lot: l, warnings } = lots[0];
      const used = l.codeNew === "U";
      const sealed = l.codeComplete === "S";
      const state = used ? "used" : sealed ? "sealed" : "new (not stated sealed)";
      const others = lots.length > 1 ? ` · ${lots.length - 1} other lot(s) in this store` : "";
      offers.push({
        source: "BRICKLINK",
        seller: l.storeName || l.sellerUsername,
        host: "bricklink.com",
        country: l.sellerCountryCode ? isoCountry(l.sellerCountryCode) : null,
        // Opens this exact lot in the seller's store.
        url: l.sellerUsername
          ? `https://store.bricklink.com/${encodeURIComponent(l.sellerUsername)}?itemID=${l.idInv}`
          : `https://www.bricklink.com/v2/catalog/catalogitem.page?S=${encodeURIComponent(facts.itemNo)}#T=S`,
        title: `${facts.itemName} · ${state}${l.description ? ` — ${l.description}` : ""}`,
        askPrice: Math.round((l.invPrice ?? 0) * 100) / 100,
        currency: "EUR",
        quantityAvailable: l.quantity,
        condition: used ? "USED" : "NEW",
        priceFrom: "LISTING",
        exactMatch: true,
        availability: "IN_STOCK",
        evidence: `BrickLink lot #${l.idInv}, seller's EUR price as shown to a buyer in Belgium (VAT included where the seller charges it)${sealed ? ", marked sealed" : ""}${others} — excl. shipping`,
        checkedAt,
        aiStatus: null,
        warnings: !used && !sealed ? [...warnings, "Not marked as sealed"] : warnings,
      });
    }
    loads += client.repeats;
    return {
      offers,
      soldNewAvg: facts.soldNewAvg,
      soldNewUnits: facts.soldNewUnits,
      soldUsedAvg: facts.soldUsedAvg,
      soldError,
      storesWithStock: new Set(listings.map((l) => l.sellerUsername)).size,
      skippedNonEur,
      skippedIncomplete,
      complete,
      seenUpTo: complete ? null : Math.min(...pages.map((p) => Math.max(0, ...p.listings.filter((l) => l.invCurrency === "EUR").map((l) => l.invPrice ?? 0)))),
      loads,
      error: null,
    };
  } catch (err) {
    loads += client.repeats;
    return failed(err instanceof Error ? err.message : String(err));
  }
}

/* ------------------------------------------------------------------ */
/* Web                                                                 */
/* ------------------------------------------------------------------ */

/** Sites that publish prices about sets but do not sell them themselves. */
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
  "prisjakt",
  "idealo.",
  "kieskeurig.",
  "beslist.",
  "vergelijk.",
  "guenstiger.",
  "billiger.",
  "geizhals.",
  "brickmerge.",
  "brick-tracker.",
  "brickfact.",
  "brickwatch",
  "brickranker",
  "budgetspelen.",
  "checkbricks.",
  "brickcompare",
  "pricerunner",
  "lego.fandom",
  "brickworld.be", // our own shop
  "catawiki.", // auctions; its terms forbid automated reading
  "twitter.com", "tiktok.com", "quora.com", "medium.com", "blogspot.", "wordpress.com", "fandom.com",
  "brickinsights", "brickfanatics", "brothers-brick", "jaysbrickblog", "promobricks", "stonewars", "hothbricks", "thebrickfan",
  "brickowl.com", // converts prices to the visitor's currency
  "bricksetforyou", "clickmybrick", "brick-it.be", "bricksverhuur", "huurjebricks", "blokjeshuren", "blokkenhuren", "brickfun.be", // rentals
  "pricewatch", "prijsvergelijk", "preisvergleich", "ledenicheur", "dealabs", "mydealz", "pepper.com", "camelcamelcamel", "keepa.com",
  "marktplaats.", "2dehands.", "2ememain.", "kleinanzeigen.", "vinted.", "leboncoin.", "pricecharting.", // private ads (Marktplaats and 2dehands: classifieds.ts) and price lists
  "amazon.", "ebay.com", "ebay.co.uk", // no readable price for us, or not priced in EUR: each would still cost a paid load
  "walmart.com", "target.com", "bestbuy.com", // do not deliver to the EU
];

/** The US and UK Amazons are not a place to buy for a Belgian shop. */
const NOT_SHOP_HOSTS = new Set(["amazon.com", "amazon.co.uk", "amazon.ca", "x.com"]);

export function isShopHost(host: string): boolean {
  return !NOT_SHOP_HOSTS.has(host) && !NOT_SHOPS.some((n) => host.includes(n));
}

/** URLs that are search or category listings, not a single product. */
const PRODUCT_URL = /\/(products?|p|dp|produkt|produit)\/[^/]+/i;
const LISTING_URL = /\/(q|l|search|zoeken|suche|recherche|category|categorie|kategorie|collections)\/|[?&](q|query|search|k)=/i;

const LEGO_LOCALE: Record<string, string> = { BE: "nl-be", NL: "nl-nl", DE: "de-de", FR: "fr-fr", LU: "fr-lu", AT: "de-at", ES: "es-es", IT: "it-it" };
/** "Buy" in the market's language: brings shops up instead of reviews and news. */
const MARKET_BUY: Record<string, string> = { nl: "kopen", de: "kaufen", fr: "acheter", es: "comprar", it: "comprare" };
const EU_TLD: Record<string, string> = { be: "BE", nl: "NL", de: "DE", fr: "FR", lu: "LU", at: "AT", es: "ES", it: "IT", pl: "PL", dk: "DK", se: "SE", fi: "FI", ie: "IE", cz: "CZ", pt: "PT" };
/** Country codes Brave accepts among the markets we use (Luxembourg is not one). */
const BRAVE_COUNTRIES = new Set(["BE", "NL", "DE", "FR", "AT", "ES", "IT", "PL", "DK", "SE", "FI", "PT"]);

const MARKET_LANG: Record<string, string> = { BE: "nl", NL: "nl", DE: "de", FR: "fr", LU: "fr", AT: "de", ES: "es", IT: "it" };

/** A page worth reading again next time without searching for it. */
export interface KnownPage {
  url: string;
  country: string;
  title: string;
}

export interface WebScan {
  offers: RawOffer[];
  /** Pages that sold this set at this scan (also when sold out now) or refused to answer. */
  pages?: KnownPage[];
  unverified: Unverified[];
  queries: number;
  pagesChecked: number;
  aiChecked: number;
  /** Pages re-loaded through the paid unblocker because the shop blocked us. */
  unlockerUsed: number;
  unlockerEnabled: boolean;
  error: string | null;
}

/** Max paid unblocker loads per set searched (cost guard). */
function unlockerCap(): number {
  const n = Number(process.env.SCRAPER_MAX_PER_SCAN);
  return Number.isFinite(n) && n >= 0 ? n : 30;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function isListingUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (PRODUCT_URL.test(u.pathname)) return false; // e.g. /collections/icons/products/titanic
    return LISTING_URL.test(`${u.pathname}${u.search}`);
  } catch {
    return true;
  }
}

/** Search engines also index "show in another currency" links, which open the page in that currency. */
function withoutCurrencyChoice(link: string): string {
  if (!/[?&](?:SubmitCurrency|id_currency|currency)=/i.test(link)) return link;
  const u = new URL(link);
  for (const k of [...u.searchParams.keys()]) if (/^(?:SubmitCurrency|id_currency|currency)$/i.test(k)) u.searchParams.delete(k);
  return u.toString();
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    })
  );
  return out;
}

/** Country the shop serves, from its address; the search market otherwise. */
export function shopCountry(url: string, market: string): string {
  try {
    const u = new URL(url);
    const tld = EU_TLD[u.hostname.split(".").pop() ?? ""];
    if (tld) return tld;
    const locale = u.pathname.match(/^\/(?:[a-z]{2}[-_])?(be|nl|de|fr|lu|at|es|it)(?:\/|$)/i)?.[1];
    return locale ? locale.toUpperCase() : market;
  } catch {
    return market;
  }
}

interface BraveResult {
  url?: string;
  title?: string;
}

/** One Brave query. A rate limit or a server error is tried once more. */
async function braveSearch(q: string, market: string, key: string, doFetch: typeof fetch): Promise<{ results: BraveResult[]; queries: number; error: string | null }> {
  const lang = MARKET_LANG[market] ?? "en";
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", q);
  url.searchParams.set("count", "20");
  if (BRAVE_COUNTRIES.has(market)) url.searchParams.set("country", market);
  url.searchParams.set("search_lang", lang);
  url.searchParams.set("result_filter", "web");
  let queries = 0;
  let error: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    queries++;
    try {
      const res = await doFetch(url.toString(), {
        headers: { Accept: "application/json", "X-Subscription-Token": key },
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const data = await res.json();
        return { results: data?.web?.results ?? [], queries, error: null };
      }
      error = `Brave Search HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) break;
      const wait = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Math.min(5, wait > 0 ? wait : 1.1) * 1000));
    } catch (err) {
      error = `Brave Search: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return { results: [], queries, error };
}

/** Takes one item from each list in turn, so no market pushes out the others. */
function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

const MAX_PER_HOST = 2;

export async function scanWeb(
  setNumber: string,
  name: string | null,
  opts: {
    countries: string[];
    hosts?: string[];
    ean?: string | null;
    /** Plausible price band (from RRP / value) to reject accessories and placeholder prices. */
    minPrice?: number | null;
    maxPrice?: number | null;
    maxPages?: number;
    fetcher?: typeof fetch;
    /** Extra cap on paid unblocker loads (radar daily budget). */
    unlockerMax?: number;
    condition?: "NEW" | "USED" | "ANY";
    /** Pages that sold this set before: read first. */
    knownPages?: KnownPage[];
    /** False = read only the known pages, no search. */
    discover?: boolean;
    /** See VerifyOptions.answerBy. */
    answerBy?: number;
  } = { countries: ["BE", "NL", "DE"] }
): Promise<WebScan> {
  const discover = opts.discover !== false;
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key && discover && !opts.knownPages?.length)
    return { offers: [], pages: [], unverified: [], queries: 0, pagesChecked: 0, aiChecked: 0, unlockerUsed: 0, unlockerEnabled: unlockerEnabled(), error: "BRAVE_SEARCH_API_KEY not set" };
  const doFetch = opts.fetcher ?? fetch;
  const base = setNumber.replace(/-\d+$/, "");
  const allow = (opts.hosts ?? []).map((h) => h.trim().toLowerCase().replace(/^www\./, "")).filter(Boolean);
  const markets = opts.countries.map((c) => c.toUpperCase());

  // 1. Candidate pages. Only leads.
  type Candidate = { url: string; host: string; title: string; country: string };
  const candidate = (link: string, title: string, market: string): Candidate | null => {
    const host = hostOf(link);
    if (!host || !/^https?:/i.test(link) || !isShopHost(host) || isListingUrl(link)) return null;
    if (allow.length && !allow.some((a) => host === a || host.endsWith(`.${a}`))) return null;
    return { url: withoutCurrencyChoice(link), host, title: title.replace(/<[^>]+>/g, ""), country: market };
  };
  const known = (opts.knownPages ?? []).map((p) => candidate(p.url, p.title, p.country));
  let queries = 0;
  let lastError: string | null = null;
  const found: Array<Array<Candidate | null>> = [];
  if (discover && key) {
    // LEGO's own shop has the same address everywhere; its many country pages would crowd out other shops.
    if (/^\d{4,6}$/.test(base) && markets.length && (!allow.length || allow.some((a) => a === "lego.com")))
      known.push(candidate(`https://www.lego.com/${LEGO_LOCALE[markets[0]] ?? "nl-be"}/product/${base}`, `LEGO ${base}`, markets[0]));
    for (const market of markets) {
      const buy = MARKET_BUY[MARKET_LANG[market] ?? ""];
      const only = allow.length ? ` (${allow.slice(0, 6).map((a) => `site:${a}`).join(" OR ")})` : " -site:lego.com";
      const r = await braveSearch(`LEGO ${base}${name ? ` ${name}` : ""}${buy ? ` ${buy}` : ""}${only}`, market, key, doFetch);
      queries += r.queries;
      if (r.error) lastError = r.error;
      found.push(r.results.map((x) => candidate(x.url ?? "", String(x.title ?? ""), market)));
    }
  } else if (discover) lastError = "BRAVE_SEARCH_API_KEY not set";

  const list: Candidate[] = [];
  const seenUrl = new Set<string>();
  const perHost = new Map<string, number>();
  for (const c of [...known, ...interleave(found)]) {
    if (!c || list.length >= (opts.maxPages ?? 40)) continue;
    const id = c.url.split("#")[0].replace(/\/$/, "");
    if (seenUrl.has(id) || (perHost.get(c.host) ?? 0) >= MAX_PER_HOST) continue;
    seenUrl.add(id);
    perHost.set(c.host, (perHost.get(c.host) ?? 0) + 1);
    list.push(c);
  }

  // 2. Prove every candidate on its live page.
  const budget = { remaining: Math.min(unlockerCap(), opts.unlockerMax ?? Infinity) };
  // Eight at a time from our own server; the blocked ones wait on Bright Data all together.
  const started = await mapLimit(list, 8, async (c) => ({
    c,
    run: await startVerify(c.url, base, {
      ean: opts.ean,
      minPrice: opts.minPrice,
      maxPrice: opts.maxPrice,
      setName: name,
      condition: opts.condition ?? "NEW",
      shipTo: "BE",
      fetcher: opts.fetcher,
      country: shopCountry(c.url, c.country),
      unlockerBudget: budget,
      answerBy: opts.answerBy,
    }),
  }));
  const checks = await Promise.all(started.map(async ({ c, run }) => ({ c, v: await run.result })));
  const unlockerUsed = checks.filter((x) => x.v.viaUnlocker).length;

  const unverified: Unverified[] = [];
  const proven: typeof checks = [];
  for (const x of checks) {
    if (x.v.status === "VERIFIED" && x.v.product?.price) proven.push(x);
    else unverified.push({ host: x.c.host, url: x.c.url, title: x.c.title, status: x.v.status, reason: x.v.reason });
  }
  // One offer per shop: in stock before sold out, then the cheapest.
  const rank = (v: Verification) => (v.product?.availability === "OUT_OF_STOCK" ? 1 : 0);
  proven.sort((a, b) => rank(a.v) - rank(b.v) || (a.v.product?.price ?? 0) - (b.v.product?.price ?? 0));

  let aiChecked = 0;
  const reviewed = await mapLimit(proven, 4, async ({ c, v }): Promise<RawOffer | null> => {
    const p = v.product;
    if (!p?.price) return null;
    let aiStatus: RawOffer["aiStatus"] = null;
    let evidence = `Live page${v.viaUnlocker ? " (loaded via unblocker)" : ""}, ${v.reason} (matched on ${v.matchedOn})`;
    if (aiEnabled() && p.condition !== "USED" && p.availability !== "OUT_OF_STOCK" && v.pageText) {
      aiChecked++;
      const ai = await aiVerifyOffer({
        setNumber: base,
        setName: name,
        url: v.finalUrl ?? c.url,
        pageTitle: v.pageTitle,
        pageText: v.pageText,
        claimedPrice: p.price,
        claimedAvailability: p.availability,
      });
      aiStatus = ai.status;
      if (ai.status === "REJECTED") {
        unverified.push({ host: c.host, url: c.url, title: c.title, status: "REJECTED", reason: ai.reason });
        return null;
      }
      evidence += ` · ${ai.reason}`;
    }
    return {
      source: "WEB",
      seller: c.host,
      host: c.host,
      country: shopCountry(v.finalUrl ?? c.url, c.country),
      url: v.finalUrl ?? c.url,
      title: p.name ?? v.pageTitle ?? c.title,
      askPrice: p.price,
      currency: "EUR",
      quantityAvailable: null,
      condition: p.condition === "USED" ? "USED" : "NEW",
      priceFrom: "PAGE",
      exactMatch: true,
      availability: p.availability,
      evidence,
      checkedAt: v.checkedAt,
      aiStatus,
      shipping: p.shipping ?? null,
      warnings: [],
    };
  });
  const offers: RawOffer[] = [];
  const seenShop = new Set<string>();
  for (const o of reviewed) {
    if (!o || seenShop.has(`${o.host}|${o.condition}`)) continue;
    seenShop.add(`${o.host}|${o.condition}`);
    offers.push(o);
  }

  return {
    offers,
    pages: checks
      .filter((x) => x.v.status === "VERIFIED" || x.v.status === "BLOCKED")
      .map((x) => ({ url: x.c.url, country: x.c.country, title: x.c.title })),
    unverified,
    queries,
    pagesChecked: list.length,
    aiChecked,
    unlockerUsed,
    unlockerEnabled: unlockerEnabled(),
    error: lastError,
  };
}
