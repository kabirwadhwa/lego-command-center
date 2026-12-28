"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, MapPin, ScanBarcode, X } from "lucide-react";
import { linkBarcodeAction, lookupScanAction, moveStockAction, putAwayAction, takeOutAction } from "@/app/actions/locationActions";
import type { ScannedItem } from "@/services/locationService";
import { beep } from "@/lib/beep";
import { formatTime } from "@/lib/dates";

type Mode = "FIND" | "PUT" | "MOVE" | "TAKE";
interface Loc {
  id: string;
  name: string;
}
interface LogEntry {
  ok: boolean;
  text: string;
  at: string;
}

const MODES: { id: Mode; label: string; steps: string }[] = [
  { id: "PUT", label: "Put away", steps: "Scan the location label, then every box you put there. The location stays active until you scan another one." },
  { id: "MOVE", label: "Move", steps: "Scan the box, then the label of its new location." },
  { id: "TAKE", label: "Take out", steps: "Scan the location label, then every box you take from it. Stock totals do not change: the sale does that." },
  { id: "FIND", label: "Find", steps: "Scan a box or type a set number to see where it is. Scan a location label to see what is there." },
];

const places = (i: ScannedItem) => i.places.map((p) => `${p.name} ×${p.quantity}`).join(", ") || "no location yet";

