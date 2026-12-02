/**
 * Web search drivers.
 *
 * Deliberately free of Prisma and of any other import that needs a generated
 * client, so the parsing can be unit-tested directly.
 *
 * One engine: Brave Search API (BRAVE_SEARCH_API_KEY). Without the key web
 * search is simply off and the research view says so.
 */

export interface SearchResultItem {
  title: string;
  snippet: string;
  link: string;
  pagemap?: Record<string, unknown>;
}

export interface ISearchDriver {
  name: string;
  isConfigured(): boolean;
  search(query: string): Promise<SearchResultItem[]>;
}

/** Per-request ceiling, so a stalled search cannot hang an analysis run. */
export const SEARCH_TIMEOUT_MS = 10_000;

/** Shared tag stripper for search-result HTML. */
export function stripSearchHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*$/, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&euro;/gi, "€")
    .replace(/&pound;/gi, "£")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** The driver line-up. Kept as a list so a second engine can be slotted in later. */
export function createDefaultDrivers(): ISearchDriver[] {
  return [new BraveSearchDriver()];
}

/** First configured driver, or null when web search is not configured. */
export function selectActiveDriver(drivers: ISearchDriver[]): ISearchDriver | null {
  return drivers.find((d) => d.isConfigured()) ?? null;
}

/** Brave Search API — https://api-dashboard.search.brave.com */
export class BraveSearchDriver implements ISearchDriver {
  name = "Brave Search API";

  isConfigured(): boolean {
    return !!process.env.BRAVE_SEARCH_API_KEY?.trim();
  }

  async search(query: string): Promise<SearchResultItem[]> {
    const apiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
    if (!apiKey) return [];

    const url =
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}` +
      `&count=10&country=BE&search_lang=en&safesearch=off`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`Brave Search HTTP ${res.status}`);
    }

    const data = await res.json();
    const results = data?.web?.results || [];
    return results.map((r: { title?: string; description?: string; url?: string }) => ({
      title: stripSearchHtml(r.title || ""),
      snippet: stripSearchHtml(r.description || ""),
      link: r.url || "",
    }));
  }
}
