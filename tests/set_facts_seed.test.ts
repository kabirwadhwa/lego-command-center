import { lookupSet, clearSetFactsCache, FactsStore } from "@/services/pricing/setFacts/setFactsService";
import { SET_FACTS_SEED } from "@/services/pricing/setFacts/setFactsSeed";
import { Fetcher } from "@/services/pricing/setFacts/brickEconomyClient";
import { SetFacts } from "@/services/pricing/setFacts/types";

const down: Fetcher = async () => {
  throw new Error("network down");
};
const quota: Fetcher = async () => ({ ok: false, status: 429, json: { error: "QuotaExceededError" } });

function memStore(): FactsStore & { rows: Map<string, { facts: SetFacts; fetchedAt: Date }> } {
  const rows = new Map<string, { facts: SetFacts; fetchedAt: Date }>();
  return {
    rows,
    async get(k) {
      return rows.get(k) ?? null;
    },
    async set(k, facts) {
      rows.set(k, { facts, fetchedAt: new Date() });
    },
  };
}

describe("cache-first lookups (100 API calls a day)", () => {
  beforeEach(() => clearSetFactsCache());

  it("falls back to the captured snapshot when the API is unreachable", async () => {
    const f = await lookupSet("10255", { fetcher: down });
    expect(f.name).toBe("Assembly Square");
    expect(f.currentValueNew).toBe(320.59);
    expect(f.resolutionError).toBeNull();
    expect(f.cacheNote).toMatch(/snapshot/);
  });

  it("every seeded entry carries a value and no resolution error", () => {
    const bad = Object.entries(SET_FACTS_SEED).filter(
      ([, f]) => f.resolutionError !== null || f.currentValueNew === null || (f.currentValueNew ?? 0) <= 0
    );
    expect(bad.map(([n]) => n)).toEqual([]);
  });

  it("stores an API answer and serves it again without a second call", async () => {
    const store = memStore();
    let calls = 0;
    const ok: Fetcher = async () => {
      calls++;
      return { ok: true, status: 200, json: { data: { retired: true, set_number: "10236-1", name: "Ewok Village", current_value_new: 600, currency: "EUR" } } };
    };
    await lookupSet("10236", { fetcher: ok, store });
    clearSetFactsCache();
    const again = await lookupSet("10236-1", { fetcher: ok, store });
    expect(again.name).toBe("Ewok Village");
    expect(calls).toBe(1);
    expect(store.rows.has("10236")).toBe(true);
  });

  it("serves a stale DB copy with a note when the quota is used up", async () => {
    const store = memStore();
    const old = new Date(Date.now() - 10 * 24 * 3600 * 1000);
    store.rows.set("10236", { facts: { ...SET_FACTS_SEED["10255"], setNumber: "10236-1", name: "Ewok Village" }, fetchedAt: old });
    const f = await lookupSet("10236", { fetcher: quota, store });
    expect(f.name).toBe("Ewok Village");
    expect(f.cacheNote).toMatch(/quota/);
  });

  it("reports the reason when nothing at all is available", async () => {
    const f = await lookupSet("98765", { fetcher: quota });
    expect(f.currentValueNew).toBeNull();
    expect(f.resolutionError).toMatch(/quota/);
  });
});
