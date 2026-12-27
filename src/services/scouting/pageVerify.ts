/**
 * Live page verification for web offers.
 *
 * A search result is only a lead. An offer is shown with a price ONLY when
 * the product page itself was fetched just now and its structured product
 * data (schema.org JSON-LD, microdata or product meta tags — the data shops
 * publish for Google Shopping) proves all of:
 *   - it is this exact set (set number in the product name / SKU / MPN, or
 *     the EAN matches),
 *   - the price, in EUR,
 *   - the availability (in stock / out of stock),
 *   - the condition when the page states it.
 * Accessories "for" the set (light kits, display cases), rental shops and
 * bundles name the same set number, so they are rejected explicitly.
 * Anything that cannot be proven is not priced. Pages that refuse automated
 * access (bot protection) are listed as "could not verify" with no price.
 */

import { visibleText } from "./aiVerify";
import { conditionHint, isAccessory, isBundle, isRental } from "./listingText";

export interface PageProduct {
  name: string | null;
  sku: string | null;
  mpn: string | null;
  gtin: string | null;
  price: number | null;
  currency: string | null;
  availability: "IN_STOCK" | "OUT_OF_STOCK" | "PREORDER" | "UNKNOWN";
  condition: "NEW" | "USED" | "UNKNOWN";
  source: "JSON-LD" | "MICRODATA" | "META" | "SHOP HTML";
  brand?: string | null;
  /** Delivery cost the shop states for this offer (EUR), when it publishes one. */
  shipping?: number | null;
}

export interface Verification {
  /** Visible page text, kept in memory only for the optional AI check. */
  pageText?: string;
  availability?: PageProduct["availability"];
  status: "VERIFIED" | "REJECTED" | "BLOCKED" | "NO_DATA";
  httpStatus: number | null;
  finalUrl: string | null;
  product: PageProduct | null;
  pageTitle: string | null;
  matchedOn: string | null;
  reason: string;
  checkedAt: string;
  /** True when the page was loaded through the paid unblocker. */
  viaUnlocker?: boolean;
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/[^\d.,]/g, "").replace(/[.,]+$/, "");
  if (!s) return null;
  // "1.299" in European notation is 1299, not 1.30.
  if (/^\d\.\d{3}$/.test(s)) s = s.replace(".", "");
  const c = s.lastIndexOf(","), d = s.lastIndexOf(".");
  if (c > -1 && d > -1) s = c > d ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (c > -1) s = s.length - c - 1 <= 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function availabilityOf(v: unknown): PageProduct["availability"] {
  const s = String(v ?? "").toLowerCase();
  if (!s) return "UNKNOWN";
  if (/outofstock|soldout|discontinued|out of stock|sold out/.test(s)) return "OUT_OF_STOCK";
  if (/preorder|presale|backorder/.test(s)) return "PREORDER";
  if (/instock|limitedavailability|onlineonly|instoreonly|in stock/.test(s)) return "IN_STOCK";
  return "UNKNOWN";
}

function conditionOf(v: unknown): PageProduct["condition"] {
  const s = String(v ?? "").toLowerCase();
  if (/used|refurbished|damaged/.test(s)) return "USED";
  if (/new/.test(s)) return "NEW";
  return "UNKNOWN";
}

const str = (v: unknown): string | null => {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number") return String(v);
  return null;
};

type Node = Record<string, unknown>;
const asList = (x: unknown): Node[] => (Array.isArray(x) ? x.flatMap(asList) : x && typeof x === "object" ? [x as Node] : []);

/** Links to OTHER products: their prices must never be read as this page's price. */
const OTHER_PRODUCTS = new Set(["isRelatedTo", "isSimilarTo", "isAccessoryOrSparePartFor", "isConsumableFor", "itemListElement", "review", "reviews", "offers"]);

function parseJsonLd(body: string): unknown {
  const clean = body
    .replace(/^\s*(?:\/\/\s*)?(?:<!\[CDATA\[|<!--)/, "")
    .replace(/(?:\/\/\s*)?(?:\]\]>|-->)\s*$/, "")
    .trim();
  const attempts = [clean, clean.replace(/[\u0000-\u001f]+/g, " "), clean.replace(/[\u0000-\u001f]+/g, " ").replace(/,\s*([}\]])/g, "$1")];
  for (const t of attempts) {
    try {
      return JSON.parse(t);
    } catch {
      /* next attempt */
    }
  }
  return null;
}

/** The selling price inside priceSpecification (WooCommerce sends a list; list prices are skipped). */
function specOf(offer: Node): Node {
  const specs = asList(offer.priceSpecification);
  return specs.find((x) => !/ListPrice|StrikethroughPrice|SRP|MSRP/i.test(String(x.priceType ?? "")) && num(x.price) !== null) ?? {};
}

