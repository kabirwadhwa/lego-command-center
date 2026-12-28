"use client";

import { useState, useTransition } from "react";
import { RefreshCw, Upload, CheckCircle2, AlertTriangle, Link2 } from "lucide-react";
import { saveSheetSyncConfigAction, runSheetSyncAction, importWorkbookRowsAction, importSheetSalesAction } from "@/app/actions/sheetSyncActions";
import type { SyncSummary } from "@/services/sheetSync/applySync";
import { formatDateTime } from "@/lib/dates";

type Cell = string | number | boolean | null;

interface Config {
  spreadsheetId: string;
  lotsCsvUrl: string;
  salesCsvUrl: string;
  enrichmentCsvUrl: string;
  autoSyncMinutes: number;
  zeroMissing: boolean;
}

const input =
  "w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-2 text-xs outline-none focus:border-blue-500";
const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm p-5 space-y-4";

/** Drops fully empty trailing rows/cells so the upload stays small. */
function compact(grid: Cell[][]): Cell[][] {
  const out = grid.map((r) => {
    const row = r.map((c) => (c === undefined ? null : c));
    while (row.length && (row[row.length - 1] === null || row[row.length - 1] === "")) row.pop();
    return row;
  });
  while (out.length && out[out.length - 1].length === 0) out.pop();
  return out;
}

