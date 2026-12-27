/**
 * Marktplaats (NL) and 2dehands (BE): private and small-trader ads.
 *
 * Both run the same software. Their public search page carries its results as
 * data (__NEXT_DATA__): price, kind of price, condition, delivery, reserved or
 * not. We read that page, which robots.txt allows, and not the internal search
 * API, which it does not. A few pages per set, one after the other, and nothing
 * about the people who advertise (name, place) is kept.
 *
 * Ads are written by hand, so every one is judged on its words: it must be this
 * set, whole, by LEGO, for sale, at a price the seller states.
 */

import { fetchViaUnlockerBy, hasSetNumber, unlockerEnabled } from "./pageVerify";
import { conditionHint, isAccessory, isRental, lotWarnings } from "./listingText";
import type { RawOffer, Unverified } from "./sources";

const SITES = [
  { name: "2dehands", host: "www.2dehands.be", country: "BE" },
  { name: "Marktplaats", host: "www.marktplaats.nl", country: "NL" },
] as const;

/** 30 to 40 ads each; the search never gives more than a handful. */
const MAX_PAGES = 6;
/** Through the paid unblocker only the best matches are read. */
const MAX_PAGES_PAID = 2;

interface Ad {
  itemId: string;
  title: string;
  description?: string;
  categorySpecificDescription?: string;
  categoryId?: number;
  date?: string;
  priceInfo?: { priceCents?: number; priceType?: string };
  attributes?: Array<{ key: string; value?: string }>;
  location?: { countryName?: string };
  reserved?: boolean;
  /** kNN = "you may also like", not a hit. */
  searchType?: string;
  vipUrl?: string;
}

export interface AdSiteScan {
  site: string;
  host: string;
  /** Ads that name this set. */
  adsRead: number;
  offers: number;
  noPrice: number;
  /** False when not every ad was read: a missing ad then proves nothing. */
  complete: boolean;
  unlockerUsed: number;
  error: string | null;
}

export interface AdsScan {
  offers: RawOffer[];
  unverified: Unverified[];
  sites: AdSiteScan[];
}

export interface AdOptions {
  setName?: string | null;
  minPrice?: number | null;
  maxPrice?: number | null;
  /** The set's list price or value: a price far below it gets a warning. */
  anchor?: number | null;
}

const LEGO_CATEGORY = 611;
const COPY = /\b(?:lepin|mould king|kloon|clone|namaak|geen (?:echte |originele )?lego|niet van lego|alternatief voor)\b/i;
const COPY_IN_TEXT = /\b(?:lepin|mould king|kloon|namaak)\b/i;
const WANTED = /\b(?:gezocht|gevraagd|op zoek naar|ik zoek|wtb|wanted|cherche|recherche)\b/i;
const PARTS =
  /(?<!\b(?:met|incl\.?|inclusief|en|with|plus|alle|avec|et)\s(?:\w+\s)?)\b(?:minifig\w*|poppetjes?|figuren|handleiding|bouwbeschrijving|instructie\w*|boekje|onderdelen|losse|stickers?)\b|\b(?:alleen|enkel|lege|only|empty)\s(?:de\s|the\s)?(?:doos|omdoos|box)\b|\b(?:incompleet|niet compleet|onvolledig|zonder (?:mini\w*|figu\w*|poppet\w*|stickers?|standaard))\b/i;
const SEALED =
  /\b(?:ge-?seal\w*|sealed|in seal|seal|verzegeld\w*|misb|nisb|bnib|ongeopende?|(?:nooit|niet) (?:geopend|open geweest)|unopened|scellée?|nieuw in (?:de |originele |gesloten )*(?:doos|verpakking|omdoos))\b/i;
const BUILT =
  /\b(?:(?:eenmalig|(?:een|één|1)\s?(?:keer|x|maal)|ooit)\s+(?:\w+\s+){0,2}(?:gebouwd|opgebouwd|in elkaar)|(?:is|was|al|werd)\s+(?:op)?gebouwd|in elkaar gezet|gedemonteerd|(?:uitstekende|goede|nette|perfecte|prima) staat|compleet met (?:boekje|handleiding))\b/i;
const NO_PRICE: Record<string, string> = {
  FAST_BID: "no asking price, open to bids",
  SEE_DESCRIPTION: "price only in the ad's text",
  ON_REQUEST: "price on request",
  NOTK: "price to be agreed",
  EXCHANGE: "for exchange",
  FREE: "no asking price",
};

