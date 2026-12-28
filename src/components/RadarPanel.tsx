"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  RadarSettingsInput,
  saveRadarSettingsAction,
  runRadarNowAction,
  scanSetNowAction,
  pinSetsAction,
  updateRadarSetAction,
  sendTestAlertAction,
  sendDigestNowAction,
} from "@/app/actions/radarActions";
import { datesInText } from "@/lib/dates";

export interface RadarSetRow {
  setNumber: string;
  name: string | null;
  theme: string | null;
  imageUrl: string | null;
  sources: string;
  pinned: boolean;
  excluded: boolean;
  status: string | null;
  retirementDate: string | null;
  rrp: number | null;
  valueNew: number | null;
  sold90d: number;
  stock: number;
  score: number;
  scoreNotes: string | null;
  tier: string;
  lastScanAt: string | null;
  nextScanAt: string | null;
  lastScanSummary: string | null;
  bestPrice: number | null;
  bestDiscountPct: number | null;
  bestSeller: string | null;
  bestUrl: string | null;
}

export interface RadarRunRow {
  id: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  setsScanned: number;
  braveQueries: number;
  unlockerLoads: number;
  offersSeen: number;
  newOrDropped: number;
  goneMarked: number;
  alertsSent: number;
  note: string | null;
  error: string | null;
}

export interface RadarState {
  settings: RadarSettingsInput & { lastRebuildAt: string | null; lastDigestAt: string | null };
  usage: { braveQueries: number; unlockerLoads: number; factsCalls: number; setsScanned: number; alerts: number };
  sets: RadarSetRow[];
  runs: RadarRunRow[];
  channels: string[];
  unlocker: boolean;
  /** BrickLink can be read as an EU buyer (through Bright Data or an EU server). */
  brickLink: boolean;
  searchKey: boolean;
  factsKey: boolean;
  openOffers: number;
}

const DASH = "—";
const eur = (n: number | null | undefined) => (n === null || n === undefined ? DASH : `€${n.toFixed(2)}`);
const when = (s: string | null) => (s ? s.slice(0, 16).replace("T", " ") : DASH);
const box = "rounded-xl border border-slate-800 bg-slate-900/50 p-5";
const inp =
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-600 focus:border-sky-500 focus:outline-none";
const TIER_CLASS: Record<string, string> = {
  HOT: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  WARM: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  COLD: "bg-sky-500/10 text-sky-300 ring-sky-500/20",
  OFF: "bg-slate-500/10 text-slate-500 ring-slate-500/20",
};
const STATUS_LABEL: Record<string, string> = { RETAIL: "At retail", RETIRING_SOON: "Retiring soon", RETIRED: "Retired", UNKNOWN: "Unknown" };