/** Cheapest stated EUR delivery cost to `country` (a rate without a destination counts for every country). */
function shippingOf(offer: Node, country: string | null): number | null {
  const rates: number[] = [];
  for (const d of asList(offer.shippingDetails)) {
    const to = asList(d.shippingDestination).flatMap((x) => (Array.isArray(x.addressCountry) ? x.addressCountry : [x.addressCountry]));
    const known = to.map((c) => (typeof c === "string" ? c : str((c as Node | null)?.name)))
      .filter((c): c is string => !!c)
      .map((c) => c.toUpperCase());
    if (known.length && (!country || !known.includes(country.toUpperCase()))) continue;
    for (const r of asList(d.shippingRate)) {
      const v = num(r.value);
      if (v !== null && v >= 0 && (!r.currency || r.currency === "EUR")) rates.push(v);
    }
  }
  return rates.length ? Math.min(...rates) : null;
}

/** All products with offers found in JSON-LD blocks (nested in @graph, mainEntity, ProductGroup variants…). */
export function productsFromJsonLd(html: string, shipTo: string | null = null): PageProduct[] {
  const out: PageProduct[] = [];
  const blocks = html.match(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script>/gi) ?? [];
  for (const block of blocks) {
    const stack: unknown[] = [parseJsonLd(block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, ""))];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        stack.push(...node);
        continue;
      }
      if (!node || typeof node !== "object") continue;
      const o = node as Node;
      for (const [k, v] of Object.entries(o)) if (v && typeof v === "object" && !OTHER_PRODUCTS.has(k)) stack.push(v);
      if (!/Product/i.test(JSON.stringify(o["@type"] ?? ""))) continue;
      const list: Node[] = [];
      const pushOffers = (x: unknown) => {
        for (const r of asList(x)) {
          // An AggregateOffer that lists its offers is only a container: read the offers, not its "from" price.
          if (r.offers) pushOffers(r.offers);
          else list.push(r);
        }
      };
      pushOffers(o.offers);
      const gtin = str(o.gtin13) ?? str(o.gtin) ?? str(o.gtin12) ?? str(o.gtin14) ?? str(o.gtin8) ?? str(o.ean);
      const brand = str(o.brand) ?? str(asList(o.brand)[0]?.name);
      for (const off of list) {
        const spec = specOf(off);
        const price = num(off.price ?? spec.price ?? off.lowPrice);
        if (price === null) continue;
        out.push({
          name: str(o.name) ?? str(off.name),
          sku: str(o.sku) ?? str(off.sku),
          mpn: str(o.mpn) ?? str(off.mpn),
          gtin: gtin ?? str(off.gtin13) ?? str(off.gtin),
          price,
          currency: (str(off.priceCurrency) ?? str(spec.priceCurrency))?.toUpperCase() ?? null,
          availability: availabilityOf(off.availability),
          condition: conditionOf(off.itemCondition ?? o.itemCondition),
          source: "JSON-LD",
          brand,
          shipping: shippingOf(off, shipTo),
        });
      }
    }
  }
  return out;
}

