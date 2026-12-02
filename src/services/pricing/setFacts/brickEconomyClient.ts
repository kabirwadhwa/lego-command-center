/**
 * BrickEconomy official API v1 client (https://www.brickeconomy.com/api-reference).
 *
 * Auth: `x-apikey` header (BRICKECONOMY_API_KEY), plus Accept and User-Agent,
 * which the API requires on every request. Values are requested in EUR.
 *
 * Quota: 100 requests per day per key, reset 00:00 UTC. Every set/minifig
 * lookup costs one request, so callers MUST cache (see setFactsService +
 * catalogCache). `GET /usage` is free and is used for the diagnostics view.
 *
 * HARD RULE (unchanged from the old page parser): a node the API leaves out
 * stays null. Nothing is estimated or defaulted to 0.
 */

import { SetFacts, SetStatus, emptyFacts, ItemType } from "./types";

export const BRICKECONOMY_SOURCE = "BrickEconomy API";
export const API_BASE = "https://www.brickeconomy.com/api/v1";
const SITE = "https://www.brickeconomy.com";
const UA = "LegoCommandCenter/1.0 (+https://lego-command-center-production.up.railway.app)";

/** Per-request ceiling. Without one, a stalled request hangs the whole run. */
export const FETCH_TIMEOUT_MS = 12_000;

/** Daily quota of the standard API key. */
export const DAILY_QUOTA = 100;

/* ------------------------------------------------------------------ */
/* Identifiers                                                         */
/* ------------------------------------------------------------------ */

/** "LEGO 10255-1" -> "10255". Minifig numbers pass through lower-cased. */
export function baseSetNumber(input: string): string {
  const s = input
    .trim()
    .replace(/^(?:lego|set|minifig|fig)[\s:_-]*/i, "")
    .trim();
  if (isMinifigNumber(s)) return s.toLowerCase();
  return s.replace(/-\d+$/, "").trim();
}

/** BrickLink-style minifig numbers: sw0509, hp001, col123, njo0350a. */
export function isMinifigNumber(s: string): boolean {
  return /^[a-z]{2,5}\d{3,4}[a-z]?$/i.test(s.trim());
}

/** Image URLs come from the item number on public CDNs; no key involved. */
export function imageUrlFor(number: string, type: ItemType): string | null {
  if (!number) return null;
  if (type === "MINIFIG") return `https://img.bricklink.com/ItemImage/MN/0/${encodeURIComponent(number)}.png`;
  const full = /-\d+$/.test(number) ? number : `${number}-1`;
  return `https://images.brickset.com/sets/images/${encodeURIComponent(full)}.jpg`;
}

/* ------------------------------------------------------------------ */
/* Transport                                                           */
/* ------------------------------------------------------------------ */

export interface ApiResponse {
  ok: boolean;
  status: number;
  json: unknown;
}

/** Injected in tests; the default calls the real API. */
export type Fetcher = (url: string) => Promise<ApiResponse>;

export function apiKey(): string | null {
  const k = process.env.BRICKECONOMY_API_KEY?.trim();
  return k ? k : null;
}

export type ApiErrorCode =
  | "NOT_CONFIGURED"
  | "QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "NOT_FOUND"
  | "AUTH"
  | "HTTP"
  | "NETWORK";

export class ApiError extends Error {
  constructor(public code: ApiErrorCode, message: string) {
    super(message);
  }
}