function Meter({ label, used, cap, hint }: { label: string; used: number; cap: number; hint?: string }) {
  const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 100;
  return (
    <div title={hint}>
      <div className="flex justify-between text-[11px] text-slate-400">
        <span>{label}</span>
        <span className={pct >= 100 ? "text-rose-300" : "text-slate-300"}>
          {used} / {cap}
        </span>
      </div>
      <div className="mt-1 h-1.5 rounded bg-slate-800">
        <div className={`h-1.5 rounded ${pct >= 100 ? "bg-rose-500" : pct > 75 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function RadarPanel({ state, canEdit }: { state: RadarState; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState<RadarSettingsInput>(state.settings);
  const [showSettings, setShowSettings] = useState(false);
  const [pins, setPins] = useState("");
  const [tierFilter, setTierFilter] = useState("ACTIVE");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(100);
  const s = state.settings;

  const run = (fn: () => Promise<string | null | void>) =>
    start(async () => {
      try {
        const m = await fn();
        if (m) setMsg(m);
        router.refresh();
      } catch (err) {
        setMsg(err instanceof Error ? err.message : String(err));
      }
    });

  const tickMsg = (r: Awaited<ReturnType<typeof runRadarNowAction>>) =>
    r.status === "SKIPPED"
      ? `Skipped: ${r.note}`
      : `${r.setsScanned} set(s) scanned · ${r.offersSeen} offers · ${r.newOrDropped} new/price drops · ${r.goneMarked} gone · ${r.alertsSent} alerted` +
        (r.rebuild ? ` · list rebuilt (${r.rebuild.hot} hot / ${r.rebuild.warm} warm / ${r.rebuild.cold} cold)` : "") +
        (r.note ? ` · ${r.note}` : "") +
        (r.errors.length ? ` · ${r.errors.length} issue(s): ${r.errors.slice(0, 2).join(" | ")}` : "");

  const counts = useMemo(() => {
    const c: Record<string, number> = { HOT: 0, WARM: 0, COLD: 0, OFF: 0 };
    for (const x of state.sets) c[x.tier] = (c[x.tier] ?? 0) + 1;
    return c;
  }, [state.sets]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return state.sets
      .filter((x) => (tierFilter === "ALL" ? true : tierFilter === "ACTIVE" ? x.tier !== "OFF" : tierFilter === "PINNED" ? x.pinned : x.tier === tierFilter))
      .filter((x) => !needle || x.setNumber.includes(needle) || (x.name ?? "").toLowerCase().includes(needle) || (x.theme ?? "").toLowerCase().includes(needle));
  }, [state.sets, tierFilter, q]);

  const field = (k: keyof RadarSettingsInput, label: string, type: "text" | "number" = "number", hint?: string) => (
    <label className="block text-[11px] text-slate-400" title={hint}>
      {label}
      <input
        className={`${inp} mt-1`}
        type={type}
        value={(form[k] as string | number | null) ?? ""}
        onChange={(e) =>
          setForm({ ...form, [k]: type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value })
        }
      />
    </label>
  );

  return (
    <div className="space-y-5">
      {/* Status */}
      <section className={box}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-sm font-semibold text-white">Radar — automatic scouting</h2>
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${s.enabled ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : "bg-slate-500/15 text-slate-400 ring-slate-500/30"}`}>
                {s.enabled ? "ON" : "OFF"}
              </span>
            </div>
            <p className="mt-1 max-w-3xl text-[11px] text-slate-400">
              Keeps a ranked list of sets (pinned, retiring, recently retired, our best sellers, low stock, our catalogue) and scans them on a
              schedule: HOT every {s.hotHours} h, WARM every {s.warmHours} h, COLD {s.coldHours > 0 ? `every ${Math.round(s.coldHours / 24)} days` : "never"}.
              Offers that pass your rules land in <b>Watchlist &amp; review</b>. You are alerted only when an offer is new or its price dropped:
              BUY instantly, MAYBE in the daily digest at {String(s.digestHour).padStart(2, "0")}:00 (Brussels). Nothing is ever bought automatically.
            </p>
          </div>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <button
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await saveRadarSettingsAction({ ...form, enabled: !s.enabled });
                    setForm({ ...form, enabled: !s.enabled });
                    return !s.enabled ? "Radar switched on — it runs every 15 minutes and scans what is due." : "Radar switched off.";
                  })
                }
                className={`rounded-lg px-4 py-2 text-xs font-semibold ${s.enabled ? "bg-slate-700 text-white" : "bg-emerald-600 text-white"}`}
              >
                {s.enabled ? "Switch off" : "Switch on"}
              </button>
              <button disabled={pending} onClick={() => run(async () => tickMsg(await runRadarNowAction({ maxSets: s.setsPerTick })))} className="rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white">
                {pending ? "Running…" : "Run now"}
              </button>
              <button disabled={pending} onClick={() => run(async () => tickMsg(await runRadarNowAction({ rebuild: true, maxSets: 1 })))} className="rounded-lg bg-slate-800 px-4 py-2 text-xs text-slate-200">
                Rebuild list
              </button>
              <button disabled={pending} onClick={() => setShowSettings(!showSettings)} className="rounded-lg bg-slate-800 px-4 py-2 text-xs text-slate-200">
                {showSettings ? "Hide rules" : "Rules & budget"}
              </button>
            </div>
          )}
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-4">
          <Meter label="Brave searches today" used={state.usage.braveQueries} cap={s.dailyBraveCap} hint="One search per set per web market, about once a day per set; in between the known shops are read again" />
          <Meter label="Bright Data loads today (approx.)" used={state.usage.unlockerLoads} cap={s.dailyUnlockerCap} hint="Blocked shops (up to 8 per set) + BrickLink (1 per set, 3 the first time) through the unblocker" />
          <Meter label="BrickEconomy refreshes today" used={state.usage.factsCalls} cap={s.dailyFactsCap} hint="List rebuild only; API quota is 100/day shared with Pricing" />
          <div className="text-[11px] text-slate-400">
            <div>Sets scanned today: <span className="text-slate-200">{state.usage.setsScanned}</span> · alerts: <span className="text-slate-200">{state.usage.alerts}</span></div>
            <div>Open radar offers: <span className="text-slate-200">{state.openOffers}</span></div>
            <div>
              Alerts: <span className="text-slate-200">{state.channels.length ? state.channels.join(", ") : "in-app only"}</span>
            </div>
            <div>List rebuilt: {when(s.lastRebuildAt)} · digest: {when(s.lastDigestAt)}</div>
          </div>
        </div>
        {msg && <p className="mt-3 rounded-lg bg-slate-950/70 px-3 py-2 text-[11px] text-slate-300">{msg}</p>}
      </section>

      {/* Rules & budget */}
      {showSettings && canEdit && (
        <section className={box}>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Rules — what counts as an opportunity</h3>
          <div className="grid gap-3 md:grid-cols-4">
            {field("minDiscountPct", "Min % under resale value")}
            {field("minProfit", "Min profit per unit € (after fees)")}
            {field("maxUnitPrice", "Max price per unit € (empty = any)")}
            {field("maxBudget", "Max budget per opportunity € (empty = any)")}
            <label className="block text-[11px] text-slate-400">
              Min confidence
              <select className={`${inp} mt-1`} value={form.minConfidence} onChange={(e) => setForm({ ...form, minConfidence: e.target.value })}>
                {["LOW", "MEDIUM", "HIGH"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            {field("targetMarginPct", "Target margin %")}
            <label className="block text-[11px] text-slate-400">
              We resell on
              <select className={`${inp} mt-1`} value={form.sellChannel} onChange={(e) => setForm({ ...form, sellChannel: e.target.value })}>
                {["SHOPIFY", "BRICKLINK", "BOL", "AMAZON", "EBAY"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            {field("shippingPerUnit", "Delivery to us per unit €", "number", "Counted when the shop does not state its own delivery cost")}
            {field("digestHour", "Daily digest hour (Brussels)")}
          </div>
          <h3 className="mb-3 mt-5 text-xs font-semibold uppercase tracking-wide text-slate-400">Where to look</h3>
          <div className="grid gap-3 md:grid-cols-4">
            {field("countries", "Web markets", "text", "Country codes, e.g. BE,NL,DE")}
            {field("sellerCountries", "BrickLink seller countries (empty = all)", "text")}
            {field("includeThemes", "Only these themes (empty = all)", "text", "Comma separated, e.g. Icons, Ideas, Star Wars")}
            {field("excludeThemes", "Never these themes", "text", "Comma separated, e.g. Duplo, Friends")}
          </div>
          <h3 className="mb-3 mt-5 text-xs font-semibold uppercase tracking-wide text-slate-400">Frequency &amp; budget</h3>
          <div className="grid gap-3 md:grid-cols-4">
            {field("hotSize", "HOT group size")}
            {field("hotHours", "HOT: scan every (hours)")}
            {field("warmSize", "WARM group size")}
            {field("warmHours", "WARM: scan every (hours)")}
            {field("coldHours", "COLD: scan every (hours, 0 = never)")}
            {field("setsPerTick", "Max sets per 15-min run")}
            {field("dailyBraveCap", "Max Brave searches per day")}
            {field("dailyUnlockerCap", "Max Bright Data loads per day")}
            {field("dailyFactsCap", "Max BrickEconomy refreshes per day")}
          </div>
          <p className="mt-3 text-[11px] text-slate-500">
            Rough daily load at these settings: about{" "}
            {Math.round(
              (form.hotSize * Math.min(1, 24 / Math.max(1, form.hotHours)) + form.warmSize * Math.min(1, 24 / Math.max(1, form.warmHours))) *
                Math.max(1, form.countries.split(/[,\s]+/).filter(Boolean).length)
            )}{" "}
            Brave searches if every set is due (capped at {form.dailyBraveCap}). When a cap is reached, scanning pauses until the next UTC day.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await saveRadarSettingsAction(form);
                  return r.ok ? "Rules saved." : r.error ?? "Could not save.";
                })
              }
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white"
            >
              Save rules
            </button>
            <button
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await sendTestAlertAction();
                  return r.sent.length ? `Test alert sent via ${r.sent.join(", ")}.` : r.errors.length ? `Alert failed: ${r.errors.join(" | ")}` : "No alert channel set up yet (see below).";
                })
              }
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs text-slate-200"
            >
              Send test alert
            </button>
            <button
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await sendDigestNowAction();
                  return `Digest sent with ${r.offers} offer(s).`;
                })
              }
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs text-slate-200"
            >
              Send digest now
            </button>
          </div>
          <p className="mt-3 text-[11px] text-slate-500">
            Phone alerts: register the phone on the <a href="/phone" className="text-sky-300 hover:underline">Phone page</a>. Other channels are switched on in Railway variables: Slack <code>SLACK_WEBHOOK_URL</code> · Telegram <code>TELEGRAM_BOT_TOKEN</code> +{" "}
            <code>TELEGRAM_CHAT_ID</code> · Email <code>RESEND_API_KEY</code> + <code>ALERT_EMAIL_TO</code>.
          </p>
        </section>
      )}

      {/* Pin sets */}
      {canEdit && (
        <section className={box}>
          <div className="flex flex-wrap items-end gap-3">
            <label className="block flex-1 text-[11px] text-slate-400">
              Pin sets (always HOT) — paste set numbers
              <input className={`${inp} mt-1`} placeholder="76417, 21350, 75367 …" value={pins} onChange={(e) => setPins(e.target.value)} />
            </label>
            <button
              disabled={pending || !pins.trim()}
              onClick={() =>
                run(async () => {
                  const r = await pinSetsAction(pins);
                  setPins("");
                  return r.pinned.length ? `Pinned ${r.pinned.length}: ${r.pinned.join(", ")}. They are due now.` : "No valid set numbers found.";
                })
              }
              className="rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white"
            >
              Pin
            </button>
          </div>
        </section>
      )}

      {/* Set list */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/50">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-5 py-3">
          {[
            ["ACTIVE", `Active (${state.sets.length - counts.OFF})`],
            ["HOT", `Hot (${counts.HOT})`],
            ["WARM", `Warm (${counts.WARM})`],
            ["COLD", `Cold (${counts.COLD})`],
            ["PINNED", `Pinned (${state.sets.filter((x) => x.pinned).length})`],
            ["OFF", `Excluded (${counts.OFF})`],
          ].map(([k, l]) => (
            <button
              key={k}
              onClick={() => {
                setTierFilter(k);
                setLimit(100);
              }}
              className={`rounded-full px-3 py-1 text-[11px] font-medium ${tierFilter === k ? "bg-sky-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"}`}
            >
              {l}
            </button>
          ))}
          <input className={`${inp} ml-auto max-w-[220px]`} placeholder="Filter set / name / theme" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1200px] text-left text-xs">
            <thead className="bg-slate-950/60 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                {["", "Set", "Group", "Score", "Status", "RRP → value", "Our sales / stock", "Last scan", "Next scan", "Best offer (passes rules)", ""].map((h, i) => (
                  <th key={h + i} className="whitespace-nowrap px-3 py-2 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {rows.slice(0, limit).map((x) => (
                <tr key={x.setNumber} className="hover:bg-slate-800/30">
                  <td className="px-3 py-1">
                    {x.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={x.imageUrl} alt="" className="h-9 w-12 rounded bg-white object-contain" />
                    ) : null}
                  </td>
                  <td className="max-w-[240px] px-3 py-2 text-slate-200">
                    <span className="font-mono">{x.setNumber}</span>{" "}
                    {x.pinned ? <span className="rounded bg-sky-900 px-1 text-[9px] font-semibold text-sky-200">PINNED</span> : null} <span className="text-slate-300">{x.name ?? ""}</span>
                    <span className="block truncate text-[10px] text-slate-500">{[x.theme, x.sources.split(",").filter(Boolean).join(" · ").toLowerCase()].filter(Boolean).join(" — ")}</span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${TIER_CLASS[x.tier] ?? TIER_CLASS.OFF}`}>{x.tier}</span>
                  </td>
                  <td className="px-3 py-2 text-slate-200" title={x.scoreNotes ?? ""}>
                    {Math.round(x.score)}
                    <span className="block max-w-[180px] truncate text-[10px] text-slate-500">{x.scoreNotes}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">
                    {x.status ? STATUS_LABEL[x.status] ?? x.status : DASH}
                    {x.retirementDate ? <span className="block text-[10px] text-slate-500">{datesInText(x.retirementDate)}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">
                    {eur(x.rrp)} → {eur(x.valueNew)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">
                    {x.sold90d} sold 90d · {x.stock} in stock
                  </td>
                  <td className="px-3 py-2 text-slate-400" title={x.lastScanSummary ?? ""}>
                    {when(x.lastScanAt)}
                    {x.lastScanSummary ? <span className="block max-w-[220px] truncate text-[10px] text-slate-500">{x.lastScanSummary}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-400">{x.tier === "OFF" ? DASH : when(x.nextScanAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {x.bestPrice !== null ? (
                      <a href={x.bestUrl ?? "#"} target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline">
                        {eur(x.bestPrice)}
                        {x.bestDiscountPct !== null ? ` (−${x.bestDiscountPct.toFixed(0)}%)` : ""}
                        <span className="block text-[10px] text-slate-500">{x.bestSeller}</span>
                      </a>
                    ) : (
                      <span className="text-slate-600">{x.lastScanAt ? "none" : DASH}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {canEdit && (
                      <span className="flex gap-1">
                        <button disabled={pending} onClick={() => run(async () => tickMsg(await scanSetNowAction(x.setNumber)))} className="rounded bg-sky-800 px-2 py-1 text-[11px]">
                          Scan now
                        </button>
                        <button disabled={pending} onClick={() => run(() => updateRadarSetAction(x.setNumber, { pinned: !x.pinned }))} className="rounded bg-slate-800 px-2 py-1 text-[11px]">
                          {x.pinned ? "Unpin" : "Pin"}
                        </button>
                        <button disabled={pending} onClick={() => run(() => updateRadarSetAction(x.setNumber, { excluded: !x.excluded }))} className="rounded px-2 py-1 text-[11px] text-slate-500 hover:text-red-300">
                          {x.excluded ? "Include" : "Exclude"}
                        </button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-3 py-6 text-center text-slate-500">
                    {state.sets.length === 0 ? "The list is empty — pin some sets or press “Rebuild list”." : "No sets match this filter."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {rows.length > limit && (
          <button onClick={() => setLimit(limit + 200)} className="w-full border-t border-slate-800 py-2 text-[11px] text-sky-300 hover:bg-slate-800/40">
            Show more ({rows.length - limit} hidden)
          </button>
        )}
      </section>

      {/* Run log */}
      <section className={box}>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Run log</h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-[11px]">
            <thead className="text-slate-500">
              <tr>
                {["Started", "Trigger", "Status", "Sets", "Brave", "Bright Data", "Offers", "New / drops", "Gone", "Alerted", "Notes"].map((h) => (
                  <th key={h} className="px-2 py-1 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-300">
              {state.runs.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-2 py-1">{when(r.startedAt)}</td>
                  <td className="px-2 py-1">{r.trigger.toLowerCase()}</td>
                  <td className={`px-2 py-1 ${r.status === "ERROR" ? "text-rose-300" : r.status === "RUNNING" ? "text-amber-300" : "text-emerald-300"}`}>{r.status}</td>
                  <td className="px-2 py-1">{r.setsScanned}</td>
                  <td className="px-2 py-1">{r.braveQueries}</td>
                  <td className="px-2 py-1">{r.unlockerLoads}</td>
                  <td className="px-2 py-1">{r.offersSeen}</td>
                  <td className="px-2 py-1">{r.newOrDropped}</td>
                  <td className="px-2 py-1">{r.goneMarked}</td>
                  <td className="px-2 py-1">{r.alertsSent}</td>
                  <td className="max-w-[420px] truncate px-2 py-1 text-slate-500" title={[r.note, r.error].filter(Boolean).join(" · ")}>
                    {[r.note, r.error].filter(Boolean).join(" · ") || DASH}
                  </td>
                </tr>
              ))}
              {state.runs.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-2 py-4 text-center text-slate-500">No runs yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
