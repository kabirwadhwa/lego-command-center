"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { runShopifySyncAction } from "@/app/actions/shopifySyncActions";
import type { ShopifySyncSummary } from "@/services/marketplace/shopifyStoreSync";
import { formatDateTime } from "@/lib/dates";

export interface StoreRow {
  id: string;
  title: string;
  sku: string | null;
  setNumber: string | null;
  imageUrl: string | null;
  storeUrl: string | null;
  status: string;
  price: number;
  compareAtPrice: number | null;
  shopifyQty: number | null;
  matchedSku: string | null;
  /** Company stock in the tool (sheet mirror); null when not matched. */
  ourStock: number | null;
  /** Cached BrickEconomy new value; null when not looked up yet. */
  marketValue: number | null;
}

const DASH = "—";
const eur = (n: number | null) =>
  n === null || !Number.isFinite(n) ? DASH : `€${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type Filter = "all" | "active" | "unmatched" | "stock-diff" | "below-value";

export default function ShopifyStoreClient(props: {
  rows: StoreRow[];
  lastSyncAt: string | null;
  lastStatus: string | null;
  summary: ShopifySyncSummary | null;
  webhookStatus: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const sync = (fullOrderHistory = false) =>
    start(async () => {
      setErr(null);
      setMsg(null);
      const res = await runShopifySyncAction({ fullOrderHistory });
      if (res.success) {
        const s = res.summary;
        setMsg(
          `${s.variants} store variants (${s.matched} matched to our catalogue), ${s.orders} orders read: ` +
            `${s.salesCreated} new / ${s.salesUpdated} updated sales, ${s.ordersAlreadyInSheet} already in the sheet.`
        );
        router.refresh();
      } else setErr(res.error);
    });

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return props.rows.filter((r) => {
      if (needle && !`${r.title} ${r.sku ?? ""} ${r.setNumber ?? ""}`.toLowerCase().includes(needle)) return false;
      if (filter === "active") return r.status === "ACTIVE";
      if (filter === "unmatched") return !r.matchedSku;
      if (filter === "stock-diff") return r.ourStock !== null && r.shopifyQty !== null && r.ourStock !== r.shopifyQty;
      if (filter === "below-value") return r.marketValue !== null && r.price < r.marketValue;
      return true;
    });
  }, [props.rows, q, filter]);

  const counts = useMemo(
    () => ({
      all: props.rows.length,
      active: props.rows.filter((r) => r.status === "ACTIVE").length,
      unmatched: props.rows.filter((r) => !r.matchedSku).length,
      "stock-diff": props.rows.filter((r) => r.ourStock !== null && r.shopifyQty !== null && r.ourStock !== r.shopifyQty).length,
      "below-value": props.rows.filter((r) => r.marketValue !== null && r.price < r.marketValue).length,
    }),
    [props.rows]
  );

  const labels: Record<Filter, string> = {
    all: "All",
    active: "Active",
    unmatched: "Not matched",
    "stock-diff": "Stock differs",
    "below-value": "Priced under market value",
  };

  return (
    <div className="space-y-5">
      <section className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <div className="text-xs text-slate-400">
          <p>
            Last full check:{" "}
            <span className="text-slate-200">{props.lastSyncAt ? formatDateTime(props.lastSyncAt) : "never"}</span>
            {props.lastStatus && props.lastStatus !== "OK" && <span className="ml-2 text-red-400">{props.lastStatus}</span>}
          </p>
          <p className="mt-1">
            {props.webhookStatus === "OK"
              ? "Shopify reports every change to the tool right away. The whole store is checked every 15 minutes."
              : "New orders are checked every minute, the whole store every 15 minutes."}
          </p>
          {props.webhookStatus && props.webhookStatus !== "OK" && (
            <p className="mt-1 max-w-xl text-amber-300">Shopify does not report every change right away: {props.webhookStatus}</p>
          )}
          {props.summary?.note && <p className="mt-1 text-slate-500">{props.summary.note}</p>}
        </div>
        <div className="ml-auto flex gap-2">
          <button
            onClick={() => sync(false)}
            disabled={pending}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:bg-slate-700"
          >
            {pending ? "Syncing…" : "Sync now"}
          </button>
          <button
            onClick={() => sync(true)}
            disabled={pending}
            className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            title="Re-reads every order, not just the last 14 days"
          >
            Re-read all orders
          </button>
        </div>
        {msg && <p className="w-full text-xs text-emerald-300">{msg}</p>}
        {err && <p className="w-full rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{err}</p>}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/50">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-5 py-3">
          {(Object.keys(labels) as Filter[]).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`rounded-full px-3 py-1 text-[11px] font-medium ${
                filter === f ? "bg-sky-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              {labels[f]} ({counts[f]})
            </button>
          ))}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search title, SKU or set…"
            className="ml-auto w-56 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-600 focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-xs">
            <thead className="bg-slate-950/60 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                {["", "Product", "SKU", "Set", "Status", "Shop price", "Compare-at", "Market value", "Shopify qty", "Our stock", "Tool SKU"].map((h) => (
                  <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {rows.slice(0, 1000).map((r) => {
                const diff = r.ourStock !== null && r.shopifyQty !== null && r.ourStock !== r.shopifyQty;
                const under = r.marketValue !== null && r.price < r.marketValue;
                return (
                  <tr key={r.id} className="hover:bg-slate-800/30">
                    <td className="px-3 py-1">
                      {r.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={r.imageUrl} alt="" loading="lazy" className="h-9 w-12 rounded bg-white object-contain" />
                      ) : null}
                    </td>
                    <td className="max-w-[320px] truncate px-3 py-2 text-slate-200" title={r.title}>
                      {r.storeUrl ? (
                        <a href={r.storeUrl} target="_blank" rel="noreferrer" className="hover:text-sky-300 hover:underline">
                          {r.title}
                        </a>
                      ) : (
                        r.title
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-400">{r.sku ?? DASH}</td>
                    <td className="px-3 py-2 font-mono text-slate-400">{r.setNumber ?? DASH}</td>
                    <td className="px-3 py-2 text-slate-400">{r.status.toLowerCase()}</td>
                    <td className={`whitespace-nowrap px-3 py-2 font-semibold ${under ? "text-amber-300" : "text-white"}`}>{eur(r.price)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-500">{eur(r.compareAtPrice)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-300" title="BrickEconomy new value (cached lookups only)">
                      {eur(r.marketValue)}
                    </td>
                    <td className="px-3 py-2 text-slate-300">{r.shopifyQty ?? DASH}</td>
                    <td className={`px-3 py-2 ${diff ? "font-semibold text-amber-300" : "text-slate-300"}`}>{r.ourStock ?? DASH}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-500">
                      {r.matchedSku ?? <span className="text-red-400/80">not matched</span>}
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-3 py-6 text-center text-slate-500">
                    {props.rows.length === 0 ? "Nothing synced yet — press Sync now." : "No products match this filter."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
