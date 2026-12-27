/**
 * "Test connections": asks each outside service one small real question and
 * says in plain words what works. Uses one Brave search and one Bright Data
 * load; the BrickEconomy usage call is free.
 */

import { euBrickLinkClient, NON_EU_PRICES_ERROR } from "@/services/bricklink/euClient";
import { apiKey, fetchUsage } from "@/services/pricing/setFacts/brickEconomyClient";
import { channelsConfigured } from "./radar/alerts";
import { unlockerEnabled } from "./pageVerify";
import { addUsage } from "./usage";

export interface ConnectionTest {
  name: string;
  ok: boolean;
  detail: string;
}

/** Any set BrickLink certainly has. */
const PROBE_SET = "10294";

async function check(name: string, test: () => Promise<string>): Promise<ConnectionTest> {
  try {
    return { name, ok: true, detail: await test() };
  } catch (err) {
    return { name, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

export async function testConnections(fetcher: typeof fetch = fetch): Promise<ConnectionTest[]> {
  const viaUnlocker = unlockerEnabled();
  const results = await Promise.all([
    check("BrickLink stores", async () => {
      const client = euBrickLinkClient(fetcher);
      if (!client) throw new Error(NON_EU_PRICES_ERROR);
      const item = await client.resolveItem(PROBE_SET, "SET");
      if (!item) throw new Error("BrickLink answered without a result");
      // Also proves that prices come with VAT: throws when BrickLink sees a buyer outside the EU.
      await client.fetchListings(item.idItem, "N", 25);
      if (viaUnlocker) await addUsage({ unlockerLoads: 1 + client.repeats });
      return `Works, prices with VAT as a buyer in the EU sees them${viaUnlocker ? " through Bright Data" : ""}`;
    }),
    check("Shop search (Brave)", async () => {
      const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
      if (!key) throw new Error("BRAVE_SEARCH_API_KEY is not set");
      const res = await fetcher(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(`LEGO ${PROBE_SET}`)}&count=1`, {
        headers: { Accept: "application/json", "X-Subscription-Token": key },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 429 ? " — monthly or per-second limit reached" : res.status === 401 || res.status === 403 || res.status === 422 ? " — check BRAVE_SEARCH_API_KEY" : ""}`);
      return "Works";
    }),
    check("Set values (BrickEconomy)", async () => {
      if (!apiKey()) throw new Error("BRICKECONOMY_API_KEY is not set");
      const u = await fetchUsage();
      return `Works, ${u.usedToday} of ${u.quota} lookups used today`;
    }),
    check("Alerts", async () => {
      const channels = await channelsConfigured();
      if (channels.length === 0) throw new Error("No phone, Slack, Telegram or e-mail set up: deals only show in this tool. Register a phone on the Phone page.");
      return channels.join(", ");
    }),
  ]);
  await addUsage({ braveQueries: 1, unlockerLoads: viaUnlocker ? 1 : 0 });
  return results;
}
