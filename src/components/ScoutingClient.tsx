"use client";

import { useMemo, useState, useTransition } from "react";
import RadarPanel, { RadarState } from "@/components/RadarPanel";
import ScoutHealth from "@/components/ScoutHealth";
import { useRouter } from "next/navigation";
import {
  scoutAction,
  saveOfferAction,
  setScoutStatusAction,
  deleteScoutItemAction,
  saveRuleAction,
  deleteRuleAction,
  runRuleNowAction,
  createDemoRuleAction,
  recheckOfferAction,
  type RecheckResult,
  type ScoutActionResult,
  type RuleInput,
} from "@/app/actions/scoutingActions";
import type { ScoredOffer, ScoutResult } from "@/services/scouting/scoutService";
import { datesInText, formatDateTime, formatTime } from "@/lib/dates";

/* ------------------------------------------------------------------ */
/* Types & helpers                                                     */
/* ------------------------------------------------------------------ */

export interface WatchItem {
  id: string;
  setNumber: string;
  name: string | null;
  imageUrl: string | null;
  source: string;
  seller: string | null;
  country: string | null;
  url: string | null;
  condition: string;
  askPrice: number;
  quantityAvailable: number | null;
  referencePrice: number | null;
  referenceBasis: string | null;
  discountPct: number | null;
  expectedProfit: number | null;
  maxBuyPrice: number | null;
  suggestedQty: number | null;
  maxBudget: number | null;
  confidence: string;
  verdict: string;
  reasons: string | null;
  status: string;
  origin: string;
  notes: string | null;
  decidedBy: string | null;
  observedAt: string;
  lastSeenAt: string | null;
  gone: boolean;
  alertedAt: string | null;
}

export interface RuleRow extends Omit<RuleInput, "maxUnitPrice"> {
  id: string;
  maxUnitPrice: number | null;
  lastRunAt: string | null;
  runs: Array<{
    id: string;
    trigger: string;
    startedAt: string;
    status: string;
    setsScouted: number;
    webQueries: number;
    offersSeen: number;
    itemsCreated: number;
    error: string | null;
  }>;
}

const DASH = "—";
const eur = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n)
    ? DASH
    : `€${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (n: number | null | undefined) => (n === null || n === undefined ? DASH : `${n > 0 ? "−" : "+"}${Math.abs(n).toFixed(1)}%`);

const VERDICT_CLASS: Record<string, string> = {
  BUY: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  MAYBE: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  PASS: "bg-slate-500/15 text-slate-400 ring-slate-500/30",
};
const CONF_CLASS: Record<string, string> = { HIGH: "text-emerald-300", MEDIUM: "text-amber-300", LOW: "text-slate-500" };
const STATUS_LABEL: Record<string, string> = { WATCHLIST: "Watchlist", TO_REVIEW: "To review", APPROVED: "Approved", REJECTED: "Rejected" };

function Badge({ v }: { v: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${VERDICT_CLASS[v] ?? VERDICT_CLASS.PASS}`}>{v}</span>;
}

const input =
  "rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-600 focus:border-sky-500 focus:outline-none";

/* ------------------------------------------------------------------ */
/* Root                                                                */
/* ------------------------------------------------------------------ */

const AVAIL_LABEL: Record<string, string> = { IN_STOCK: "In stock", PREORDER: "Pre-order", OUT_OF_STOCK: "Sold out", UNKNOWN: "Not stated" };
const AVAIL_CLASS: Record<string, string> = {
  IN_STOCK: "text-emerald-400",
  PREORDER: "text-sky-300",
  OUT_OF_STOCK: "text-slate-500",
  UNKNOWN: "text-amber-300",
};
const UNVERIFIED_LABEL: Record<string, string> = { BLOCKED: "Blocked", REJECTED: "Rejected", NO_DATA: "No data" };

type Tab = "search" | "watch" | "radar" | "auto";

