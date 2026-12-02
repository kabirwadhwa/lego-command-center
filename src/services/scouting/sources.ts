/**
 * Where scouting finds offers — and how each one is proven before it is shown.
 *
 *  BrickLink stores
 *    Live "for sale" lots for the set. Only lots priced by the seller in EUR
 *    are used (BrickLink's own "~EUR" conversions are not a price anyone set).
 *    Each lot links to that exact lot in the seller's store.
 *
 *  Web shops
 *    Brave Search finds candidate pages (one query per market). Nothing from
 *    the search result is trusted: every candidate page is fetched live and
 *    must prove, from its own structured product data, that it sells this set
 *    in EUR at a stated price (see pageVerify.ts). Optionally an AI model
 *    re-reads the page as a second check. Pages that block automated access,
 *    no longer exist, or sell something else are not priced; they are listed
 *    with the reason so nothing is hidden.
 */

import { BrickLinkDirectClient } from "@/services/bricklink/bricklinkDirectClient";
import { verifyPage, unlockerEnabled, Verification } from "./pageVerify";
import { euBrickLinkClient, NON_EU_PRICES_ERROR } from "@/services/bricklink/euClient";
import { aiEnabled, aiVerifyOffer } from "./aiVerify";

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
  /** LISTING = BrickLink lot price set by the seller; PAGE = read from the live product page. */
  priceFrom: "LISTING" | "PAGE";
  exactMatch: boolean;
  availability: "IN_STOCK" | "OUT_OF_STOCK" | "PREORDER" | "UNKNOWN";
  /** How the offer was proven, for display. */
  evidence: string;
  checkedAt: string;
  aiStatus: "CONFIRMED" | "REJECTED" | "SKIPPED" | null;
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
  storesWithStock: number;
  skippedNonEur: number;
  error: string | null;
}