/** itemprop microdata and product:price meta tags, as a fallback. */
export function productsFromMarkup(html: string): PageProduct[] {
  const attr = (re: RegExp) => {
    const m = html.match(re);
    return m ? m[1] : null;
  };
  const metaContent = (names: string) =>
    attr(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["'](?:${names})["'][^>]*content=["']([^"']+)["']`, "i")) ??
    attr(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["'](?:${names})["']`, "i"));

  const price = num(metaContent("product:price:amount|og:price:amount") ?? metaContent("price") ?? attr(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i) ?? attr(/itemprop=["']price["'][^>]*>\s*([^<]*\d[^<]*)</i));
  if (price === null) return [];
  const currency = (metaContent("product:price:currency|og:price:currency") ?? metaContent("priceCurrency") ?? attr(/itemprop=["']priceCurrency["'][^>]*content=["']([^"']+)["']/i))?.toUpperCase() ?? null;
  const avail = metaContent("product:availability|og:availability") ?? attr(/itemprop=["']availability["'][^>]*(?:href|content)=["']([^"']+)["']/i);
  return [
    {
      name: metaContent("og:title") ?? pageTitle(html),
      sku: attr(/itemprop=["']sku["'][^>]*content=["']([^"']+)["']/i),
      mpn: attr(/itemprop=["']mpn["'][^>]*content=["']([^"']+)["']/i),
      gtin: attr(/itemprop=["']gtin1?3?["'][^>]*content=["']([^"']+)["']/i),
      price,
      currency,
      availability: availabilityOf(avail),
      condition: conditionOf(metaContent("product:condition|og:condition")),
      source: metaContent("product:price:amount|og:price:amount") ? "META" : "MICRODATA",
    },
  ];
}

/**
 * WooCommerce product pages whose theme publishes no structured data: the
 * price and stock printed in the product summary itself.
 */
export function productsFromShopHtml(html: string): PageProduct[] {
  if (!/<body[^>]*\bsingle-product\b/i.test(html)) return [];
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const name = h1 ? visibleText(h1[0]) : pageTitle(html);
  const block = html.match(/<p[^>]*class=["'][^"']*\bprice\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1];
  if (!block) return [];
  const amounts = [...(block.match(/<ins[\s\S]*?<\/ins>/i)?.[0] ?? block.replace(/<del[\s\S]*?<\/del>/gi, "")).matchAll(/<bdi>([\s\S]*?)<\/bdi>/gi)];
  if (amounts.length !== 1) return []; // a price range has no single price
  const text = visibleText(amounts[0][1]);
  const price = num(text);
  if (price === null) return [];
  const stock = html.match(/<p[^>]*class=["'][^"']*\bstock\b[^"']*\b(in-stock|out-of-stock|available-on-backorder)\b/i)?.[1]?.toLowerCase();
  return [
    {
      name,
      sku: null,
      mpn: null,
      gtin: null,
      price,
      currency: /€|EUR/.test(text) ? "EUR" : /\$|USD/.test(text) ? "USD" : /£|GBP/.test(text) ? "GBP" : "UNKNOWN",
      availability:
        stock === "out-of-stock" ? "OUT_OF_STOCK" : stock === "available-on-backorder" ? "PREORDER" : stock === "in-stock" || /single_add_to_cart_button/.test(html) ? "IN_STOCK" : "UNKNOWN",
      condition: "UNKNOWN",
      source: "SHOP HTML",
    },
  ];
}

export function pageTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, " ").replace(/&amp;/g, "&").trim().slice(0, 200) : null;
}

/** Whole-number match: "10335" in "LEGO 10335 Endurance" but not in "103351". */
export function hasSetNumber(text: string | null | undefined, setNumber: string): boolean {
  if (!text) return false;
  // "3011 pieces" is a piece count, not set 3011.
  return new RegExp(`(^|[^0-9])${setNumber}(?![0-9])(?!\\s?-?(?:pcs|pieces|pi[eè]ces|stukjes|stenen|onderdelen|teile|steine|delig|teilig)\\b)`, "i").test(text);
}

const COMPARISON_SITE = /preisvergleich|prijsvergelijk|prijzen vergelijken|price comparison|comparateur de prix|vergelijk prijzen/i;

const SOLD_OUT_TEXT =
  /(?:niet|nicht) (?:meer |mehr )?(?:op voorraad|leverbaar|beschikbaar|verfügbar|lieferbar|auf lager)|uitverkocht|ausverkauft|vergriffen|épuisé|rupture de stock|out of stock|sold out/gi;
const IN_STOCK_TEXT =
  /(?<!niet )(?<!niet meer )(?:op voorraad|direct leverbaar)|(?<!nicht )(?<!nicht mehr )(?:auf lager|sofort (?:verfügbar|lieferbar|versandfertig))|\ben stock\b|(?<!not )(?<!back )\bin stock\b/gi;

/** Phrase counted in the text, ignoring filter facets like "Niet leverbaar (373)". */
function says(text: string, re: RegExp): boolean {
  for (const m of text.matchAll(re)) if (!/^\s*\(\d+\)/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 8))) return true;
  return false;
}

/**
 * The part of the page about this product: from its heading on. "Sold out"
 * under a related product further down says nothing about this one.
 */
export function productZone(html: string, max = 1500): string {
  const h1 = html.search(/<h1[\s>]/i);
  return visibleText(h1 >= 0 ? html.slice(h1) : html, h1 >= 0 ? max : 60_000);
}

/** Pages that are only a loading shell or bot check have next to no text. */
const SHELL_TEXT = 400;

const BOT_WALL = /captcha|human verification|are you a robot|access denied|just a moment|cf-browser-verification|challenge-platform|px-captcha|datadome/i;

/**
 * Decides whether the page proves an offer for `setNumber`.
 * Pure: takes the HTML, so it can be tested on real pages.
 */
export interface JudgeOptions {
  ean?: string | null;
  minPrice?: number | null;
  maxPrice?: number | null;
  /** Official set name, so a set that is itself a "display stand" is not taken for an accessory. */
  setName?: string | null;
  /** Condition wanted; NEW skips used offers on a page that sells both. Default NEW. */
  condition?: "NEW" | "USED" | "ANY";
  /** Buyer's country, to read the shop's stated delivery cost. */
  shipTo?: string | null;
  url?: string | null;
}

const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").replace(/^0+/, "");

export function judgePage(html: string, setNumber: string, opts: JudgeOptions = {}): Omit<Verification, "httpStatus" | "finalUrl" | "checkedAt"> {
  const title = pageTitle(html);
  const fromJsonLd = productsFromJsonLd(html, opts.shipTo ?? null);
  const markup = productsFromMarkup(html);
  const fromMarkup = markup.length ? markup : productsFromShopHtml(html);
  const candidates = [...fromJsonLd, ...fromMarkup];
  const reject = (reason: string, product: PageProduct | null = null, matchedOn: string | null = null) =>
    ({ status: "REJECTED" as const, product, pageTitle: title, matchedOn, reason });
  if (COMPARISON_SITE.test(`${title ?? ""} ${candidates.map((c) => c.name ?? "").join(" ")}`)) return reject("price-comparison page, not a shop");
  if (isRental(title, opts.url ?? null)) return reject("rental, not for sale");
  if (candidates.length === 0) {
    const text = visibleText(html, SHELL_TEXT + 1);
    const wall = html.length < 30000 && BOT_WALL.test(html);
    const shell = text.length < SHELL_TEXT;
    return {
      status: wall || shell ? "BLOCKED" : "NO_DATA",
      product: null,
      pageTitle: title,
      matchedOn: null,
      reason: wall ? "the shop blocks automated checks" : shell ? "the page came back empty for an automated check" : "no machine-readable price on the page",
    };
  }

  const ean = digits(opts.ean);
  const names = new Set(fromJsonLd.map((p) => p.name));
  const matchOf = (p: PageProduct): string | null => {
    if (ean && digits(p.gtin) === ean) return "EAN";
    if (hasSetNumber(p.name, setNumber)) return "product name";
    if (hasSetNumber(p.sku, setNumber) || hasSetNumber(p.mpn, setNumber)) return "SKU/MPN";
    // Shops such as LEGO.com name the product without its number; the page title carries it.
    if (names.size === 1 && hasSetNumber(title, setNumber) && !/\d{4,}/.test(p.name ?? "")) return "page title";
    return null;
  };
  // Two different LEGO barcodes are two different products. A US barcode (UPC)
  // next to a European one is the same product sold in two regions.
  const LEGO_EAN = /^570\d{10}$/;
  const otherBarcode = (p: PageProduct) => LEGO_EAN.test(ean) && LEGO_EAN.test(digits(p.gtin)) && digits(p.gtin) !== ean;

  const matchIn = (list: PageProduct[]) => list.map((p) => ({ p, on: matchOf(p) })).filter((x) => x.on !== null && !(x.on !== "EAN" && otherBarcode(x.p)));
  // The shop's JSON-LD is authoritative; meta tags are only a fallback.
  const ldMatched = matchIn(fromJsonLd);
  const matched = ldMatched.length ? ldMatched : matchIn(fromMarkup);

  if (matched.length === 0) {
    const other = candidates[0];
    const wrongEan = candidates.find((p) => matchOf(p) !== null && otherBarcode(p));
    if (wrongEan) return reject(`page names set ${setNumber} but carries another product's barcode (${wrongEan.gtin})`, wrongEan);
    return reject(`page sells "${(other.name ?? "another product").slice(0, 60)}", not set ${setNumber}`, other);
  }
  const first = matched[0];
  if (isAccessory([first.p.name, first.on === "page title" ? title : null, first.p.brand], opts.setName))
    return reject(`"${(first.p.name ?? "").slice(0, 60)}" is an accessory for the set, not the set`, first.p, first.on);
  if (isBundle(first.p.name, setNumber)) return reject("bundle of several sets — price is not for this set alone", first.p, first.on);

  const eurs = matched.filter((x) => !x.p.currency || x.p.currency === "EUR");
  if (eurs.length === 0) return reject(`priced in ${first.p.currency}, not EUR`, first.p, first.on);

  const wanted = opts.condition ?? "NEW";
  const conditioned = eurs.map((x) => ({ ...x, p: { ...x.p, condition: conditionHint(x.p.name) === "USED" ? ("USED" as const) : x.p.condition } }));
  const right = conditioned.filter((x) => wanted === "ANY" || (wanted === "USED") === (x.p.condition === "USED"));
  if (right.length === 0) return reject(wanted === "USED" ? "sold new, not used" : "page says used", conditioned[0].p, conditioned[0].on);

  // Prefer an in-stock offer, then the lowest price. A stated "out of stock"
  // outranks "not stated", so we never present a sold-out page as unknown.
  right.sort((a, b) => {
    const rank = (x: PageProduct) => (x.availability === "IN_STOCK" ? 0 : x.availability === "PREORDER" ? 1 : x.availability === "OUT_OF_STOCK" ? 2 : 3);
    return rank(a.p) - rank(b.p) || (a.p.price ?? 0) - (b.p.price ?? 0);
  });
  const best = right[0];
  const price = best.p.price ?? 0;
  // The visible text beside the product settles what the data leaves open, and
  // overrules "in stock" data when it plainly says sold out (stale cache).
  const zone = productZone(html);
  const textSoldOut = says(zone, SOLD_OUT_TEXT);
  const textInStock = says(zone, IN_STOCK_TEXT);
  let stockNote = "";
  if (best.p.availability === "IN_STOCK" && textSoldOut && !textInStock) {
    best.p = { ...best.p, availability: "UNKNOWN" };
    stockNote = " · page text also says sold out — check";
  } else if (best.p.availability === "UNKNOWN" && textSoldOut !== textInStock) {
    best.p = { ...best.p, availability: textInStock ? "IN_STOCK" : "OUT_OF_STOCK" };
    stockNote = " (from the page text)";
  }
  if (price <= 0) return reject("page shows no price (0)", best.p, best.on);
  if (opts.minPrice && price < opts.minPrice) return reject(`€${price} is implausibly low for this set (accessory, part or placeholder price)`, best.p, best.on);
  if (opts.maxPrice && price > opts.maxPrice) return reject(`€${price} is implausibly high for this set`, best.p, best.on);

  return {
    status: "VERIFIED",
    product: { ...best.p, currency: "EUR" },
    pageTitle: title,
    matchedOn: best.on,
    reason: `${best.p.source}: "${(best.p.name ?? title ?? "").slice(0, 70)}" · €${price.toFixed(2)} · ${best.p.availability.toLowerCase().replace("_", " ")}${stockNote}`,
  };
}

export interface VerifyOptions extends JudgeOptions {
  fetcher?: typeof fetch;
  /** Market the page was found in (BE, NL, DE…); the unblocker loads it from there. */
  country?: string | null;
  /** Shared per-scan cap on paid unblocker loads. Omitted = no cap. */
  unlockerBudget?: { remaining: number };
  /** Time (ms since 1970) at which a waiting person gets the answers there are. Omitted = wait for every page. */
  answerBy?: number;
}

/* ------------------------------------------------------------------ */
/* Unblocker (Bright Data Web Unlocker)                                */
/* ------------------------------------------------------------------ */

/** True when SCRAPER_API_KEY is set: blocked shops are re-loaded through Bright Data. */
export function unlockerEnabled(): boolean {
  return Boolean(process.env.SCRAPER_API_KEY?.trim());
}

export interface UnlockerResult {
  ok: boolean;
  /** Status of the shop's own answer when it answered, else of Bright Data's. */
  status: number;
  html: string;
  error: string | null;
}

/** Bright Data's Fetch API: the same unblocking, without a Web Unlocker zone or a payment method. */
const FETCH_API = "https://api.brightdata.com/datasets/v3";
const FETCH_API_DATASET = "gd_m6gjtfmeh43we6cqc";
const FETCH_API_MAX_MS = 150_000;
/** Until when to go straight to the Fetch API, because the account has no usable Web Unlocker. */
let useFetchApiUntil = 0;

/** The account has no Web Unlocker: no zone with this name, or no access to the product. */
const noUnlocker = (r: UnlockerResult) => !r.ok && (r.status === 401 || /zone.*not[ _]found|customer not found/i.test(r.error ?? ""));

/**
 * Loads a page through Bright Data (residential IPs, real browser fingerprint,
 * CAPTCHA handling). Returns the page's raw HTML. Uses the Web Unlocker zone;
 * an account without one is served by the slower Fetch API.
 * A quick temporary failure is tried once more.
 */
export async function fetchViaUnlocker(url: string, opts: { country?: string | null; fetcher?: typeof fetch } = {}): Promise<UnlockerResult> {
  if (Date.now() < useFetchApiUntil) return withRetry(() => fetchApiRequest(url, opts));
  const r = await withRetry(() => unlockerRequest(url, opts));
  if (!noUnlocker(r)) return r;
  const viaFetchApi = await withRetry(() => fetchApiRequest(url, opts));
  if (viaFetchApi.ok) useFetchApiUntil = Date.now() + 3600 * 1000;
  // Refused as well: the account or key is the problem, and the first answer says so best.
  return [400, 401, 402, 403].includes(viaFetchApi.status) ? r : viaFetchApi;
}

/** Loads somebody stopped waiting for: the answer is kept a while for the next one who asks. */
const lateLoads = new Map<string, Promise<UnlockerResult>>();
const LATE_KEEP_MS = 10 * 60 * 1000;
export const STILL_LOADING = "still loading, search again in a minute to see it";

/**
 * fetchViaUnlocker for a person who is waiting: gives up at `answerBy`, so one
 * slow shop cannot hold up a whole search. The load goes on in the background
 * and the next search gets its answer at once, without paying for it twice.
 */
export async function fetchViaUnlockerBy(answerBy: number | undefined, url: string, opts: { country?: string | null; fetcher?: typeof fetch } = {}): Promise<UnlockerResult> {
  if (!answerBy) return fetchViaUnlocker(url, opts);
  const id = `${opts.country?.toUpperCase() ?? ""} ${url}`;
  const load = lateLoads.get(id) ?? fetchViaUnlocker(url, opts);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), Math.max(0, answerBy - Date.now()))));
  const r = await Promise.race([load, late]);
  clearTimeout(timer);
  if (r) {
    lateLoads.delete(id);
    return r;
  }
  if (!lateLoads.has(id)) {
    lateLoads.set(id, load);
    const forget = () => lateLoads.get(id) === load && lateLoads.delete(id);
    void load.then((x) => (x.ok ? void setTimeout(forget, LATE_KEEP_MS).unref?.() : forget()));
  }
  return { ok: false, status: 0, html: "", error: STILL_LOADING };
}

async function withRetry(request: () => Promise<UnlockerResult>): Promise<UnlockerResult> {
  const started = Date.now();
  const first = await request();
  const temporary = !first.ok && (first.status === 0 || first.status === 429 || first.status >= 500);
  if (!temporary || Date.now() - started > 25_000) return first;
  if (first.status === 429) await new Promise((r) => setTimeout(r, 3000));
  return request();
}

/**
 * Docs: POST /datasets/v3/scrape answers with the records, or after a minute
 * with 202 and a snapshot_id to collect them later.
 */
async function fetchApiRequest(url: string, opts: { country?: string | null; fetcher?: typeof fetch }): Promise<UnlockerResult> {
  const fail = (status: number, error: string): UnlockerResult => ({ ok: false, status, html: "", error });
  const key = process.env.SCRAPER_API_KEY?.trim();
  if (!key) return fail(0, "SCRAPER_API_KEY not set");
  const doFetch = opts.fetcher ?? fetch;
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const deadline = Date.now() + FETCH_API_MAX_MS;
  try {
    let res = await doFetch(`${FETCH_API}/scrape?dataset_id=${FETCH_API_DATASET}&format=json&include_errors=true`, {
      method: "POST",
      headers,
      body: JSON.stringify({ input: [{ url, ...(opts.country ? { country: opts.country.toUpperCase() } : {}) }] }),
      signal: AbortSignal.timeout(75_000),
    });
    let snapshot: string | null = null;
    while (res.status === 202) {
      const waiting = await res.json().catch(() => null);
      snapshot = snapshot ?? (typeof waiting?.snapshot_id === "string" ? waiting.snapshot_id : null);
      if (!snapshot || Date.now() > deadline) return fail(0, "Bright Data did not answer in time");
      const wait = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Math.min(10, wait > 0 ? wait : 5) * 1000));
      res = await doFetch(`${FETCH_API}/snapshot/${encodeURIComponent(snapshot)}?format=json`, { headers, signal: AbortSignal.timeout(30_000) });
    }
    const text = await res.text();
    if (!res.ok) {
      const detail = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
      return fail(res.status, `Bright Data HTTP ${res.status}${detail ? `: ${detail}` : ""}${res.status === 401 ? " — check SCRAPER_API_KEY" : ""}`);
    }
    const parsed: unknown = JSON.parse(text);
    const record = (Array.isArray(parsed) ? parsed[0] : parsed) as { page_html?: unknown; error?: unknown; error_code?: unknown } | undefined;
    if (typeof record?.page_html === "string" && record.page_html) return { ok: true, status: 200, html: record.page_html.slice(0, 2_500_000), error: null };
    const why = [record?.error_code, record?.error].filter((x) => typeof x === "string").join(": ");
    if (/dead_page|\b404\b|\b410\b/i.test(why)) return fail(404, "page no longer exists");
    return fail(502, `Bright Data could not load the page${why ? ` (${why.slice(0, 100)})` : ""}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fail(0, /timeout|abort/i.test(msg) ? "Bright Data did not answer in time" : `Bright Data: ${msg.slice(0, 80)}`);
  }
}

/**
 * Docs: POST https://api.brightdata.com/request {zone, url, format:"raw"}.
 * A shop's own 4xx/5xx arrives as is, or as 200 with x-brd-status-code; without
 * an x-brd-error header the answer is the shop's.
 */
async function unlockerRequest(url: string, opts: { country?: string | null; fetcher?: typeof fetch }): Promise<UnlockerResult> {
  const key = process.env.SCRAPER_API_KEY?.trim();
  if (!key) return { ok: false, status: 0, html: "", error: "SCRAPER_API_KEY not set" };
  const zone = process.env.SCRAPER_ZONE?.trim() || "web_unlocker1";
  const doFetch = opts.fetcher ?? fetch;
  const body: Record<string, string> = { zone, url, format: "raw" };
  if (opts.country) body.country = opts.country.toLowerCase();
  try {
    const res = await doFetch("https://api.brightdata.com/request", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    const brdError = res.headers.get("x-brd-error") ?? res.headers.get("x-brd-err-msg") ?? res.headers.get("x-luminati-error");
    const siteStatus = Number(res.headers.get("x-brd-status-code")) || res.status;
    if (!brdError && (siteStatus === 404 || siteStatus === 410)) return { ok: false, status: siteStatus, html: "", error: "page no longer exists" };
    if (!res.ok || brdError || siteStatus >= 400) {
      const status = res.ok ? siteStatus : res.status;
      const detail = (brdError ?? text.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 120);
      const hint =
        status === 401 || (status === 403 && brdError) || /invalid token|customer not found|credentials/i.test(detail)
          ? " — check SCRAPER_API_KEY"
          : /zone/i.test(detail)
            ? ` — check SCRAPER_ZONE (now "${zone}")`
            : "";
      return { ok: false, status, html: "", error: `Bright Data HTTP ${status}${detail ? `: ${detail}` : ""}${hint}` };
    }
    return { ok: true, status: siteStatus, html: text.slice(0, 2_500_000), error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 0, html: "", error: /timeout|abort/i.test(msg) ? "Bright Data did not answer within 60 s" : `Bright Data: ${msg.slice(0, 80)}` };
  }
}

/**
 * A fetch() that goes through the unblocker, as a visitor from `country`.
 * Throws when the unblocker fails, so callers never mistake an error page for data.
 */
export function unlockerFetch(country: string, fetcher?: typeof fetch, answerBy?: number): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url: string) => {
    const r = await fetchViaUnlockerBy(answerBy, url, { country, fetcher });
    if (!r.ok) throw new Error(r.status === 404 ? `Bright Data HTTP 404 for ${new URL(url).hostname}` : r.error ?? "unblocker failed");
    let type = "text/html; charset=utf-8";
    try {
      JSON.parse(r.html);
      type = "application/json";
    } catch {
      /* not JSON */
    }
    return new Response(r.html, { status: 200, headers: { "content-type": type } });
  };
}

/** Catawiki's terms forbid automated reading and we sell there. */
const OFF_LIMITS = /^https?:\/\/(?:[^/]*\.)?catawiki\.[a-z.]+(?:\/|$)/i;

/** True when a product URL ended up on the shop's home page: the product was removed. */
function landedOnHome(requested: string, final: string): boolean {
  try {
    const home = /^\/(?:[a-z]{2}(?:[-_][a-z]{2})?\/?)?$/i;
    return !home.test(new URL(requested).pathname) && home.test(new URL(final).pathname);
  } catch {
    return false;
  }
}

/**
 * Shopify shops show the currency of the visitor's country, and our server is
 * not in Belgium. The same page asked for as a visitor from `country` is in EUR.
 */
function shopifyInCountry(url: string, html: string, country: string | null | undefined): string | null {
  if (!/cdn\.shopify\.com|\/cdn\/shop\/|Shopify\.shop/i.test(html)) return null;
  const u = new URL(url);
  if (u.searchParams.has("country")) return null;
  u.searchParams.set("country", (country ?? "BE").toUpperCase());
  return u.toString();
}

/**
 * Fetches the page now and judges it. Never throws.
 * If the shop blocks the direct request and SCRAPER_API_KEY is set, the page is
 * loaded again through the unblocker and judged with exactly the same rules.
 */
export async function verifyPage(url: string, setNumber: string, opts: VerifyOptions = {}): Promise<Verification> {
  return (await startVerify(url, setNumber, opts)).result;
}

/**
 * verifyPage in two steps: resolves once our own server is done with the page.
 * The unblocker, which waits on Bright Data for up to minutes, then runs in `result`.
 */
export async function startVerify(url: string, setNumber: string, opts: VerifyOptions = {}): Promise<{ result: Promise<Verification> }> {
  if (OFF_LIMITS.test(url))
    return { result: Promise.resolve({ status: "REJECTED", httpStatus: null, finalUrl: url, product: null, pageTitle: null, matchedOn: null, reason: "this site does not allow automated reading", checkedAt: new Date().toISOString() }) };
  const direct = await verifyDirect(url, setNumber, opts);
  if (direct.status !== "BLOCKED" || !unlockerEnabled()) return { result: Promise.resolve(direct) };
  return { result: verifyUnblocked(direct, url, setNumber, opts) };
}

async function verifyUnblocked(direct: Verification, url: string, setNumber: string, opts: VerifyOptions): Promise<Verification> {
  if (opts.unlockerBudget) {
    if (opts.unlockerBudget.remaining <= 0)
      return { ...direct, reason: `${direct.reason}; unblocker limit for this search reached` };
    opts.unlockerBudget.remaining--;
  }
  const checkedAt = new Date().toISOString();
  let un = await fetchViaUnlockerBy(opts.answerBy, url, { country: opts.country, fetcher: opts.fetcher });
  if (un.error === STILL_LOADING) return { ...direct, reason: STILL_LOADING, checkedAt, viaUnlocker: true };
  if (!un.ok && (un.status === 404 || un.status === 410) && un.error === "page no longer exists")
    return { ...direct, status: "REJECTED", httpStatus: un.status, reason: "page no longer exists", checkedAt, viaUnlocker: true };
  // A refused key is refused for every page: do not wait for the same answer again in this scan.
  if (!un.ok && un.status === 401 && opts.unlockerBudget) opts.unlockerBudget.remaining = 0;
  if (!un.ok) return { ...direct, reason: `${direct.reason}; unblocker failed (${un.error})`, checkedAt };
  let judged = judgePage(un.html, setNumber, { url, ...opts });
  if (judged.status === "REJECTED" && /^priced in /.test(judged.reason)) {
    const local = shopifyInCountry(url, un.html, opts.country);
    const again = local ? await fetchViaUnlockerBy(opts.answerBy, local, { country: opts.country, fetcher: opts.fetcher }) : null;
    if (again?.ok) {
      un = again;
      judged = judgePage(un.html, setNumber, { url, ...opts });
    }
  }
  return {
    ...judged,
    reason: judged.status === "VERIFIED" ? `${judged.reason} · via unblocker` : `${judged.reason} (via unblocker)`,
    httpStatus: un.status,
    finalUrl: url,
    checkedAt,
    availability: judged.product?.availability,
    pageText: judged.status === "VERIFIED" ? productZone(un.html, 7000) : undefined,
    viaUnlocker: true,
  };
}

/** Direct fetch from our own server. */
async function verifyDirect(url: string, setNumber: string, opts: VerifyOptions): Promise<Verification> {
  const checkedAt = new Date().toISOString();
  const doFetch = opts.fetcher ?? fetch;
  const without = (status: Verification["status"], reason: string, httpStatus: number | null, finalUrl: string | null): Verification => ({
    status, httpStatus, finalUrl, product: null, pageTitle: null, matchedOn: null, reason, checkedAt,
  });
  const load = (u: string) =>
    doFetch(u, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "nl-BE,nl;q=0.9,en;q=0.8,de;q=0.7,fr;q=0.6",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(12_000),
    });
  try {
    const res = await load(url);
    const finalUrl = res.url || url;
    if (res.status === 404 || res.status === 410) return without("REJECTED", "page no longer exists", res.status, finalUrl);
    // 451/5xx: shops also answer foreign servers this way, while a visitor from the EU gets the page.
    if ([401, 403, 405, 429, 451].includes(res.status) || res.status >= 500)
      return without("BLOCKED", `the shop blocks automated checks (HTTP ${res.status})`, res.status, finalUrl);
    if (!res.ok) return without("NO_DATA", `page returned HTTP ${res.status}`, res.status, finalUrl);
    let html = (await res.text()).slice(0, 2_500_000);
    const judgeOpts = { url: finalUrl, ...opts };
    let judged = judgePage(html, setNumber, judgeOpts);
    if (judged.status === "REJECTED" && /^priced in /.test(judged.reason)) {
      const local = shopifyInCountry(finalUrl, html, opts.country);
      const again = local ? await load(local).catch(() => null) : null;
      if (again?.ok) {
        html = (await again.text()).slice(0, 2_500_000);
        judged = judgePage(html, setNumber, judgeOpts);
      }
    }
    if (judged.status !== "VERIFIED" && landedOnHome(url, finalUrl))
      return without("REJECTED", "page no longer exists (sends visitors to the shop's home page)", res.status, finalUrl);
    return {
      ...judged,
      httpStatus: res.status,
      finalUrl,
      checkedAt,
      availability: judged.product?.availability,
      pageText: judged.status === "VERIFIED" ? productZone(html, 7000) : undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const timeout = /timeout|abort/i.test(msg);
    // A stalled connection is also how some shops block servers, so the unblocker gets a try.
    return without(timeout ? "BLOCKED" : "NO_DATA", timeout ? "page did not load within 12 s" : `page could not be loaded (${msg.slice(0, 60)})`, null, null);
  }
}