export default function ScoutingClient(props: { items: WatchItem[]; rules: RuleRow[]; radar: RadarState; canEdit: boolean; isAdmin: boolean }) {
  const [tab, setTab] = useState<Tab>("search");
  const review = props.items.filter((i) => i.status === "TO_REVIEW").length;
  const tabs: Array<[Tab, string]> = [
    ["search", "Search opportunities"],
    ["watch", `Watchlist & review (${props.items.length}${review ? ` · ${review} to review` : ""})`],
    ["radar", `Radar — auto-scout${props.radar.settings.enabled ? " (on)" : " (off)"}`],
    ["auto", "Custom rules"],
  ];
  return (
    <div className="space-y-5">
      <ScoutHealth radar={props.radar} canEdit={props.canEdit} />
      <div className="flex gap-2">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`rounded-lg px-4 py-2 text-xs font-semibold ${tab === k ? "bg-sky-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "search" && <SearchTab canEdit={props.canEdit} />}
      {tab === "watch" && <WatchTab items={props.items} canEdit={props.canEdit} />}
      {tab === "radar" && <RadarPanel state={props.radar} canEdit={props.canEdit} />}
      {tab === "auto" && <AutoTab rules={props.rules} canEdit={props.canEdit} isAdmin={props.isAdmin} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function SearchTab({ canEdit }: { canEdit: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [countries, setCountries] = useState("BE,NL,DE");
  const [sellerCountries, setSellerCountries] = useState("");
  const [hosts, setHosts] = useState("");
  const [includeBrickLink, setIncludeBrickLink] = useState(true);
  const [includeWeb, setIncludeWeb] = useState(true);
  const [condition, setCondition] = useState<"NEW" | "USED" | "ANY">("NEW");
  const [sellChannel, setSellChannel] = useState("SHOPIFY");
  const [margin, setMargin] = useState("20");
  const [shipping, setShipping] = useState("0");
  const [onlyGood, setOnlyGood] = useState(false);
  const [pending, start] = useTransition();
  const [res, setRes] = useState<ScoutActionResult | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});

  const split = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const run = (value?: string) =>
    start(async () => {
      const input = value ?? q;
      if (value) setQ(value);
      setSaved({});
      try {
        setRes(
          await scoutAction({
            input,
            countries: split(countries),
            hosts: split(hosts),
            sellerCountries: split(sellerCountries),
            includeBrickLink,
            includeWeb,
            condition,
            sellChannel,
            targetMarginPct: Number(margin) || 0,
            shippingPerUnit: Number(shipping.replace(",", ".")) || 0,
          })
        );
      } catch {
        // The connection broke, e.g. because the tool was being updated.
        setRes({ kind: "error", error: "The search was interrupted (no connection, or the tool was just updated). Reload the page and search again." });
      }
    });

  const save = (result: ScoutResult, o: ScoredOffer, status: string) =>
    start(async () => {
      await saveOfferAction({ setNumber: result.setNumber, facts: result.facts }, o, status);
      setSaved((s) => ({ ...s, [o.fingerprint]: status }));
      router.refresh();
    });

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && run()}
            placeholder="Set number (10294), EAN barcode or theme (Icons, Star Wars UCS…)"
            className={`${input} w-[420px] py-2 text-sm`}
          />
          <button
            onClick={() => run()}
            disabled={pending || !q.trim()}
            className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:bg-slate-700"
          >
            {pending ? "Scouting…" : "Scout"}
          </button>
        </div>
        <div className="mt-4 grid gap-3 text-[11px] text-slate-400 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            Web markets (countries)
            <input value={countries} onChange={(e) => setCountries(e.target.value)} className={input} />
          </label>
          <label className="flex flex-col gap-1">
            Only these shops (optional)
            <input value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder="bol.com, proshop.nl…" className={input} />
          </label>
          <label className="flex flex-col gap-1">
            BrickLink seller countries (empty = all)
            <input value={sellerCountries} onChange={(e) => setSellerCountries(e.target.value)} placeholder="BE,NL,DE,FR" className={input} />
          </label>
          <label className="flex flex-col gap-1">
            Condition
            <select value={condition} onChange={(e) => setCondition(e.target.value as "NEW" | "USED" | "ANY")} className={input}>
              <option value="NEW">New / sealed</option>
              <option value="USED">Used</option>
              <option value="ANY">Both</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            We resell on (fees deducted)
            <select value={sellChannel} onChange={(e) => setSellChannel(e.target.value)} className={input}>
              {["SHOPIFY", "BOL", "CATAWIKI", "EBAY", "BRICKLINK"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Target margin %
            <input value={margin} onChange={(e) => setMargin(e.target.value)} inputMode="decimal" className={input} />
          </label>
          <label className="flex flex-col gap-1">
            Inbound shipping per unit €
            <input value={shipping} onChange={(e) => setShipping(e.target.value)} inputMode="decimal" className={input} />
          </label>
          <div className="flex flex-col justify-end gap-1">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={includeBrickLink} onChange={(e) => setIncludeBrickLink(e.target.checked)} /> BrickLink stores
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={includeWeb} onChange={(e) => setIncludeWeb(e.target.checked)} /> Web shops, Marktplaats and 2dehands
            </label>
          </div>
        </div>
      </section>

      {res?.kind === "error" && (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{res.error}</p>
      )}

      {res?.kind === "list" && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <p className="mb-3 text-xs text-slate-400">
            {res.sets.length} sets match “{res.query}”. Pick one to scout (each new set uses one BrickEconomy lookup).
          </p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {res.sets.map((s) => (
              <button
                key={s.setNumber}
                onClick={() => run(s.setNumber)}
                className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-left text-xs hover:border-sky-600"
              >
                <span className="font-mono text-slate-300">{s.setNumber}</span> <span className="text-white">{s.name}</span>
                <span className="block text-[11px] text-slate-500">
                  {s.theme} · {s.year ?? DASH} · {s.pieces ?? DASH} pcs
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {res?.kind === "result" && (
        <ResultView
          r={res.result}
          onlyGood={onlyGood}
          setOnlyGood={setOnlyGood}
          saved={saved}
          onSave={save}
          canEdit={canEdit}
          pending={pending}
        />
      )}
    </div>
  );
}

function ResultView({
  r,
  onlyGood,
  setOnlyGood,
  saved,
  onSave,
  canEdit,
  pending,
}: {
  r: ScoutResult;
  onlyGood: boolean;
  setOnlyGood: (b: boolean) => void;
  saved: Record<string, string>;
  onSave: (r: ScoutResult, o: ScoredOffer, status: string) => void;
  canEdit: boolean;
  pending: boolean;
}) {
  const f = r.facts;
  const offers = onlyGood ? r.offers.filter((o) => o.evaluation.verdict !== "PASS") : r.offers;
  const [rechecks, setRechecks] = useState<Record<string, RecheckResult | "…">>({});
  const recheck = async (url: string) => {
    setRechecks((m) => ({ ...m, [url]: "…" }));
    const v = await recheckOfferAction(url, r.setNumber);
    setRechecks((m) => ({ ...m, [url]: v }));
  };
  const buys = r.offers.filter((o) => o.evaluation.verdict === "BUY");
  const best = buys[0] ?? null;

  return (
    <div className="space-y-5">
      <section className="grid gap-4 rounded-xl border border-slate-800 bg-slate-900/50 p-5 lg:grid-cols-[auto_1fr_1fr_1fr]">
        {f.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={f.imageUrl} alt="" className="h-28 w-36 rounded bg-white object-contain" />
        ) : (
          <div className="h-28 w-36 rounded bg-slate-800" />
        )}
        <div className="text-xs text-slate-400">
          <p className="text-base font-semibold text-white">
            <span className="font-mono">{r.setNumber}</span> {f.name ?? "Unknown set"}
          </p>
          <p className="mt-1">
            {f.theme ?? DASH} · {f.year ?? DASH} · {f.pieces ?? DASH} pcs · RRP {eur(f.rrp)}
          </p>
          <p className="mt-1">
            Status: <span className="text-slate-200">{f.status}</span>
            {f.retirementDate && <> · retired {datesInText(f.retirementDate)}</>}
            {f.retirementSource && (
              <span className="text-slate-500">
                {" "}
                (source {f.retirementSource}
                {f.observedAt ? `, observed ${f.observedAt.slice(0, 10)}` : ""})
              </span>
            )}
          </p>
          {f.cacheNote && <p className="mt-1 text-amber-300">{f.cacheNote}</p>}
          {f.resolutionError && <p className="mt-1 text-red-300">{f.resolutionError}</p>}
        </div>
        <div className="text-xs text-slate-400">
          <p className="mb-1 font-semibold uppercase tracking-wide text-slate-500">What we can sell it for</p>
          <p>BrickEconomy (new): <span className="text-slate-200">{eur(r.reference.brickEconomyNew)}</span></p>
          <p>BrickLink sold 6 m (new): <span className="text-slate-200">{eur(r.reference.brickLinkSoldNew)}</span> {r.brickLink.soldError ? <span className="text-amber-400" title={r.brickLink.soldError}>(could not be read now, search again)</span> : <span className="text-slate-500">({r.brickLink.soldNewUnits6m} units)</span>}</p>
          <p>Our average sale (90 d): <span className="text-slate-200">{eur(r.reference.ourAvgSale)}</span></p>
          <p className="mt-1 text-white">
            Reference: <b>{eur(r.reference.price)}</b> <span className="text-slate-500">— {r.reference.basis}</span>
          </p>
        </div>
        <div className="text-xs text-slate-400">
          <p className="mb-1 font-semibold uppercase tracking-wide text-slate-500">Our position</p>
          <p>In stock: <span className="text-slate-200">{r.demand.stock}</span> · inbound: <span className="text-slate-200">{r.demand.inbound}</span></p>
          <p>Sold last 90 d: <span className="text-slate-200">{r.demand.sold90d}</span> (~{r.demand.velocityPerMonth}/month)</p>
          <p className="mt-1">
            {r.offers.length} offers · {r.brickLink.storesWithStock} BrickLink stores · {r.web.queries} web searches
          </p>
          {r.brickLink.error && <p className="text-amber-300">BrickLink: {r.brickLink.error}</p>}
          {r.web.error && <p className="text-amber-300">Web: {r.web.error}</p>}
          {r.ads.map((s) =>
            s.error ? (
              <p key={s.host} className="text-amber-300">{s.error}</p>
            ) : (
              <p key={s.host} className="text-slate-500">
                {s.site}: {s.adsRead} ads read, {r.offers.filter((o) => o.source === "ADS" && o.host === s.host).length} shown{s.noPrice > 0 ? `, ${s.noPrice} open to bids without a price (listed below)` : ""}
              </p>
            )
          )}
          {r.brickLink.skippedNonEur > 0 && (
            <p className="text-slate-500">{r.brickLink.skippedNonEur} BrickLink lots skipped: priced in another currency</p>
          )}
          {r.brickLink.skippedIncomplete > 0 && (
            <p className="text-slate-500">{r.brickLink.skippedIncomplete} BrickLink lots skipped: seller marks them incomplete</p>
          )}
          <p className="text-slate-500">
            {r.web.pagesChecked} shop pages checked live
            {r.web.unlockerEnabled ? `, ${r.web.unlockerUsed} blocked shops loaded via unblocker` : " (unblocker off)"}
            {r.web.aiEnabled ? `, ${r.web.aiChecked} re-checked by AI` : " (AI check off)"}
          </p>
        </div>
      </section>

      {best && (
        <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-200">
          Best opportunity: <b>{eur(best.askPrice)}</b> at <b>{best.seller}</b>
          {best.country ? ` (${best.country})` : ""} — {pct(best.evaluation.discountPct)} vs reference, ≈ {eur(best.evaluation.expectedProfit)} profit/unit after{" "}
          {r.settings.sellChannel} fees. Buy up to <b>{best.evaluation.suggestedQty}</b> at max <b>{eur(best.evaluation.maxBuyPrice)}</b> each (budget{" "}
          {eur(best.evaluation.maxBudget)}). Confidence {best.evaluation.confidence}.
        </section>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-900/50">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <h2 className="text-sm font-semibold">Where to buy — cheapest first</h2>
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <input type="checkbox" checked={onlyGood} onChange={(e) => setOnlyGood(e.target.checked)} /> Hide PASS
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1200px] text-left text-xs">
            <thead className="bg-slate-950/60 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                {["Verdict", "Source", "Seller", "Ctry", "Stock", "Price", "Proof", "Qty avail.", "vs ref", "Profit/unit", "Max buy", "Buy qty", "Budget", "Conf.", "Why", ""].map((h) => (
                  <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {offers.map((o) => {
                const e = o.evaluation;
                return (
                  <tr key={o.fingerprint + o.askPrice} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2"><Badge v={e.verdict} /></td>
                    <td className="px-3 py-2 text-slate-400">{o.source === "BRICKLINK" ? "BrickLink" : o.source === "ADS" ? (o.host?.startsWith("2dehands") ? "2dehands" : "Marktplaats") : "Web"}</td>
                    <td className="max-w-[220px] truncate px-3 py-2 text-slate-200" title={o.title}>
                      {o.url ? (
                        <a href={o.url} target="_blank" rel="noreferrer" className="hover:text-sky-300 hover:underline">{o.seller}</a>
                      ) : (
                        o.seller
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-400">{o.country ?? DASH}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className={AVAIL_CLASS[o.availability] ?? "text-slate-400"}>{AVAIL_LABEL[o.availability] ?? o.availability}</span>
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 font-semibold ${o.availability === "OUT_OF_STOCK" ? "text-slate-500 line-through" : "text-white"}`}>
                      {eur(o.askPrice)}
                      {!!o.shipping && <span className="block text-[10px] font-normal text-slate-400">+ {eur(o.shipping)} delivery</span>}
                      {o.url && rechecks[o.url] && (
                        <span className="block text-[10px] font-normal text-sky-300">
                          {rechecks[o.url] === "…"
                            ? "re-checking…"
                            : (() => {
                                const c = rechecks[o.url!] as RecheckResult;
                                return c.status === "VERIFIED"
                                  ? `now ${eur(c.price)} · ${AVAIL_LABEL[c.availability ?? "UNKNOWN"] ?? c.availability}`
                                  : `now: ${c.reason}`;
                              })()}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-[11px]" title={o.evidence}>
                      <span className="text-emerald-400">✓ {o.source === "ADS" ? "asking price" : o.priceFrom === "LISTING" ? "BrickLink lot" : "live page"}</span>
                      {o.aiStatus === "CONFIRMED" && <span className="ml-1 text-sky-300">· AI ✓</span>}
                      <span className="ml-1 text-slate-500">{formatTime(o.checkedAt)}</span>
                    </td>
                    <td className="px-3 py-2 text-slate-400">{o.quantityAvailable ?? DASH}</td>
                    <td className={`whitespace-nowrap px-3 py-2 ${(e.discountPct ?? 0) > 0 ? "text-emerald-400" : "text-red-400"}`}>{pct(e.discountPct)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-200">{eur(e.expectedProfit)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-400">{eur(e.maxBuyPrice)}</td>
                    <td className="px-3 py-2 text-slate-200">{e.suggestedQty || DASH}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-400">{eur(e.maxBudget)}</td>
                    <td className={`px-3 py-2 ${CONF_CLASS[e.confidence]}`}>{e.confidence}</td>
                    <td className="max-w-[280px] px-3 py-2 text-slate-500" title={e.reasons.join(" · ")}>
                      {!!o.warnings?.length && <span className="block text-amber-300">⚠ {o.warnings.join(" · ")}</span>}
                      <span className="block truncate">{e.reasons.filter((x) => !o.warnings?.includes(x)).join(" · ")}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {o.source === "WEB" && o.url && (
                        <button onClick={() => recheck(o.url!)} className="mr-1 rounded bg-slate-800 px-2 py-1 text-[11px] hover:bg-slate-700" title="Read the page again now">
                          Re-check
                        </button>
                      )}
                      {saved[o.fingerprint] ? (
                        <span className="text-emerald-300">Saved ✓</span>
                      ) : canEdit ? (
                        <span className="flex gap-1">
                          <button disabled={pending} onClick={() => onSave(r, o, "WATCHLIST")} className="rounded bg-slate-800 px-2 py-1 text-[11px] hover:bg-slate-700">Watch</button>
                          <button disabled={pending} onClick={() => onSave(r, o, "TO_REVIEW")} className="rounded bg-sky-700 px-2 py-1 text-[11px] hover:bg-sky-600">To review</button>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {offers.length === 0 && (
                <tr>
                  <td colSpan={16} className="px-3 py-6 text-center text-slate-500">No verified offers found with these settings.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="border-t border-slate-800 px-5 py-3 text-[11px] text-slate-500">
          Max buy = reference − {r.settings.sellChannel} fees − {r.settings.targetMarginPct}% target margin − inbound shipping. Buy qty covers 3 months of our
          sales minus stock and inbound (1 test unit when we have no sales history). Every price shown was proven just now: a BrickLink lot price
          set by the seller in EUR, or the shop&apos;s own product data read from the live page (set number / EAN, EUR price, stock), or the asking price in a Marktplaats or 2dehands ad
          {r.web.aiEnabled ? ", then re-read by the AI check" : ""}. BrickLink prices are what a buyer in Belgium pays (seller’s VAT included where charged), excluding shipping. A verdict is advice only — nothing is
          bought automatically.
        </p>
      </section>

      {r.web.unverified.length > 0 && (
        <details className="rounded-xl border border-slate-800 bg-slate-900/40">
          <summary className="cursor-pointer px-5 py-3 text-xs text-slate-400">
            {r.web.unverified.length} pages and ads not shown as offers, with the reason
          </summary>
          <ul className="divide-y divide-slate-800 border-t border-slate-800 text-xs">
            {r.web.unverified.map((u) => (
              <li key={u.url} className="flex gap-3 px-5 py-2">
                <span className={`w-20 shrink-0 ${u.status === "BLOCKED" ? "text-amber-300" : "text-slate-500"}`}>{UNVERIFIED_LABEL[u.status] ?? u.status}</span>
                <a href={u.url} target="_blank" rel="noreferrer" className="w-56 shrink-0 truncate text-slate-300 hover:text-sky-300 hover:underline">{u.host}</a>
                <span className="text-slate-500">{u.reason}{/marktplaats|2dehands/.test(u.host) ? ` — ${u.title}` : ""}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Watchlist                                                           */
/* ------------------------------------------------------------------ */

function WatchTab({ items, canEdit }: { items: WatchItem[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<string>("ALL");
  const rows = useMemo(() => (status === "ALL" ? items : items.filter((i) => i.status === status)), [items, status]);
  const counts = (s: string) => items.filter((i) => i.status === s).length;
  const act = (id: string, s: string) =>
    start(async () => {
      await setScoutStatusAction(id, s);
      router.refresh();
    });
  const del = (id: string) =>
    start(async () => {
      await deleteScoutItemAction(id);
      router.refresh();
    });

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/50">
      <div className="flex flex-wrap gap-2 border-b border-slate-800 px-5 py-3">
        {["ALL", "WATCHLIST", "TO_REVIEW", "APPROVED", "REJECTED"].map((s) => (
          <button
            key={s}
            onClick={() => setStatus(s)}
            className={`rounded-full px-3 py-1 text-[11px] font-medium ${status === s ? "bg-sky-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"}`}
          >
            {s === "ALL" ? `All (${items.length})` : `${STATUS_LABEL[s]} (${counts(s)})`}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1150px] text-left text-xs">
          <thead className="bg-slate-950/60 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              {["", "Set", "Verdict", "Seller", "Asking", "Reference", "vs ref", "Profit/unit", "Buy qty", "Budget", "Conf.", "Found", "Status", ""].map((h, i) => (
                <th key={h + i} className="whitespace-nowrap px-3 py-2 font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {rows.map((i) => (
              <tr key={i.id} className={`hover:bg-slate-800/30 ${i.gone ? "opacity-50" : ""}`} title={datesInText([i.reasons, i.notes].filter(Boolean).join("\n"))}>
                <td className="px-3 py-1">
                  {i.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={i.imageUrl} alt="" className="h-9 w-12 rounded bg-white object-contain" />
                  ) : null}
                </td>
                <td className="max-w-[220px] truncate px-3 py-2 text-slate-200">
                  <span className="font-mono">{i.setNumber}</span> {i.name}
                </td>
                <td className="px-3 py-2"><Badge v={i.verdict} /></td>
                <td className="max-w-[160px] truncate px-3 py-2 text-slate-300">
                  {i.url ? <a href={i.url} target="_blank" rel="noreferrer" className="hover:underline">{i.seller}</a> : i.seller}
                  {i.country ? <span className="text-slate-500"> · {i.country}</span> : null}
                </td>
                <td className={`whitespace-nowrap px-3 py-2 font-semibold ${i.gone ? "text-slate-500 line-through" : "text-white"}`}>
                  {eur(i.askPrice)}
                  {i.gone ? <span className="ml-1 rounded bg-slate-700 px-1 text-[9px] font-semibold text-slate-300 no-underline">GONE</span> : null}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-400" title={i.referenceBasis ?? ""}>{eur(i.referencePrice)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-emerald-400">{pct(i.discountPct)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-200">{eur(i.expectedProfit)}</td>
                <td className="px-3 py-2 text-slate-200">{i.suggestedQty ?? DASH}</td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-400">{eur(i.maxBudget)}</td>
                <td className={`px-3 py-2 ${CONF_CLASS[i.confidence]}`}>{i.confidence}</td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-500">
                  {i.observedAt.slice(0, 16).replace("T", " ")} {i.origin === "AUTO" ? "· radar" : ""}
                  {i.lastSeenAt ? <span className="block text-[10px]">seen {i.lastSeenAt.slice(0, 16).replace("T", " ")}</span> : null}
                  {i.origin === "AUTO" && !i.gone ? <span className="block text-[10px]">{i.alertedAt ? "alerted" : "in next digest"}</span> : null}
                </td>
                <td className="px-3 py-2 text-slate-300">
                  {STATUS_LABEL[i.status]}
                  {i.decidedBy ? <span className="block text-[10px] text-slate-500">{i.decidedBy}</span> : null}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  {canEdit && (
                    <span className="flex gap-1">
                      {i.status !== "TO_REVIEW" && i.status !== "APPROVED" && (
                        <button disabled={pending} onClick={() => act(i.id, "TO_REVIEW")} className="rounded bg-sky-700 px-2 py-1 text-[11px]">Review</button>
                      )}
                      {i.status !== "APPROVED" && (
                        <button disabled={pending} onClick={() => act(i.id, "APPROVED")} className="rounded bg-emerald-700 px-2 py-1 text-[11px]">Approve</button>
                      )}
                      {i.status !== "REJECTED" && (
                        <button disabled={pending} onClick={() => act(i.id, "REJECTED")} className="rounded bg-slate-700 px-2 py-1 text-[11px]">Reject</button>
                      )}
                      <button disabled={pending} onClick={() => del(i.id)} className="rounded px-2 py-1 text-[11px] text-slate-500 hover:text-red-300">✕</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={14} className="px-3 py-6 text-center text-slate-500">Nothing here yet — save offers from Search, or switch on the Radar.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="border-t border-slate-800 px-5 py-3 text-[11px] text-slate-500">
        Approving records the decision only. Buying is done by you; then register it in Purchases.
      </p>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Automation (demo)                                                   */
/* ------------------------------------------------------------------ */

const EMPTY_RULE: RuleInput = {
  name: "",
  active: false,
  setNumbers: "",
  countries: "BE,NL,DE",
  hosts: "",
  sellerCountries: "BE,NL,DE,FR,LU",
  includeBrickLink: true,
  includeWeb: true,
  minDiscountPct: 20,
  maxUnitPrice: null,
  minConfidence: "MEDIUM",
  targetMarginPct: 20,
  sellChannel: "SHOPIFY",
  intervalHours: 3,
  maxSetsPerRun: 10,
};

function AutoTab({ rules, canEdit, isAdmin }: { rules: RuleRow[]; canEdit: boolean; isAdmin: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [edit, setEdit] = useState<RuleInput | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const runNow = (id: string) =>
    start(async () => {
      setMsg(null);
      const res = await runRuleNowAction(id);
      setMsg(
        res.success
          ? `Run done: ${res.summary.setsScouted} sets, ${res.summary.webQueries} web searches, ${res.summary.offersSeen} offers seen, ${res.summary.qualifying} qualified, ${res.summary.itemsCreated} new in "To review".${res.summary.errors.length ? ` Issues: ${res.summary.errors.slice(0, 2).join(" | ")}` : ""}`
          : `Run failed: ${res.error}`
      );
      router.refresh();
    });
  const demo = () =>
    start(async () => {
      await createDemoRuleAction();
      router.refresh();
    });
  const save = () =>
    start(async () => {
      if (!edit) return;
      await saveRuleAction(edit);
      setEdit(null);
      router.refresh();
    });
  const toggle = (r: RuleRow) =>
    start(async () => {
      await saveRuleAction({ ...r, active: !r.active });
      router.refresh();
    });
  const remove = (id: string) =>
    start(async () => {
      await deleteRuleAction(id);
      router.refresh();
    });

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs text-amber-100/90">
        <b>Demo.</b> A rule lists the sets, markets and thresholds to watch. When a rule is <b>active</b> it runs on its own every{" "}
        <i>interval</i> hours (checked every 15 min by the server) and puts offers that pass every threshold into <b>To review</b>. Nothing is bought.
        Each run costs about one Brave search per set per market and one BrickEconomy lookup per set not looked up in the last 3 days. The
        real rules (which products, markets, countries, budgets) still need to be defined.
      </section>

      {msg && <p className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200">{msg}</p>}

      <div className="flex gap-2">
        {isAdmin && (
          <>
            <button onClick={() => setEdit({ ...EMPTY_RULE })} className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500">
              New rule
            </button>
            <button disabled={pending} onClick={demo} className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-200 hover:bg-slate-800">
              Create demo rule from our best sellers
            </button>
          </>
        )}
      </div>

      {edit && <RuleEditor value={edit} onChange={setEdit} onSave={save} onCancel={() => setEdit(null)} pending={pending} />}

      {rules.map((r) => {
        const last = r.runs[0];
        return (
          <section key={r.id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-5 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-sm font-semibold text-white">{r.name}</h3>
              <span className={`rounded-full px-2 py-0.5 text-[10px] ring-1 ${r.active ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : "bg-slate-500/15 text-slate-400 ring-slate-500/30"}`}>
                {r.active ? `Active · every ${r.intervalHours} h` : "Paused"}
              </span>
              <div className="ml-auto flex gap-2">
                {canEdit && (
                  <button disabled={pending} onClick={() => runNow(r.id)} className="rounded bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-600">
                    {pending ? "Running…" : "Run now"}
                  </button>
                )}
                {isAdmin && (
                  <>
                    <button disabled={pending} onClick={() => toggle(r)} className="rounded bg-slate-800 px-3 py-1.5 text-[11px] hover:bg-slate-700">
                      {r.active ? "Pause" : "Activate"}
                    </button>
                    <button onClick={() => setEdit({ ...r, maxUnitPrice: r.maxUnitPrice })} className="rounded bg-slate-800 px-3 py-1.5 text-[11px] hover:bg-slate-700">Edit</button>
                    <button disabled={pending} onClick={() => remove(r.id)} className="rounded px-2 py-1.5 text-[11px] hover:text-red-300">Delete</button>
                  </>
                )}
              </div>
            </div>
            <p className="mt-2">
              Sets: <span className="font-mono text-slate-200">{r.setNumbers}</span>
            </p>
            <p className="mt-1">
              Web markets {r.countries || DASH}
              {r.hosts ? ` · shops ${r.hosts}` : ""} · BrickLink {r.includeBrickLink ? `on (${r.sellerCountries || "all countries"})` : "off"} · web {r.includeWeb ? "on" : "off"} ·
              min discount {r.minDiscountPct}% · {r.maxUnitPrice ? `max €${r.maxUnitPrice} · ` : ""}min confidence {r.minConfidence} · margin {r.targetMarginPct}% on {r.sellChannel} · up
              to {r.maxSetsPerRun} sets/run
            </p>
            {last ? (
              <p className="mt-2 text-slate-300">
                Last run {formatDateTime(last.startedAt)} ({last.trigger.toLowerCase()}, {last.status}): {last.setsScouted} sets, {last.webQueries} web
                searches, {last.offersSeen} offers, {last.itemsCreated} new to review{last.error ? <span className="text-amber-300"> — {last.error}</span> : null}
              </p>
            ) : (
              <p className="mt-2">Never run.</p>
            )}
          </section>
        );
      })}
      {rules.length === 0 && <p className="text-xs text-slate-500">No rules yet.</p>}
    </div>
  );
}

function RuleEditor({
  value: r,
  onChange,
  onSave,
  onCancel,
  pending,
}: {
  value: RuleInput;
  onChange: (r: RuleInput) => void;
  onSave: () => void;
  onCancel: () => void;
  pending: boolean;
}) {
  const set = <K extends keyof RuleInput>(k: K, v: RuleInput[K]) => onChange({ ...r, [k]: v });
  const num = (s: string) => Number(s.replace(",", ".")) || 0;
  return (
    <section className="grid gap-3 rounded-xl border border-sky-700/40 bg-slate-900 p-5 text-[11px] text-slate-400 sm:grid-cols-2 lg:grid-cols-4">
      <label className="flex flex-col gap-1 sm:col-span-2">
        Name
        <input value={r.name} onChange={(e) => set("name", e.target.value)} className={input} />
      </label>
      <label className="flex flex-col gap-1 sm:col-span-2">
        Set numbers to watch
        <input value={r.setNumbers} onChange={(e) => set("setNumbers", e.target.value)} placeholder="10294, 75192, 10316" className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Web markets
        <input value={r.countries} onChange={(e) => set("countries", e.target.value)} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Only these shops
        <input value={r.hosts} onChange={(e) => set("hosts", e.target.value)} placeholder="optional" className={input} />
      </label>
      <label className="flex flex-col gap-1">
        BrickLink seller countries
        <input value={r.sellerCountries} onChange={(e) => set("sellerCountries", e.target.value)} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Resell channel
        <select value={r.sellChannel} onChange={(e) => set("sellChannel", e.target.value)} className={input}>
          {["SHOPIFY", "BOL", "CATAWIKI", "EBAY", "BRICKLINK"].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Min discount vs reference %
        <input value={r.minDiscountPct} onChange={(e) => set("minDiscountPct", num(e.target.value))} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Max unit price € (optional)
        <input value={r.maxUnitPrice ?? ""} onChange={(e) => set("maxUnitPrice", e.target.value ? num(e.target.value) : null)} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Target margin %
        <input value={r.targetMarginPct} onChange={(e) => set("targetMarginPct", num(e.target.value))} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Min confidence
        <select value={r.minConfidence} onChange={(e) => set("minConfidence", e.target.value)} className={input}>
          {["HIGH", "MEDIUM", "LOW"].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Run every (hours)
        <input value={r.intervalHours} onChange={(e) => set("intervalHours", num(e.target.value))} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        Max sets per run
        <input value={r.maxSetsPerRun} onChange={(e) => set("maxSetsPerRun", num(e.target.value))} className={input} />
      </label>
      <div className="flex flex-col justify-end gap-1">
        <label className="flex items-center gap-2"><input type="checkbox" checked={r.includeBrickLink} onChange={(e) => set("includeBrickLink", e.target.checked)} /> BrickLink stores</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={r.includeWeb} onChange={(e) => set("includeWeb", e.target.checked)} /> Web shops, Marktplaats and 2dehands</label>
      </div>
      <div className="flex flex-col justify-end gap-1">
        <label className="flex items-center gap-2"><input type="checkbox" checked={r.active} onChange={(e) => set("active", e.target.checked)} /> Active (runs on schedule)</label>
      </div>
      <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
        <button disabled={pending} onClick={onSave} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500">Save rule</button>
        <button onClick={onCancel} className="rounded-lg px-4 py-2 text-xs text-slate-300 hover:bg-slate-800">Cancel</button>
      </div>
    </section>
  );
}
