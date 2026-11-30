"use client";

import { useState, useTransition } from "react";
import { MapPin, Trash2, Plus } from "lucide-react";
import { createLocationAction, deleteLocationAction, setVariantLocationAction } from "@/app/actions/receivingActions";

const input =
  "bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-blue-500";

/** Inline location picker for one inventory row. */
export function LocationSelect({
  variantId,
  current,
  locations,
  canEdit,
}: {
  variantId: string;
  current: string | null;
  locations: string[];
  canEdit: boolean;
}) {
  const [value, setValue] = useState(current ?? "");
  const [isPending, start] = useTransition();
  if (!canEdit) return <span className="text-slate-500">{current || "—"}</span>;
  const opts = current && !locations.includes(current) ? [current, ...locations] : locations;
  return (
    <select
      value={value}
      disabled={isPending}
      onChange={(e) => {
        const next = e.target.value;
        const prev = value;
        setValue(next);
        start(async () => {
          const res = await setVariantLocationAction({ productVariantId: variantId, location: next || null });
          if (!res.success) {
            setValue(prev);
            alert(res.error);
          }
        });
      }}
      className={`${input} max-w-[140px]`}
    >
      <option value="">— none —</option>
      {opts.map((l) => (
        <option key={l} value={l}>
          {l}
        </option>
      ))}
    </select>
  );
}

/** Add / remove locations (manual list for now). */
export function LocationManager({
  locations,
  canEdit,
}: {
  locations: { id: string; name: string; notes: string | null; units: number }[];
  canEdit: boolean;
}) {
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [isPending, start] = useTransition();

  return (
    <div className="space-y-3 text-xs">
      {canEdit && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError("");
            start(async () => {
              const res = await createLocationAction({ name, notes });
              if (res.success) {
                setName("");
                setNotes("");
              } else setError(res.error);
            });
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Garage shelf A3" className={`${input} w-56`} required />
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" className={`${input} w-56`} />
          <button disabled={isPending} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white font-bold disabled:opacity-50">
            <Plus className="w-3.5 h-3.5" /> Add location
          </button>
          {error && <span className="text-red-600 font-semibold self-center">{error}</span>}
        </form>
      )}
      <div className="flex flex-wrap gap-2">
        {locations.length === 0 && <span className="text-slate-400">No locations yet.</span>}
        {locations.map((l) => (
          <span key={l.id} title={l.notes ?? ""} className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 font-semibold">
            <MapPin className="w-3 h-3 text-slate-400" /> {l.name}
            <span className="text-slate-400">({l.units})</span>
            {canEdit && (
              <button
                type="button"
                title="Delete location"
                onClick={() =>
                  start(async () => {
                    const res = await deleteLocationAction({ id: l.id });
                    if (!res.success) setError(res.error);
                  })
                }
                className="text-slate-400 hover:text-red-600"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