export const defaultFetcher: Fetcher = async (url: string) => {
  const key = apiKey();
  if (!key) throw new ApiError("NOT_CONFIGURED", "BRICKECONOMY_API_KEY is not set");
  const res = await fetch(url, {
    headers: { "x-apikey": key, Accept: "application/json", "User-Agent": UA },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json };
};

function classify(status: number, json: unknown): ApiError {
  const code = (json as { error?: string } | null)?.error ?? "";
  if (status === 429 && code === "QuotaExceededError")
    return new ApiError("QUOTA_EXCEEDED", "BrickEconomy daily quota used up (resets 00:00 UTC)");
  if (status === 429) return new ApiError("RATE_LIMITED", "BrickEconomy per-minute limit hit");
  if (code === "UnknownObject" || status === 404) return new ApiError("NOT_FOUND", "Not found on BrickEconomy");
  if (status === 401 || status === 403)
    return new ApiError("AUTH", `BrickEconomy rejected the API key (${code || status})`);
  return new ApiError("HTTP", `BrickEconomy HTTP ${status}${code ? ` (${code})` : ""}`);
}

async function getData(path: string, fetcher: Fetcher): Promise<Record<string, unknown>> {
  let res: ApiResponse;
  try {
    res = await fetcher(`${API_BASE}${path}`);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ApiError(
      "NETWORK",
      /abort|timeout/i.test(msg) ? `Lookup timed out after ${FETCH_TIMEOUT_MS / 1000}s` : `Lookup failed: ${msg}`
    );
  }
  if (!res.ok) throw classify(res.status, res.json);
  const data = (res.json as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object") throw new ApiError("HTTP", "BrickEconomy returned no data");
  return data as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Mapping                                                             */
/* ------------------------------------------------------------------ */

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

function statusOf(d: Record<string, unknown>): SetStatus {
  if (d.retired === true) return "RETIRED";
  const stage = str((d.market_momentum as Record<string, unknown> | undefined)?.stage);
  if (stage === "retirement_pop") return "RETIRING_SOON";
  if (d.retired === false) return "RETAIL";
  return "UNKNOWN";
}

/** Maps a `GET /set/<n>?currency=EUR` payload onto SetFacts. */
export function mapSet(input: string, d: Record<string, unknown>, fetchedAt = new Date()): SetFacts {
  const setNumber = str(d.set_number) ?? baseSetNumber(input);
  const f = emptyFacts(input, setNumber);
  const url = `${SITE}/set/${encodeURIComponent(setNumber)}`;

  if (str(d.currency) && str(d.currency) !== "EUR") {
    f.resolutionError = `Source reported ${d.currency}, not EUR — figures not imported to avoid mixing currencies`;
    return f;
  }

  const theme = str(d.theme);
  f.type = theme === "Gear" ? "GEAR" : "SET";
  f.name = str(d.name);
  f.theme = theme;
  f.subtheme = str(d.subtheme);
  f.year = num(d.year);
  f.pieces = num(d.pieces_count);
  f.minifigsCount = num(d.minifigs_count);
  f.ean = str(d.ean) ?? str(d.upc);
  f.releaseDate = str(d.released_date);
  f.retirementDate = str(d.retired_date);
  f.status = statusOf(d);

  // RRP: EU retail price only. If the API has none it is unknown — never
  // converted from another region.
  const rrp = num(d.retail_price_eu);
  const availability = str(d.availability);
  if (rrp !== null && rrp > 0) {
    f.rrp = rrp;
    f.rrpBasis = "RETAIL_PRICE";
  } else if (availability === "promotional" || availability === "notforretail") {
    f.rrpBasis = "FREE_PROMOTIONAL";
  }

  f.currentValueNew = num(d.current_value_new);
  f.usedValue = num(d.current_value_used);
  f.usedValueLow = num(d.current_value_used_low);
  f.usedValueHigh = num(d.current_value_used_high);
  f.forecast2yNew = num(d.forecast_value_new_2_years);
  f.forecast5yNew = num(d.forecast_value_new_5_years);

  if (f.currentValueNew !== null) {
    // The API itself falls back to the retail price for sets still at retail.
    f.valueBasis =
      f.status !== "RETIRED" && f.rrp !== null && f.currentValueNew === f.rrp ? "RETAIL_PRICE" : "MARKET_VALUE_NEW";
  }

  if (f.currentValueNew !== null && f.rrp !== null && f.rrp > 0) {
    f.growthVsRrpPct = round2(((f.currentValueNew - f.rrp) / f.rrp) * 100);
  }
  f.annualGrowthPct = num(d.rolling_growth_12months) ?? num(d.rolling_growth_lastyear);
  if (f.forecast2yNew !== null && f.currentValueNew) {
    // Two-year forecast expressed per year, so it reads like annual growth.
    f.twelveMonthOutlookPct = round2((Math.sqrt(f.forecast2yNew / f.currentValueNew) - 1) * 100);
  }

  f.imageUrl = imageUrlFor(setNumber, f.type);
  f.sourceUrl = url;
  f.fetchedAt = fetchedAt.toISOString();
  for (const field of [
    "name", "theme", "subtheme", "year", "pieces", "releaseDate", "retirementDate", "status",
    "rrp", "currentValueNew", "usedValue", "growthVsRrpPct", "annualGrowthPct",
  ]) {
    f.sources.push({ field, source: BRICKECONOMY_SOURCE, url });
  }
  return f;
}

/** Maps a `GET /minifig/<n>?currency=EUR` payload onto SetFacts. */
export function mapMinifig(input: string, d: Record<string, unknown>, fetchedAt = new Date()): SetFacts {
  const number = str(d.minifig_number) ?? baseSetNumber(input);
  const f = emptyFacts(input, number);
  const url = `${SITE}/minifig/${encodeURIComponent(number)}`;
  if (str(d.currency) && str(d.currency) !== "EUR") {
    f.resolutionError = `Source reported ${d.currency}, not EUR`;
    return f;
  }
  f.type = "MINIFIG";
  f.name = str(d.name);
  f.theme = str(d.theme);
  f.subtheme = str(d.subtheme);
  f.year = num(d.year);
  f.releaseDate = str(d.released_date);
  f.currentValueNew = num(d.current_value_new);
  if (f.currentValueNew !== null) f.valueBasis = "MARKET_VALUE_NEW";
  f.imageUrl = imageUrlFor(number, "MINIFIG");
  f.sourceUrl = url;
  f.fetchedAt = fetchedAt.toISOString();
  for (const field of ["name", "theme", "year", "currentValueNew"]) f.sources.push({ field, source: BRICKECONOMY_SOURCE, url });
  return f;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Fetches one set or minifig. Throws ApiError for quota / auth / network so
 * the caller can serve a cached copy instead; "not found" comes back as facts
 * with a resolutionError (that answer is worth caching too).
 */
export async function fetchSetFacts(input: string, fetcher: Fetcher = defaultFetcher): Promise<SetFacts> {
  const base = baseSetNumber(input);
  const minifig = isMinifigNumber(base);
  const path = minifig
    ? `/minifig/${encodeURIComponent(base)}?currency=EUR`
    : `/set/${encodeURIComponent(base)}?currency=EUR`;
  try {
    const data = await getData(path, fetcher);
    return minifig ? mapMinifig(input, data) : mapSet(input, data);
  } catch (err) {
    if (err instanceof ApiError && err.code === "NOT_FOUND") {
      const f = emptyFacts(input, base);
      f.type = minifig ? "MINIFIG" : "UNKNOWN";
      f.resolutionError = "Not found on BrickEconomy";
      f.fetchedAt = new Date().toISOString();
      return f;
    }
    throw err;
  }
}

export interface UsageInfo {
  quota: number;
  usedToday: number;
  remaining: number;
  resetsAt: string | null;
}

/** `GET /usage` — free, does not count toward the quota. */
export async function fetchUsage(fetcher: Fetcher = defaultFetcher): Promise<UsageInfo> {
  const d = await getData("/usage", fetcher);
  return {
    quota: num(d.quota) ?? DAILY_QUOTA,
    usedToday: num(d.used_today) ?? 0,
    remaining: num(d.remaining) ?? 0,
    resetsAt: str(d.resets_at),
  };
}

export interface SearchHit {
  setNumber: string;
  name: string | null;
  theme: string | null;
  year: number | null;
  pieces: number | null;
}

/**
 * `GET /search/sets` by words (set number, name, theme) or by EAN/UPC barcode.
 * Costs one quota call and returns no values; look sets up individually for those.
 */
export async function searchSets(
  q: { query?: string; barcode?: string; limit?: number },
  fetcher: Fetcher = defaultFetcher
): Promise<SearchHit[]> {
  const params = new URLSearchParams();
  if (q.barcode) params.set("barcode", q.barcode);
  else params.set("query", q.query ?? "");
  params.set("limit", String(q.limit ?? 30));
  const d = await getData(`/search/sets?${params.toString()}`, fetcher);
  const sets = Array.isArray(d.sets) ? (d.sets as Record<string, unknown>[]) : [];
  return sets
    .map((s) => ({
      setNumber: str(s.set_number) ?? "",
      name: str(s.name),
      theme: str(s.theme),
      year: num(s.year),
      pieces: num(s.pieces_count),
    }))
    .filter((s) => s.setNumber);
}