/** Other set numbers in a title: "10335 + 40729" is one price for two sets. */
function otherSets(title: string, setNumber: string): string[] {
  return [...title.matchAll(/(?<![\d.,])(\d{4,6})(?![\d.,]*\d)(?!\s*-?\s*(?:stuks|stukken|stukjes|delig|onderdelen|steentjes|stenen|pieces|pcs|parts|euro))/gi)]
    .map((m) => m[1])
    .filter((n) => n !== setNumber && !/^(?:19|20)\d{2}$/.test(n));
}

export type AdVerdict = { offer: RawOffer } | { noPrice: string } | { rejected: string } | { other: true };

/** Judges one ad. `other` = about something else, not worth mentioning. */
export function judgeAd(ad: Ad, setNumber: string, site: { name: string; host: string; country: string }, opts: AdOptions = {}, now = new Date()): AdVerdict {
  const title = ad.title ?? "";
  if (ad.searchType === "kNN" || !hasSetNumber(title, setNumber)) return { other: true };
  const text = `${title}. ${ad.categorySpecificDescription ?? ad.description ?? ""}`;
  const attr = (key: string) => ad.attributes?.find((a) => a.key === key)?.value ?? "";

  if (WANTED.test(title)) return { rejected: "someone looking for the set, not selling it" };
  if (isRental(title)) return { rejected: "rental, not for sale" };
  if (COPY.test(title) || COPY_IN_TEXT.test(text)) return { rejected: "a copy, not LEGO" };
  if (!/lego/i.test(title) && ad.categoryId !== LEGO_CATEGORY) return { rejected: "does not say it is LEGO" };
  if (isAccessory([title], opts.setName)) return { rejected: "an accessory for the set, not the set" };
  if (PARTS.test(title)) return { rejected: "parts of the set, or not complete" };
  if (otherSets(title, setNumber).length || /\b[2-9]\s?x\b/i.test(title)) return { rejected: "several sets for one price" };
  if (ad.reserved) return { rejected: "reserved for another buyer" };

  const type = ad.priceInfo?.priceType ?? "";
  const price = (ad.priceInfo?.priceCents ?? 0) / 100;
  if ((type !== "FIXED" && type !== "MIN_BID") || price <= 0) return { noPrice: NO_PRICE[type] ?? "no asking price" };
  if (opts.minPrice && price < opts.minPrice) return { rejected: `€${price} is implausibly low for this set (part, accessory or bait price)` };
  if (opts.maxPrice && price > opts.maxPrice) return { rejected: `€${price} is implausibly high for this set` };

  const sealed = SEALED.test(text);
  const saysNew = /^nieuw$|^neuf$/i.test(attr("condition"));
  // The words of the ad win over the box the seller ticked, in both directions.
  const condition = SEALED.test(title) || (saysNew && (sealed || !(conditionHint(text) || BUILT.test(text)))) ? "NEW" : "USED";
  const warnings = lotWarnings(text).filter((w) => w !== "Pick-up only");
  if (/^(?:ophalen|enlèvement)$/i.test(attr("delivery"))) warnings.push("Pick-up only");
  if (type === "MIN_BID") warnings.push("Open to bids from this price: the seller may want more");
  if (condition === "NEW" && !saysNew) warnings.push(`Title says sealed, but the ad is marked "${attr("condition") || "no condition"}"`);
  else if (condition === "NEW" && !sealed) warnings.push("Not stated as sealed");
  if (condition === "NEW" && opts.anchor && price < opts.anchor * 0.6) warnings.push("Very cheap for a new set: check the seller before paying");

  const url = new URL(ad.vipUrl ?? "/", `https://${site.host}`);
  return {
    offer: {
      source: "ADS",
      seller: `${site.name} ad`,
      lotId: ad.itemId,
      host: site.host.replace(/^www\./, ""),
      country: /belgi/i.test(ad.location?.countryName ?? "") ? "BE" : /neder|pays-bas/i.test(ad.location?.countryName ?? "") ? "NL" : site.country,
      url: `${url.origin}${url.pathname}`,
      title,
      askPrice: price,
      currency: "EUR",
      quantityAvailable: 1,
      condition,
      priceFrom: "LISTING",
      exactMatch: true,
      availability: "IN_STOCK",
      evidence: `${site.name} ad ${ad.itemId}${ad.date ? `, placed ${ad.date.toLowerCase()}` : ""}, ${type === "MIN_BID" ? "bids from" : "asking price"} €${price.toFixed(2)}, marked "${attr("condition") || "no condition"}" — excl. shipping`,
      checkedAt: now.toISOString(),
      aiStatus: null,
      warnings,
    },
  };
}