export default function LocationScanner({ canEdit }: { canEdit: boolean }) {
  const router = useRouter();
  const [mode, setModeState] = useState<Mode>(canEdit ? "PUT" : "FIND");
  const [location, setLocationState] = useState<Loc | null>(null);
  const [code, setCode] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [log, setLog] = useState<LogEntry[]>([]);
  const [found, setFound] = useState<ScannedItem[]>([]);
  const [choices, setChoices] = useState<ScannedItem[]>([]);
  const [moving, setMovingState] = useState<{ item: ScannedItem; from: string } | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [setNumber, setSetNumber] = useState("");
  const [busy, setBusy] = useState(0);

  const scanRef = useRef<HTMLInputElement>(null);
  // Scans arrive faster than the server answers: they run one by one, each seeing the result of the one before.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const live = useRef({ mode, location, moving, quantity });

  const focusScan = () => setTimeout(() => scanRef.current?.focus(), 0);
  useEffect(() => {
    focusScan();
  }, []);

  const setLocation = (l: Loc | null) => {
    live.current.location = l;
    setLocationState(l);
  };
  const setMoving = (m: { item: ScannedItem; from: string } | null) => {
    live.current.moving = m;
    setMovingState(m);
  };
  const updateQuantity = (q: string) => {
    live.current.quantity = q;
    setQuantity(q);
  };
  const setMode = (m: Mode) => {
    live.current.mode = m;
    setModeState(m);
    setLocation(null);
    setMoving(null);
    setFound([]);
    setChoices([]);
    setUnknown(null);
    updateQuantity("1");
    focusScan();
  };

  const say = (ok: boolean, text: string) => {
    beep(ok);
    setLog((l) => [{ ok, text, at: formatTime(new Date()) }, ...l].slice(0, 30));
  };

  const enqueue = (job: () => Promise<void>) => {
    setBusy((n) => n + 1);
    queue.current = queue.current
      .then(job)
      .catch(() => say(false, "No connection. That scan was not saved, scan it again."))
      .finally(() => setBusy((n) => n - 1));
  };

  const onLocation = async (loc: Loc) => {
    const s = live.current;
    if (s.mode === "FIND") {
      router.push(`/locations?loc=${encodeURIComponent(loc.name)}`);
      return say(true, `Showing what is at ${loc.name}.`);
    }
    if (s.mode !== "MOVE") {
      setLocation(loc);
      return say(true, `${loc.name} is active. Scan the boxes.`);
    }
    if (!s.moving) return say(false, "Scan the box first, then its new location.");
    const { item, from } = s.moving;
    if (!from) return say(false, `${item.name} is in several places. Choose where it comes from first.`);
    const n = Number(s.quantity);
    const res = await moveStockAction({ productVariantId: item.id, fromLocationId: from, toLocationId: loc.id, quantity: n });
    if (!res.success) return say(false, res.error);
    say(true, `Moved ${n} × ${item.name} to ${loc.name}. Now: ${places(res.data)}.`);
    setMoving(null);
    updateQuantity("1");
  };

  const startMove = (item: ScannedItem) => {
    if (item.places.length === 0) return say(false, `${item.name} has no location yet. Use Put away.`);
    setMoving({ item, from: item.places.length === 1 ? item.places[0].locationId : "" });
    say(true, `${item.name}: ${places(item)}. ${item.places.length === 1 ? "Scan the new location." : "Choose where it comes from, then scan the new location."}`);
  };

  const applyItem = async (item: ScannedItem) => {
    const s = live.current;
    setChoices([]);
    if (s.mode === "MOVE") return startMove(item);
    if (!s.location) return say(false, "Scan a location label first.");
    const loc = s.location;
    const n = Number(s.quantity);
    const params = { productVariantId: item.id, locationId: loc.id, quantity: n };
    const res = s.mode === "PUT" ? await putAwayAction(params) : await takeOutAction(params);
    if (!res.success) return say(false, res.error);
    const left = res.data.unplaced;
    say(
      true,
      s.mode === "PUT"
        ? `+${n} ${item.name} at ${loc.name}. ${left ? `${left} still without a place.` : "All units have a place."}`
        : `-${n} ${item.name} from ${loc.name}.`
    );
    updateQuantity("1");
  };

  const onItems = async (items: ScannedItem[]) => {
    const s = live.current;
    setChoices([]);
    if (s.mode === "FIND") {
      setFound(items);
      return say(true, items.map((i) => `${i.setNumber} ${i.name}: ${places(i)}`).join(" | "));
    }
    // One barcode can cover several stock items (e.g. sealed and used): keep those the action applies to.
    const fits = items.filter((i) =>
      s.mode === "PUT" ? i.unplaced > 0 : s.mode === "MOVE" ? i.places.length > 0 : i.places.some((p) => p.locationId === s.location?.id)
    );
    if (fits.length > 1 && (s.mode === "MOVE" || s.location)) {
      setChoices(fits);
      return say(false, "Several stock items share this code. Choose which one it is.");
    }
    return applyItem(fits[0] ?? items[0]);
  };

  const process = async (raw: string) => {
    setUnknown(null);
    const res = await lookupScanAction(raw);
    if (!res.success) return say(false, res.error);
    if (res.data.type === "LOCATION") return onLocation(res.data.location);
    if (res.data.type === "ITEM") return onItems(res.data.items);
    if (canEdit) setUnknown(res.data.code);
    say(false, `Unknown code ${res.data.code}.`);
  };

  const onScan = () => {
    const raw = code.trim();
    setCode("");
    if (raw) enqueue(() => process(raw));
  };

  const link = () => {
    const barcode = unknown;
    if (!barcode || !setNumber.trim()) return;
    enqueue(async () => {
      const res = await linkBarcodeAction({ code: barcode, setNumber });
      if (!res.success) return say(false, res.error);
      say(true, `Barcode saved on ${res.data.setNumber} ${res.data.name}.`);
      setSetNumber("");
      focusScan();
      await process(barcode);
    });
  };

  const input =
    "bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-2 text-xs outline-none focus:border-blue-500";
  const heading = "text-[10px] font-bold uppercase tracking-widest text-slate-400";
  const modes = canEdit ? MODES : MODES.filter((m) => m.id === "FIND");

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm p-5 space-y-4 text-xs">
      <div className="flex flex-wrap gap-2">
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={mode === m.id}
            onClick={() => setMode(m.id)}
            className={`px-4 py-2 rounded-lg border font-bold ${
              mode === m.id
                ? "bg-blue-600 text-white border-blue-600"
                : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="text-slate-500 font-medium">{MODES.find((m) => m.id === mode)!.steps}</p>

      {(mode === "PUT" || mode === "TAKE") && (
        <div
          className={`flex items-center gap-2 px-4 py-3 rounded-lg border text-base font-black ${
            location
              ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-900/40"
              : "border-dashed border-slate-300 dark:border-slate-700 text-slate-400"
          }`}
        >
          <MapPin className="w-5 h-5 shrink-0" />
          {location ? location.name : "No location scanned yet"}
          {location && (
            <button type="button" title="Clear location" onClick={() => { setLocation(null); focusScan(); }} className="ml-auto hover:opacity-60">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {mode === "MOVE" && moving && (
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-900/40 font-bold">
          <span className="text-sm">
            {moving.item.setNumber} · {moving.item.name}
          </span>
          <label className="flex items-center gap-2">
            from
            <select
              value={moving.from}
              onChange={(e) => { setMoving({ ...moving, from: e.target.value }); focusScan(); }}
              className={`${input} text-slate-800 dark:text-slate-100`}
            >
              <option value="">Choose location…</option>
              {moving.item.places.map((p) => (
                <option key={p.locationId} value={p.locationId}>
                  {p.name} (×{p.quantity})
                </option>
              ))}
            </select>
          </label>
          {moving.from && (
            <button
              type="button"
              onClick={() => {
                updateQuantity(String(moving.item.places.find((p) => p.locationId === moving.from)?.quantity ?? 1));
                focusScan();
              }}
              className="underline"
            >
              Move all of them
            </button>
          )}
          <button type="button" title="Cancel move" onClick={() => { setMoving(null); focusScan(); }} className="ml-auto hover:opacity-60">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex-1 min-w-[260px] space-y-1.5">
          <label htmlFor="location-scan" className={`${heading} flex items-center gap-1.5`}>
            <ScanBarcode className="w-3.5 h-3.5" /> Scan here {busy > 0 && <span className="normal-case tracking-normal">saving…</span>}
          </label>
          <input
            id="location-scan"
            ref={scanRef}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onScan();
              }
            }}
            autoComplete="off"
            placeholder="Location label, box barcode, SKU or set number"
            className={`${input} w-full text-base font-mono py-3`}
          />
        </div>
        {mode !== "FIND" && (
          <div className="space-y-1.5">
            <label htmlFor="location-qty" className={heading}>
              Boxes per scan
            </label>
            <input
              id="location-qty"
              type="number"
              min={1}
              value={quantity}
              onChange={(e) => updateQuantity(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && focusScan()}
              className={`${input} block w-24 text-center text-base py-3`}
            />
          </div>
        )}
      </div>

      {choices.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => { enqueue(() => applyItem(c)); focusScan(); }}
              className="px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/20 dark:text-amber-300 font-bold text-left"
            >
              {c.sku}
              <span className="block font-medium">
                {c.condition.replace("_", " ")} · {places(c)}
              </span>
            </button>
          ))}
        </div>
      )}

      {unknown && (
        <form
          onSubmit={(e) => { e.preventDefault(); link(); }}
          className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40"
        >
          <label htmlFor="link-set" className="font-bold text-red-700 dark:text-red-400">
            {unknown} is new. Which set is this box?
          </label>
          <input id="link-set" value={setNumber} onChange={(e) => setSetNumber(e.target.value)} placeholder="Set number on the box" className={input} />
          <button disabled={!setNumber.trim() || busy > 0} className="px-3 py-2 rounded-lg bg-red-600 text-white font-bold disabled:opacity-50">
            Save barcode and continue
          </button>
        </form>
      )}

      {mode === "FIND" && found.length > 0 && (
        <div className="grid md:grid-cols-2 gap-3">
          {found.map((i) => (
            <div key={i.id} className="p-4 rounded-lg border border-slate-200 dark:border-slate-800">
              <span className="font-bold text-sm text-slate-900 dark:text-white">
                {i.setNumber} · {i.name}
              </span>
              <span className="block text-slate-400">
                {i.sku} · {i.onHand} in stock
              </span>
              <div className="flex flex-wrap gap-2 mt-2 font-bold">
                {i.places.map((p) => (
                  <span key={p.locationId} className="px-2.5 py-1 rounded-lg bg-blue-600 text-white">
                    {p.name} ×{p.quantity}
                  </span>
                ))}
                {i.unplaced > 0 && <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900">{i.unplaced} without a place</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {log.length > 0 && (
        <ul className="space-y-1 max-h-48 overflow-y-auto" aria-live="polite">
          {log.map((l, i) => (
            <li key={i} className="flex items-start gap-2">
              {l.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" /> : <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />}
              <span className="text-slate-400 w-20 shrink-0">{l.at}</span>
              <span className="font-semibold text-slate-700 dark:text-slate-200">{l.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
