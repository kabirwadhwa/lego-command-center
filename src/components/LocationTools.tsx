"use client";

import { useState, useTransition } from "react";
import { Upload } from "lucide-react";
import { importLocationMasterAction, takeOutAction } from "@/app/actions/locationActions";

/** Uploads the location master workbook. It is read in the browser; only the rows are sent. */
export function LocationImport() {
  const [message, setMessage] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);
  const [isPending, start] = useTransition();

  const upload = (file: File) =>
    start(async () => {
      setMessage(null);
      try {
        const XLSX = await import("xlsx");
        const book = XLSX.read(await file.arrayBuffer());
        const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: "", blankrows: true });
        const res = await importLocationMasterAction({ grid });
        if (res.success) {
          setMessage({ ok: true, text: `${res.data.created} locations added, ${res.data.updated} updated.`, issues: res.data.issues });
        } else setMessage({ ok: false, text: res.error });
      } catch {
        setMessage({ ok: false, text: "That file could not be read. Upload the location master as .xlsx." });
      }
    });

  return (
    <div className="flex flex-wrap items-center gap-3 text-xs">
      <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer">
        <Upload className="w-3.5 h-3.5" /> {isPending ? "Importing…" : "Import location master (.xlsx)"}
        <input
          type="file"
          accept=".xlsx"
          className="sr-only"
          disabled={isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) upload(file);
          }}
        />
      </label>
      {message && (
        <div role="status" className={`font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>
          {message.text}
          {message.issues?.map((i) => (
            <span key={i} className="block text-amber-700 dark:text-amber-400">
              {i}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** "It left from here": removes the missing units from the location the person points at. */
export function LeftFromHere({
  productVariantId,
  excess,
  places,
}: {
  productVariantId: string;
  excess: number;
  places: { locationId: string; name: string; quantity: number }[];
}) {
  const [error, setError] = useState("");
  const [isPending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {places.map((p) => (
        <button
          key={p.locationId}
          type="button"
          disabled={isPending}
          onClick={() =>
            start(async () => {
              const res = await takeOutAction({ productVariantId, locationId: p.locationId, quantity: Math.min(excess, p.quantity) });
              setError(res.success ? "" : res.error);
            })
          }
          className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white dark:bg-slate-900 font-bold text-amber-900 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          {Math.min(excess, p.quantity)} left {p.name} (×{p.quantity})
        </button>
      ))}
      {error && <span className="text-red-600 font-semibold">{error}</span>}
    </div>
  );
}
