"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ScanBarcode, CheckCircle2, AlertTriangle, XCircle, PackageCheck } from "lucide-react";
import {
  receivePurchaseItemAction,
  scanBarcodeAction,
  linkBarcodeAndReceiveAction,
} from "@/app/actions/receivingActions";

interface Row {
  id: string;
  supplier: string;
  purchaseDate: string;
  setNumber: string;
  name: string;
  sku: string;
  ean: string | null;
  account: string;
  accountType: string;
  quantity: number;
  received: number;
  location: string | null;
  sheet?: boolean;
  lastReceivedAt?: string;
}

interface LogEntry {
  kind: "ok" | "warn" | "err";
  text: string;
  at: string;
  unknownCode?: string;
}

function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const o = ctx.createOscillator();
    o.frequency.value = ok ? 880 : 220;
    o.connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + (ok ? 0.08 : 0.3));
  } catch {
    /* audio not available */
  }
}

export default function ReceivingClient({
  canEdit,
  pending,
  recent,
  locations,
}: {
  canEdit: boolean;
  pending: Row[];
  recent: Row[];
  locations: string[];
}) {
  const [code, setCode] = useState("");
  const [location, setLocation] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [linkTarget, setLinkTarget] = useState("");
  const [isPending, startTransition] = useTransition();
  const scanRef = useRef<HTMLInputElement>(null);

  const focusScan = () => setTimeout(() => scanRef.current?.focus(), 0);
  useEffect(() => {
    focusScan();
  }, []);

  const push = (e: Omit<LogEntry, "at">) =>
    setLog((l) => [{ ...e, at: new Date().toLocaleTimeString() }, ...l].slice(0, 20));

  const onScan = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setCode("");
    startTransition(async () => {
      const res = await scanBarcodeAction({ code: value, location: location || undefined });
      if (!res.success) {
        beep(false);
        push({ kind: "err", text: res.error });
      } else if (res.data.status === "RECEIVED") {
        beep(true);
        push({
          kind: "ok",
          text: `+1 ${res.data.productName} (${res.data.sku}) → ${res.data.accountName}. ${res.data.remaining} left on that line.`,
        });
      } else if (res.data.status === "SHEET_MANAGED") {
        beep(false);
        push({ kind: "warn", text: `${res.data.productName}: this delivery is tracked in the Google Sheet. Mark it AVAILABLE there and sync.` });
      } else if (res.data.status === "NO_PENDING") {
        beep(false);
        push({ kind: "warn", text: `${res.data.productName}: no open purchase for this item. Log a purchase first.` });
      } else {
        beep(false);
        push({ kind: "err", text: `Unknown barcode ${res.data.code}. Link it to a pending line below.`, unknownCode: res.data.code });
      }
      focusScan();
    });
  };

  const receiveLine = (row: Row) => {
    const remaining = row.quantity - row.received;
    const n = parseInt(qty[row.id] ?? String(remaining), 10);
    startTransition(async () => {
      const res = await receivePurchaseItemAction({ purchaseItemId: row.id, quantity: n, location: location || undefined });
      if (res.success) {
        push({ kind: "ok", text: `Received ${n} x ${row.name} (${row.sku}) → ${row.account}.` });
        setQty((q) => ({ ...q, [row.id]: "" }));
      } else push({ kind: "err", text: res.error });
      focusScan();
    });
  };

  const linkUnknown = (unknownCode: string) => {
    if (!linkTarget) return;
    startTransition(async () => {
      const res = await linkBarcodeAndReceiveAction({ code: unknownCode, purchaseItemId: linkTarget, location: location || undefined });
      if (res.success) {
        beep(true);
        push({ kind: "ok", text: `Barcode ${unknownCode} saved on ${res.data.sku} and 1 unit received.` });
        setLinkTarget("");
      } else push({ kind: "err", text: res.error });
      focusScan();
    });
  };

  const lastUnknown = log[0]?.unknownCode;
  const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm";
  const input =
    "bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-2 text-xs outline-none focus:border-blue-500";

  return (
    <div className="space-y-6 text-xs">
      {/* Scanner */}
      {canEdit && (
        <div className={`${card} p-5 space-y-4`}>
          <div className="flex flex-wrap items-end gap-4">
            <div className="flex-1 min-w-[260px] space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <ScanBarcode className="w-3.5 h-3.5" /> Scan barcode (EAN, SKU or set number)
              </label>
              <input
                ref={scanRef}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onScan(code);
                  }
                }}
                autoComplete="off"
                placeholder="Click here and scan. Each scan receives 1 unit."
                className={`${input} w-full text-base font-mono py-3`}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Put away at location</label>
              <select value={location} onChange={(e) => setLocation(e.target.value)} className={`${input} min-w-[180px] py-3`}>
                <option value="">(keep current location)</option>
                {locations.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-[10px] text-slate-400">
            USB scanners type the code and press Enter, so no setup is needed. Keep the cursor in the box. Manage locations on the Inventory tab.
          </p>

          {lastUnknown && pending.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40">
              <span className="font-bold text-red-700">Link {lastUnknown} to:</span>
              <select value={linkTarget} onChange={(e) => setLinkTarget(e.target.value)} className={input}>
                <option value="">Choose pending item…</option>
                {pending.filter((p) => !p.sheet).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.setNumber} {p.name} · {p.supplier} · {p.account}
                  </option>
                ))}
              </select>
              <button
                disabled={!linkTarget || isPending}
                onClick={() => linkUnknown(lastUnknown)}
                className="px-3 py-2 rounded-lg bg-red-600 text-white font-bold disabled:opacity-50"
              >
                Save barcode & receive 1
              </button>
            </div>
          )}

          {log.length > 0 && (
            <ul className="space-y-1 max-h-48 overflow-y-auto">
              {log.map((l, i) => (
                <li key={i} className="flex items-start gap-2">
                  {l.kind === "ok" ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : l.kind === "warn" ? (
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                  )}
                  <span className="text-slate-400 w-16 shrink-0">{l.at}</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{l.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Pending lines */}
      <div className={`${card} overflow-hidden`}>
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 font-bold text-sm text-slate-900 dark:text-white">
          Awaiting receipt ({pending.length})
        </div>
        <table className="w-full text-left">
          <thead className="text-[10px] uppercase tracking-wider text-slate-400 bg-slate-50 dark:bg-slate-950/40">
            <tr>
              <th className="py-2.5 px-5">Product</th>
              <th className="py-2.5 px-3">Supplier / date</th>
              <th className="py-2.5 px-3">Account</th>
              <th className="py-2.5 px-3 text-center">Received</th>
              <th className="py-2.5 px-3">Location</th>
              {canEdit && <th className="py-2.5 px-5 text-right">Mark received</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-semibold text-slate-700 dark:text-slate-300">
            {pending.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-slate-400">
                  Nothing waiting. Log new purchases in the Purchases tab.
                </td>
              </tr>
            ) : (
              pending.map((r) => {
                const remaining = r.quantity - r.received;
                return (
                  <tr key={r.id}>
                    <td className="py-3 px-5">
                      <span className="font-bold text-slate-900 dark:text-white block">
                        {r.setNumber} · {r.name}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        SKU {r.sku}
                        {r.ean ? ` · EAN ${r.ean}` : " · no barcode yet"}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      {r.supplier}
                      <span className="block text-[10px] text-slate-400">{new Date(r.purchaseDate).toLocaleDateString()}</span>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                          r.accountType === "PERSONAL" ? "bg-purple-50 text-purple-700 border-purple-200" : "bg-blue-50 text-blue-700 border-blue-200"
                        }`}
                      >
                        {r.account}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-center">
                      {r.received}/{r.quantity}
                    </td>
                    <td className="py-3 px-3 text-slate-500">{r.location || "—"}</td>
                    {canEdit && r.sheet && (
                      <td className="py-3 px-5 text-right text-[10px] text-emerald-700" title="Mirrored from the Google Sheet LOTS tab">
                        Google Sheet · update status there
                      </td>
                    )}
                    {canEdit && !r.sheet && (
                      <td className="py-3 px-5">
                        <div className="flex justify-end gap-2">
                          <input
                            type="number"
                            min={1}
                            max={remaining}
                            value={qty[r.id] ?? String(remaining)}
                            onChange={(e) => setQty((q) => ({ ...q, [r.id]: e.target.value }))}
                            className={`${input} w-16 text-center`}
                          />
                          <button
                            disabled={isPending}
                            onClick={() => receiveLine(r)}
                            className="flex items-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50"
                          >
                            <PackageCheck className="w-3.5 h-3.5" /> Receive
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Recently received */}
      <div className={`${card} overflow-hidden`}>
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 font-bold text-sm text-slate-900 dark:text-white">
          Recently received
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {recent.length === 0 ? (
            <div className="py-8 text-center text-slate-400 font-semibold">No receipts yet.</div>
          ) : (
            recent.map((r) => (
              <div key={r.id} className="px-5 py-2.5 flex justify-between font-semibold text-slate-600 dark:text-slate-300">
                <span>
                  {r.setNumber} · {r.name} <span className="text-slate-400">({r.account})</span>
                </span>
                <span className="text-slate-400">
                  {r.received}/{r.quantity} · {r.lastReceivedAt && new Date(r.lastReceivedAt).toLocaleString()}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
