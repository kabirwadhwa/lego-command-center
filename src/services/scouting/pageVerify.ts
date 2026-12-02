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
 * Anything that cannot be proven is not priced. Pages that refuse automated
 * access (bot protection) are listed as "could not verify" with no price.
 */

import { visibleText } from "./aiVerify";

export interface PageProduct {
  name: string | null;
  sku: string | null;
  mpn: string | null;
  gtin: string | null;
  price: number | null;
  currency: string | null;
  availability: "IN_STOCK" | "OUT_OF_STOCK" | "PREORDER" | "UNKNOWN";
  condition: "NEW" | "USED" | "UNKNOWN";
  source: "JSON-LD" | "MICRODATA" | "META";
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
  let s = v.replace(/[^\d.,]/g, "");
  if (!s) return null;
  const c = s.lastIndexOf(","), d = s.lastIndexOf(".");
  if (c > -1 && d > -1) s = c > d ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (c > -1) s = s.length - c - 1 <= 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function availabilityOf(v: unknown): PageProduct["availability"] {
  const s = String(v ?? "").toLowerCase();
  if (!s) return "UNKNOWN";
  if (/outofstock|soldout|discontinued|out of stock/.test(s)) return "OUT_OF_STOCK";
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

/** All products with offers found in JSON-LD blocks (handles @graph, arrays, ProductGroup variants). */
export function productsFromJsonLd(html: string): PageProduct[] {
  const out: PageProduct[] = [];
  const blocks = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) ?? [];
  for (const block of blocks) {
    const body = block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      try {
        data = JSON.parse(body.replace(/[\u0000-\u001f]+/g, " "));
      } catch {
        continue;
      }
    }
    const stack: unknown[] = [data];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        stack.push(...node);
        continue;
      }
      if (!node || typeof node !== "object") continue;
      const o = node as Record<string, unknown>;
      if (o["@graph"]) stack.push(o["@graph"]);
      if (o.hasVariant) stack.push(o.hasVariant);
      const type = JSON.stringify(o["@type"] ?? "");
      if (!/Product/i.test(type)) continue;
      let offers = o.offers as unknown;
      const list: Record<string, unknown>[] = [];
      const pushOffers = (x: unknown) => {
        if (Array.isArray(x)) x.forEach(pushOffers);
        else if (x && typeof x === "object") {
          const r = x as Record<string, unknown>;
          if (r.offers) pushOffers(r.offers); // AggregateOffer -> offers
          list.push(r);
        }
      };
      pushOffers(offers);
      offers = null;
      const gtin = str(o.gtin13) ?? str(o.gtin) ?? str(o.gtin12) ?? str(o.gtin14) ?? str(o.gtin8) ?? str(o.ean);
      for (const off of list) {
        const spec = (off.priceSpecification ?? {}) as Record<string, unknown>;
        const price = num(off.price ?? spec.price ?? off.lowPrice);
        if (price === null) continue;
        out.push({
          name: str(o.name),
          sku: str(o.sku) ?? str(off.sku),
          mpn: str(o.mpn),
          gtin: gtin ?? str(off.gtin13) ?? str(off.gtin),
          price,
          currency: (str(off.priceCurrency) ?? str(spec.priceCurrency))?.toUpperCase() ?? null,
          availability: availabilityOf(off.availability),
          condition: conditionOf(off.itemCondition ?? o.itemCondition),
          source: "JSON-LD",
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

  const price = num(metaContent("product:price:amount|og:price:amount") ?? metaContent("price") ?? attr(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i));
  if (price === null) return [];
  const currency = (metaContent("product:price:currency|og:price:currency") ?? metaContent("priceCurrency") ?? attr(/itemprop=["']priceCurrency["'][^>]*content=["']([^"']+)["']/i))?.toUpperCase() ?? null;
  const avail = metaContent("product:availability|og:availability") ?? attr(/itemprop=["']availability["'][^>]*(?:href|content)=["']([^"']+)["']/i);
  return [
    {
      name: metaContent("og:title"),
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

export function pageTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, " ").replace(/&amp;/g, "&").trim().slice(0, 200) : null;
}

/** Whole-number match: "10335" in "LEGO 10335 Endurance" but not in "103351". */
export function hasSetNumber(text: string | null | undefined, setNumber: string): boolean {
  if (!text) return false;
  return new RegExp(`(^|[^0-9])${setNumber}([^0-9]|$)`).test(text);
}

const COMPARISON_SITE = /preisvergleich|prijsvergelijk|prijzen vergelijken|price comparison|comparateur de prix|vergelijk prijzen/i;

const SOLD_OUT_TEXT =
  /niet (meer )?(op voorraad|leverbaar|beschikbaar)|uitverkocht|tijdelijk uitverkocht|nicht (mehr )?(verfügbar|lieferbar)|ausverkauft|épuisé|rupture de stock|out of stock|sold out/i;

/** True when the visible text says sold out, ignoring filter facets like "Niet leverbaar (373)". */
function saysSoldOut(text: string): boolean {
  const re = new RegExp(SOLD_OUT_TEXT.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!/^\s*\(\d+\)/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 8))) return true;
  }
  return false;
}

const BOT_WALL = /captcha|human verification|are you a robot|access denied|just a moment|cf-browser-verification|challenge-platform|px-captcha|datadome/i;

/**
 * Decides whether the page proves an offer for `setNumber`.
 * Pure: takes the HTML, so it can be tested on real pages.
 */
export function judgePage(
  html: string,
  setNumber: string,
  opts: { ean?: string | null; minPrice?: number | null; maxPrice?: number | null } = {}
): Omit<Verification, "httpStatus" | "finalUrl" | "checkedAt"> {
  const title = pageTitle(html);
  const fromJsonLd = productsFromJsonLd(html);
  const fromMarkup = productsFromMarkup(html);
  const candidates = [...fromJsonLd, ...fromMarkup];
  if (COMPARISON_SITE.test(`${title ?? ""} ${candidates.map((c) => c.name ?? "").join(" ")}`)) {
    return { status: "REJECTED", product: null, pageTitle: title, matchedOn: null, reason: "price-comparison page, not a shop" };
  }
  if (candidates.length === 0) {
    const blocked = html.length < 30000 && BOT_WALL.test(html);
    return {
      status: blocked ? "BLOCKED" : "NO_DATA",
      product: null,
      pageTitle: title,
      matchedOn: null,
      reason: blocked ? "the shop blocks automated checks" : "no machine-readable price on the page",
    };
  }

  const ean = opts.ean?.replace(/\D/g, "") || null;
  const matchOf = (p: PageProduct): string | null => {
    if (ean && p.gtin && p.gtin.replace(/\D/g, "").replace(/^0+/, "") === ean.replace(/^0+/, "")) return "EAN";
    if (hasSetNumber(p.name, setNumber)) return "product name";
    if (hasSetNumber(p.sku, setNumber) || hasSetNumber(p.mpn, setNumber)) return "SKU/MPN";
    return null;
  };

  // A different EAN is a hard "this is another product".
  const matchIn = (list: PageProduct[]) =>
    list
      .map((p) => ({ p, on: matchOf(p) }))
      .filter((x) => x.on !== null && !(ean && x.p.gtin && x.on !== "EAN" && x.p.gtin.replace(/\D/g, "").length >= 12 && x.p.gtin.replace(/\D/g, "").replace(/^0+/, "") !== ean.replace(/^0+/, "")));
  // The shop's JSON-LD is authoritative; meta tags are only a fallback.
  const ldMatched = matchIn(fromJsonLd);
  const matched = ldMatched.length ? ldMatched : matchIn(fromMarkup);

  if (matched.length === 0) {
    const other = candidates[0];
    return {
      status: "REJECTED",
      product: other,
      pageTitle: title,
      matchedOn: null,
      reason: `page sells "${(other.name ?? "another product").slice(0, 60)}", not set ${setNumber}`,
    };
  }

  const eurs = matched.filter((x) => !x.p.currency || x.p.currency === "EUR");
  if (eurs.length === 0) {
    return { status: "REJECTED", product: matched[0].p, pageTitle: title, matchedOn: matched[0].on, reason: `priced in ${matched[0].p.currency}, not EUR` };
  }
  // Prefer an in-stock offer, then the lowest price. A stated "out of stock"
  // outranks "not stated", so we never present a sold-out page as unknown.
  eurs.sort((a, b) => {
    const rank = (x: PageProduct) => (x.availability === "IN_STOCK" ? 0 : x.availability === "PREORDER" ? 1 : x.availability === "OUT_OF_STOCK" ? 2 : 3);
    return rank(a.p) - rank(b.p) || (a.p.price ?? 0) - (b.p.price ?? 0);
  });
  const best = eurs[0];
  const price = best.p.price ?? 0;
  // Pages that claim "in stock" in their data but say sold out in the text
  // (e.g. online vs. store stock, or a stale cache) are not trusted as in stock.
  let contradiction = "";
  if (best.p.availability === "IN_STOCK" && saysSoldOut(visibleText(html, 60_000))) {
    best.p = { ...best.p, availability: "UNKNOWN" };
    contradiction = " · page text also says sold out — check";
  }
  if (price <= 0) return { status: "REJECTED", product: best.p, pageTitle: title, matchedOn: best.on, reason: "page shows no price (0)" };
  if (opts.minPrice && price < opts.minPrice)
    return { status: "REJECTED", product: best.p, pageTitle: title, matchedOn: best.on, reason: `€${price} is implausibly low for this set (accessory, part or placeholder price)` };
  if (opts.maxPrice && price > opts.maxPrice)
    return { status: "REJECTED", product: best.p, pageTitle: title, matchedOn: best.on, reason: `€${price} is implausibly high for this set` };

  return {
    status: "VERIFIED",
    product: { ...best.p, currency: "EUR" },
    pageTitle: title,
    matchedOn: best.on,
    reason: `${best.p.source}: "${(best.p.name ?? title ?? "").slice(0, 70)}" · €${price.toFixed(2)} · ${best.p.availability.toLowerCase().replace("_", " ")}${contradiction}`,
  };
}

export interface VerifyOptions {
  ean?: string | null;
  minPrice?: number | null;
  maxPrice?: number | null;
  fetcher?: typeof fetch;
  /** Market the page was found in (BE, NL, DE…); the unblocker loads it from there. */
  country?: string | null;
  /** Shared per-scan cap on paid unblocker loads. Omitted = no cap. */
  unlockerBudget?: { remaining: number };
}

/* ------------------------------------------------------------------ */
/* Unblocker (Bright Data Web Unlocker)                                */
/* ------------------------------------------------------------------ */

/** True when SCRAPER_API_KEY is set: blocked shops are re-loaded through Bright Data. */
export function unlockerEnabled(): boolean {
  return Boolean(process.env.SCRAPER_API_KEY?.trim());
}

/**
 * Loads a page through Bright Data Web Unlocker (residential IPs, real browser
 * fingerprint, CAPTCHA handling). Returns the raw HTML of the shop page.
 * Docs: POST https://api.brightdata.com/request {zone, url, format:"raw"}.
 */
export async function fetchViaUnlocker(
  url: string,
  opts: { country?: string | null; fetcher?: typeof fetch } = {}
): Promise<{ ok: boolean; status: number; html: string; error: string | null }> {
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
    if (!res.ok) {
      const brdError = res.headers?.get?.("x-brd-error") ?? res.headers?.get?.("x-luminati-error") ?? null;
      const detail = (brdError ?? text.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 120);
      const hint =
        res.status === 401 || res.status === 403
          ? " — check SCRAPER_API_KEY"
          : /zone/i.test(detail)
            ? ` — check SCRAPER_ZONE (now "${zone}")`
            : "";
      return { ok: false, status: res.status, html: "", error: `Bright Data HTTP ${res.status}${detail ? `: ${detail}` : ""}${hint}` };
    }
    return { ok: true, status: res.status, html: text.slice(0, 2_500_000), error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 0, html: "", error: /timeout|abort/i.test(msg) ? "Bright Data did not answer within 60 s" : `Bright Data: ${msg.slice(0, 80)}` };
  }
}

/**
 * A fetch() that goes through the unblocker, as a visitor from `country`.
 * Throws when the unblocker fails, so callers never mistake an error page for data.
 */
export function unlockerFetch(country: string, fetcher?: typeof fetch): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url: string) => {
    const r = await fetchViaUnlocker(url, { country, fetcher });
    if (!r.ok) throw new Error(r.error ?? "unblocker failed");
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

/**
 * Fetches the page now and judges it. Never throws.
 * If the shop blocks the direct request and SCRAPER_API_KEY is set, the page is
 * loaded again through the unblocker and judged with exactly the same rules.
 */
export async function verifyPage(url: string, setNumber: string, opts: VerifyOptions = {}): Promise<Verification> {
  const direct = await verifyDirect(url, setNumber, opts);
  if (direct.status !== "BLOCKED" || !unlockerEnabled()) return direct;
  if (opts.unlockerBudget) {
    if (opts.unlockerBudget.remaining <= 0)
      return { ...direct, reason: `${direct.reason}; unblocker limit for this search reached` };
    opts.unlockerBudget.remaining--;
  }
  const checkedAt = new Date().toISOString();
  const un = await fetchViaUnlocker(url, { country: opts.country, fetcher: opts.fetcher });
  if (!un.ok) return { ...direct, reason: `${direct.reason}; unblocker failed (${un.error})`, checkedAt };
  const judged = judgePage(un.html, setNumber, opts);
  return {
    ...judged,
    reason: judged.status === "VERIFIED" ? `${judged.reason} · via unblocker` : `${judged.reason} (via unblocker)`,
    httpStatus: un.status,
    finalUrl: url,
    checkedAt,
    availability: judged.product?.availability,
    pageText: judged.status === "VERIFIED" ? visibleText(un.html) : undefined,
    viaUnlocker: true,
  };
}

/** Direct fetch from our own server. */
async function verifyDirect(url: string, setNumber: string, opts: VerifyOptions): Promise<Verification> {
  const checkedAt = new Date().toISOString();
  const doFetch = opts.fetcher ?? fetch;
  try {
    const res = await doFetch(url, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "nl-BE,nl;q=0.9,en;q=0.8,de;q=0.7,fr;q=0.6",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(12_000),
    });
    const finalUrl = res.url || url;
    if (res.status === 404 || res.status === 410)
      return { status: "REJECTED", httpStatus: res.status, finalUrl, product: null, pageTitle: null, matchedOn: null, reason: "page no longer exists", checkedAt };
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status === 503)
      return { status: "BLOCKED", httpStatus: res.status, finalUrl, product: null, pageTitle: null, matchedOn: null, reason: `the shop blocks automated checks (HTTP ${res.status})`, checkedAt };
    if (!res.ok)
      return { status: "NO_DATA", httpStatus: res.status, finalUrl, product: null, pageTitle: null, matchedOn: null, reason: `page returned HTTP ${res.status}`, checkedAt };
    const html = (await res.text()).slice(0, 2_500_000);
    const judged = judgePage(html, setNumber, opts);
    return {
      ...judged,
      httpStatus: res.status,
      finalUrl,
      checkedAt,
      availability: judged.product?.availability,
      pageText: judged.status === "VERIFIED" ? visibleText(html) : undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "NO_DATA",
      httpStatus: null,
      finalUrl: null,
      product: null,
      pageTitle: null,
      matchedOn: null,
      reason: /timeout|abort/i.test(msg) ? "page did not load within 12 s" : `page could not be loaded (${msg.slice(0, 60)})`,
      checkedAt,
    };
  }
}
