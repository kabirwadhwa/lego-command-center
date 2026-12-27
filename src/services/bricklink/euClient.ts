/**
 * BrickLink as seen by a buyer in Belgium.
 *
 * BrickLink shows visitors from outside the EU the prices of VAT-registered EU
 * sellers WITHOUT their VAT. Our server runs outside the EU, so a direct
 * request read EUR 299.99 (Italian store, 22% VAT) as EUR 245.89. Every BrickLink
 * price we show must therefore be fetched as an EU (Belgian) visitor:
 *   1. through the Bright Data unblocker from Belgium (SCRAPER_API_KEY), or
 *   2. directly, when the app itself runs in an EU region
 *      (Railway's RAILWAY_REPLICA_REGION starts with "europe", or BRICKLINK_EU_VIEW=1).
 * Bright Data does not always keep to Belgium (3 of 7 loads on 27 Dec 2026 came
 * from the US), so the client checks every answer and asks again (requireEuView).
 * Otherwise no client is returned and callers must not show BrickLink prices.
 */
import { BrickLinkDirectClient } from "./bricklinkDirectClient";
import { unlockerEnabled, unlockerFetch } from "@/services/scouting/pageVerify";

export const BRICKLINK_VIEW_COUNTRY = "BE";

export const NON_EU_PRICES_ERROR =
  "BrickLink prices not shown: this server is outside the EU, where BrickLink hides EU sellers' VAT, so prices would be too low. Set SCRAPER_API_KEY (Bright Data) or run the app in an EU region.";

export function serverSeesEuPrices(): boolean {
  if (process.env.BRICKLINK_EU_VIEW === "1") return true;
  return /^europe/i.test(process.env.RAILWAY_REPLICA_REGION ?? "");
}

export function euBrickLinkClient(fetcher?: typeof fetch, answerBy?: number): BrickLinkDirectClient | null {
  if (unlockerEnabled())
    return new BrickLinkDirectClient({ defaultCurrency: "EUR", requireEuView: true, fetchImpl: unlockerFetch(BRICKLINK_VIEW_COUNTRY, fetcher, answerBy) });
  if (serverSeesEuPrices()) return new BrickLinkDirectClient({ defaultCurrency: "EUR", requireEuView: true, fetchImpl: fetcher });
  return null;
}