export async function scanBrickLink(
  setNumber: string,
  opts: { sellerCountries?: string[]; client?: BrickLinkDirectClient; fetcher?: typeof fetch } = {}
): Promise<BrickLinkScan> {
  // Seen as a buyer in Belgium, so prices include the seller's VAT exactly as the store shows them.
  const client = opts.client ?? euBrickLinkClient(opts.fetcher);
  if (!client)
    return { offers: [], soldNewAvg: null, soldNewUnits: 0, storesWithStock: 0, skippedNonEur: 0, error: NON_EU_PRICES_ERROR };
  const empty = (error: string): BrickLinkScan => ({
    offers: [],
    soldNewAvg: null,
    soldNewUnits: 0,
    storesWithStock: 0,
    skippedNonEur: 0,
    error,
  });
  try {
    const item = await client.resolveItem(setNumber, "SET");
    if (!item) return empty("Set not found on BrickLink");
    const [listings, guide] = await Promise.all([
      client.fetchActiveListings(item.idItem, "N", 100),
      client.fetchPriceGuideTab(item.idItem, item, "EUR").catch(() => null),
    ]);
    const allowed = opts.sellerCountries?.map((c) => c.toUpperCase()).filter(Boolean) ?? [];
    const checkedAt = new Date().toISOString();
    let skippedNonEur = 0;
    const offers: RawOffer[] = [];
    for (const l of listings) {
      if (allowed.length && !allowed.includes(l.sellerCountryCode)) continue;
      if (l.invCurrency !== "EUR" || !l.invPrice || l.invPrice <= 0) {
        skippedNonEur++;
        continue;
      }
      const sealed = l.codeComplete === "S";
      offers.push({
        source: "BRICKLINK",
        seller: l.storeName || l.sellerUsername,
        host: "bricklink.com",
        country: l.sellerCountryCode || null,
        // Opens this exact lot in the seller's store.
        url: l.sellerUsername
          ? `https://store.bricklink.com/${encodeURIComponent(l.sellerUsername)}?itemID=${l.idInv}`
          : `https://www.bricklink.com/v2/catalog/catalogitem.page?S=${encodeURIComponent(item.itemNo)}#T=S`,
        title: `${item.itemName}${sealed ? " · sealed" : " · new (not stated sealed)"}${l.description ? ` — ${l.description}` : ""}`,
        askPrice: l.invPrice,
        currency: "EUR",
        quantityAvailable: l.quantity,
        condition: "NEW",
        priceFrom: "LISTING",
        exactMatch: true,
        availability: "IN_STOCK",
        evidence: `BrickLink lot #${l.idInv}, seller's EUR price as shown to a buyer in Belgium (VAT included where the seller charges it)${sealed ? ", marked sealed" : ""} — excl. shipping`,
        checkedAt,
        aiStatus: null,
      });
    }
    const sold = guide?.soldNewSummary;
    return {
      offers,
      soldNewAvg: sold && sold.currencyCode === "EUR" ? sold.qtyAvgPrice ?? sold.avgPrice : null,
      soldNewUnits: sold?.unitQuantity ?? 0,
      storesWithStock: new Set(listings.map((l) => l.sellerUsername)).size,
      skippedNonEur,
      error: null,
    };
  } catch (err) {
    return empty(err instanceof Error ? err.message : String(err));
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
];

/** URLs that are search or category listings, not a single product. */
const LISTING_URL = /\/(q|l|search|zoeken|suche|recherche|category|categorie|kategorie|collections)\/|[?&](q|query|search|k)=/i;

const MARKET_LANG: Record<string, string> = { BE: "nl", NL: "nl", DE: "de", FR: "fr", LU: "fr", AT: "de", ES: "es", IT: "it" };

export interface WebScan {
  offers: RawOffer[];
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
    return LISTING_URL.test(`${u.pathname}${u.search}`);
  } catch {
    return true;
  }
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
  } = { countries: ["BE", "NL", "DE"] }
): Promise<WebScan> {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) return {
      offers: [],
      unverified: [],
      queries: 0,
      pagesChecked: 0,
      aiChecked: 0,
      unlockerUsed: 0,
      unlockerEnabled: unlockerEnabled(),
      error: "BRAVE_SEARCH_API_KEY not set",
    };
  const doFetch = opts.fetcher ?? fetch;
  const base = setNumber.replace(/-\d+$/, "");
  const allow = (opts.hosts ?? []).map((h) => h.trim().toLowerCase().replace(/^www\./, "")).filter(Boolean);

  // 1. Candidate pages from search (one query per market). Only leads.
  const candidates = new Map<string, { url: string; host: string; title: string; country: string }>();
  let queries = 0;
  let lastError: string | null = null;
  for (const country of opts.countries.map((c) => c.toUpperCase())) {
    const lang = MARKET_LANG[country] ?? "en";
    const q = `LEGO ${base}${name ? ` ${name}` : ""}`;
    const url =
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=20` +
      `&country=${country}&search_lang=${lang}&result_filter=web`;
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
        if (isListingUrl(link)) continue;
        const k = link.split("#")[0];
        if (!candidates.has(k)) candidates.set(k, { url: link, host, title: String(r.title ?? "").replace(/<[^>]+>/g, ""), country });
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Prove every candidate on its live page.
  const list = [...candidates.values()].slice(0, opts.maxPages ?? 40);
  const budget = { remaining: Math.min(unlockerCap(), opts.unlockerMax ?? Infinity) };
  const checks = await mapLimit(list, 6, async (c) => ({
    c,
    v: await verifyPage(c.url, base, {
      ean: opts.ean,
      minPrice: opts.minPrice,
      maxPrice: opts.maxPrice,
      fetcher: opts.fetcher,
      country: c.country,
      unlockerBudget: budget,
    }),
  }));
  const unlockerUsed = checks.filter((x) => x.v.viaUnlocker).length;

  const offers: RawOffer[] = [];
  const unverified: Unverified[] = [];
  const seenShopPrice = new Set<string>();
  let aiChecked = 0;
  for (const { c, v } of checks) {
    const p = v.product;
    if (v.status !== "VERIFIED" || !p || !p.price) {
      unverified.push({ host: c.host, url: c.url, title: c.title, status: v.status, reason: v.reason });
      continue;
    }
    if (p.condition === "USED") {
      unverified.push({ host: c.host, url: c.url, title: c.title, status: "REJECTED", reason: "page says used" });
      continue;
    }
    const dedupe = `${c.host}|${p.price}`;
    if (seenShopPrice.has(dedupe)) continue;
    seenShopPrice.add(dedupe);

    let aiStatus: RawOffer["aiStatus"] = null;
    let evidence = `Live page${v.viaUnlocker ? " (loaded via unblocker)" : ""}, ${v.reason} (matched on ${v.matchedOn})`;
    if (aiEnabled() && p.availability !== "OUT_OF_STOCK" && v.pageText) {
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
        continue;
      }
      evidence += ` · ${ai.reason}`;
    }

    offers.push({
      source: "WEB",
      seller: c.host,
      host: c.host,
      country: c.country,
      url: v.finalUrl ?? c.url,
      title: p.name ?? v.pageTitle ?? c.title,
      askPrice: p.price,
      currency: "EUR",
      quantityAvailable: null,
      condition: "NEW",
      priceFrom: "PAGE",
      exactMatch: true,
      availability: p.availability,
      evidence,
      checkedAt: v.checkedAt,
      aiStatus,
    });
  }

  return {
    offers,
    unverified,
    queries,
    pagesChecked: list.length,
    aiChecked,
    unlockerUsed,
    unlockerEnabled: unlockerEnabled(),
    error: lastError,
  };
}