export default function SheetSyncClient({
  config,
  canAdmin,
  serviceEmail,
  hasApiKey,
  last,
  lastStatus,
  lastSyncAt,
}: {
  config: Config;
  canAdmin: boolean;
  serviceEmail: string | null;
  hasApiKey: boolean;
  last: SyncSummary | null;
  lastStatus: string | null;
  lastSyncAt: string | null;
}) {
  const [cfg, setCfg] = useState(config);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [result, setResult] = useState<SyncSummary | null>(last);
  const [isPending, start] = useTransition();
  const [busy, setBusy] = useState("");

  const save = () =>
    start(async () => {
      const r = await saveSheetSyncConfigAction(cfg);
      setMsg(r.success ? { ok: true, text: "Connection settings saved." } : { ok: false, text: r.error });
    });

  const sync = () =>
    start(async () => {
      setBusy("Reading the Google Sheet and updating stock…");
      const r = await runSheetSyncAction();
      setBusy("");
      if (r.success) {
        setResult(r.summary);
        setMsg({ ok: true, text: `Synced: ${r.summary.onHandUnits} units on hand, ${r.summary.balancesChanged} stock lines changed.` });
      } else setMsg({ ok: false, text: r.error });
    });

  const upload = async (file: File) => {
    setMsg(null);
    setBusy(`Reading ${file.name} in your browser (big files take ~30s)…`);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { sheets: ["LOTS", "SALES", "ENRICHMENT"], cellDates: false });
      const grid = (n: string) => (wb.Sheets[n] ? compact(XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }) as Cell[][]) : null);
      const lots = grid("LOTS");
      if (!lots) {
        const sales = grid("SALES");
        if (!sales) throw new Error("No LOTS or SALES tab found in this file.");
        setBusy("Updating the sales history from the file…");
        start(async () => {
          const r = await importSheetSalesAction({ fileName: file.name, sales });
          setBusy("");
          setMsg(r.success ? { ok: true, text: `Imported ${r.sales} sales (${r.lines} lines). Lots and stock were not in this file and stay as they are.` } : { ok: false, text: r.error });
        });
        return;
      }
      setBusy("Updating stock from the file…");
      start(async () => {
        const r = await importWorkbookRowsAction({ fileName: file.name, lots, sales: grid("SALES"), enrichment: grid("ENRICHMENT") });
        setBusy("");
        if (r.success) {
          setResult(r.summary);
          setMsg({ ok: true, text: `Imported: ${r.summary.onHandUnits} units on hand, ${r.summary.balancesChanged} stock lines changed.` });
        } else setMsg({ ok: false, text: r.error });
      });
    } catch (e) {
      setBusy("");
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not read the file." });
    }
  };

  const f = (k: keyof Config) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setCfg((c) => ({ ...c, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.type === "number" ? Number(e.target.value) : e.target.value }));

  return (
    <div className="space-y-6 text-xs font-semibold text-slate-700 dark:text-slate-300">
      {/* Status + actions */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-white">Sheet → tool mirror</div>
            <div className="text-[11px] text-slate-500 font-medium">
              Last sync: {lastSyncAt ? formatDateTime(lastSyncAt) : "never"}
              {lastStatus && lastStatus !== "OK" && <span className="text-red-600"> · {lastStatus}</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={sync} disabled={isPending || !!busy} className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50">
              <RefreshCw className={`w-3.5 h-3.5 ${isPending ? "animate-spin" : ""}`} /> Sync now from Google Sheet
            </button>
            {canAdmin && (
              <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                <Upload className="w-3.5 h-3.5" /> Import .xlsx export
                <input type="file" accept=".xlsx" className="hidden" disabled={isPending || !!busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              </label>
            )}
          </div>
        </div>
        {busy && <div className="text-blue-600">{busy}</div>}
        {msg && (
          <div className={`flex items-start gap-2 ${msg.ok ? "text-emerald-700" : "text-red-600"}`}>
            {msg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
            {msg.text}
          </div>
        )}
        <p className="text-[11px] text-slate-500 font-medium">
          The sheet&apos;s <b>LOTS</b> tab sets the stock: every sync rebuilds stock per set and per
          owner (Company / Private) from the lot lines, mirrors the lots as purchases (DELIVERY lines appear as pending in Receiving), imports
          the <b>SALES</b> tab as sales history, and takes themes from <b>ENRICHMENT</b>. Stock you add in the tool itself (Purchases →
          Receiving) is never overwritten, and a set that changed on Shopify after its number last moved in the sheet keeps the Shopify
          change.
        </p>
      </div>

      {/* Last result */}
      {result && (
        <div className={card}>
          <div className="text-sm font-bold text-slate-900 dark:text-white">Last result · {result.source}</div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              ["Lot lines", result.lotLines],
              ["Lots", result.lots],
              ["Products", `${result.products} (${result.productsCreated} new)`],
              ["Units on hand", result.onHandUnits],
              ["Awaiting delivery", result.pendingDeliveryUnits],
              ["Stock lines changed", `${result.balancesChanged} (+${result.unitsAdded} / −${result.unitsRemoved})`],
              ["Sales imported", `${result.salesImported} (${result.saleLinesImported} lines)`],
              ["Sheet issues", result.issueCount],
            ].map(([k, v]) => (
              <div key={String(k)} className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/40">
                <div className="text-[10px] uppercase tracking-widest text-slate-400">{k}</div>
                <div className="text-sm font-black text-slate-900 dark:text-white">{v}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {Object.entries(result.unitsByStatus).map(([s, n]) => (
              <span key={s} className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700">
                {s}: {n}
              </span>
            ))}
            {Object.entries(result.unitsByOwnership).map(([s, n]) => (
              <span key={s} className="px-2 py-1 rounded border border-blue-200 text-blue-700">
                {s}: {n}
              </span>
            ))}
          </div>
          {result.issues.length > 0 && (
            <details>
              <summary className="cursor-pointer text-amber-700">
                {result.issueCount} data issues found in the sheet (click to review; nothing was blocked)
              </summary>
              <div className="mt-2 max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {result.issues.map((i, n) => (
                  <div key={n} className="py-1.5 flex gap-3">
                    <span className="text-slate-400 w-24 shrink-0">
                      {i.tab}
                      {i.row ? ` r${i.row}` : ""}
                    </span>
                    <span className="text-slate-500 w-28 shrink-0 truncate">{i.ref}</span>
                    <span>{i.message}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* Connection settings */}
      {canAdmin && (
        <div className={card}>
          <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Link2 className="w-4 h-4" /> Connection
          </div>
          <div className="space-y-1.5">
            <label className="text-[10px] uppercase tracking-widest text-slate-400">Google Sheet link</label>
            <input className={input} value={cfg.spreadsheetId} onChange={f("spreadsheetId")} placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
            <p className="text-[11px] text-slate-500 font-medium">
              {serviceEmail ? (
                <>
                  Private access is ready: share the sheet (Viewer) with <b className="select-all">{serviceEmail}</b>.
                </>
              ) : hasApiKey ? (
                <>An API key is configured: the sheet must be shared as &quot;Anyone with the link can view&quot;.</>
              ) : (
                <>
                  To read a private sheet, add a Google service-account key as <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> in Railway, then share the
                  sheet with its e-mail. Or use the CSV links below.
                </>
              )}
            </p>
          </div>
          <details>
            <summary className="cursor-pointer text-slate-500">Alternative: CSV links per tab (File → Share → Publish to web → tab → CSV)</summary>
            <div className="grid md:grid-cols-3 gap-3 mt-3">
              <input className={input} value={cfg.lotsCsvUrl} onChange={f("lotsCsvUrl")} placeholder="LOTS tab CSV link (required)" />
              <input className={input} value={cfg.salesCsvUrl} onChange={f("salesCsvUrl")} placeholder="SALES tab CSV link (optional)" />
              <input className={input} value={cfg.enrichmentCsvUrl} onChange={f("enrichmentCsvUrl")} placeholder="ENRICHMENT tab CSV link (optional)" />
            </div>
          </details>
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2">
              Auto-sync every
              <input type="number" min={0} max={1440} className={`${input} w-20`} value={cfg.autoSyncMinutes} onChange={f("autoSyncMinutes")} />
              minutes (0 = off)
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={cfg.zeroMissing} onChange={f("zeroMissing")} />
              Set stock to 0 for items that are not in the sheet
            </label>
          </div>
          <button onClick={save} disabled={isPending} className="px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 dark:text-slate-900 text-white font-bold disabled:opacity-50">
            Save connection
          </button>
        </div>
      )}
    </div>
  );
}