/** The search results inside a page, or null when it is not a results page. */
export function adsFromPage(html: string): { ads: Ad[]; pages: number } | null {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    const s = JSON.parse(m[1])?.props?.pageProps?.searchRequestAndResponse;
    if (!s || s.hasErrors || !Array.isArray(s.listings)) return null;
    return { ads: s.listings, pages: Number(s.maxAllowedPageNumber) || 1 };
  } catch {
    return null;
  }
}

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml",
  "Accept-Language": "nl-BE,nl;q=0.9,en;q=0.8",
};

export async function scanAds(
  setNumber: string,
  opts: AdOptions & {
    fetcher?: typeof fetch;
    /** Cap on paid unblocker loads, used only when a site refuses our server. */
    unlockerMax?: number;
    /** See VerifyOptions.answerBy. */
    answerBy?: number;
    /** Only these shops, when the user names some. */
    hosts?: string[];
  } = {}
): Promise<AdsScan> {
  const doFetch = opts.fetcher ?? fetch;
  const only = (opts.hosts ?? []).map((h) => h.trim().toLowerCase().replace(/^www\./, "")).filter(Boolean);
  const sites = SITES.filter((s) => !only.length || only.some((h) => s.host.endsWith(h)));
  let paidLeft = opts.unlockerMax ?? Infinity;

  const readSite = async (site: (typeof SITES)[number]) => {
    const scan: AdSiteScan = { site: site.name, host: site.host.replace(/^www\./, ""), adsRead: 0, offers: 0, noPrice: 0, complete: false, unlockerUsed: 0, error: null };
    let paid = false;
    const load = async (page: number) => {
      const url = `https://${site.host}/q/lego+${encodeURIComponent(setNumber)}/${page > 1 ? `p/${page}/` : ""}`;
      let why = "";
      if (!paid) {
        try {
          const res = await doFetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12_000) });
          const found = res.ok ? adsFromPage(await res.text()) : null;
          if (found) return found;
          why = res.ok ? "the page came without results" : `HTTP ${res.status}`;
        } catch (err) {
          why = /timeout|abort/i.test(String(err)) ? "no answer within 12 s" : "could not be reached";
        }
        if (!unlockerEnabled()) throw new Error(why);
        paid = true;
      }
      if (paidLeft <= 0) throw new Error(`${why || "refuses our server"}; unblocker limit reached`);
      paidLeft--;
      scan.unlockerUsed++;
      const r = await fetchViaUnlockerBy(opts.answerBy, url, { country: site.country, fetcher: opts.fetcher });
      const found = r.ok ? adsFromPage(r.html) : null;
      if (!found) throw new Error(r.error ?? "the page came without results");
      return found;
    };

    const ads = new Map<string, Ad>();
    try {
      for (let page = 1, last = 1; page <= last; page++) {
        const r = await load(page);
        const hits = r.ads.filter((a) => a.searchType !== "kNN");
        hits.forEach((a) => ads.set(a.itemId, a));
        const all = hits.length ? r.pages : page;
        last = Math.min(all, paid ? MAX_PAGES_PAID : MAX_PAGES);
        scan.complete = page >= all;
      }
    } catch (err) {
      // What was read before the failure still counts.
      scan.complete = false;
      scan.error = `${site.name}: ${err instanceof Error ? err.message : String(err)}`;
    }
    return { site, scan, ads };
  };

  const offers: RawOffer[] = [];
  const unverified: Unverified[] = [];
  const seen = new Set<string>();
  const read = await Promise.all(sites.map(readSite));
  for (const { site, scan, ads } of read) {
    for (const ad of ads.values()) {
      const v = judgeAd(ad, setNumber, site, opts);
      if ("other" in v) continue;
      scan.adsRead++;
      // Many ads run on both sites under the same number.
      if (seen.has(ad.itemId)) continue;
      seen.add(ad.itemId);
      if ("offer" in v) {
        offers.push(v.offer);
        scan.offers++;
        continue;
      }
      if ("noPrice" in v) scan.noPrice++;
      const url = `https://${site.host}${(ad.vipUrl ?? "/").split("?")[0]}`;
      unverified.push({ host: scan.host, url, title: ad.title, status: "noPrice" in v ? "NO_DATA" : "REJECTED", reason: "noPrice" in v ? v.noPrice : v.rejected });
    }
  }
  return { offers, unverified, sites: read.map((r) => r.scan) };
}
