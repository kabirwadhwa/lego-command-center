"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import * as XLSX from "xlsx";
import { Download } from "lucide-react";
import { selectForCatawikiAction, setCatawikiQuantityAction } from "@/app/actions/catawikiActions";
import { formatDate } from "@/lib/dates";
import type { CatawikiPick } from "@/services/catawiki/selection";

/** Tick box in the inventory table. Saved at once, so it survives paging and searching. */
export function CatawikiCheckbox({ variantId, name, selected, disabled }: { variantId: string; name: string; selected: boolean; disabled: boolean }) {
  const [on, setOn] = useState(selected);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <input
        type="checkbox"
        className="h-4 w-4 cursor-pointer accent-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
        aria-label={`Select ${name} for Catawiki`}
        checked={on}
        disabled={disabled || pending}
        onChange={(e) => {
          const next = e.target.checked;
          setOn(next);
          start(async () => {
            const r = await selectForCatawikiAction(variantId, next).catch(() => ({ success: false, error: "No connection. Try again." }));
            setError(r.success ? null : (r.error ?? "That did not work."));
            if (!r.success) setOn(!next);
          });
        }}
      />
      {error && (
        <span role="alert" className="mt-1 block text-[11px] text-red-700 dark:text-red-400">
          {error}
        </span>
      )}
    </>
  );
}

function PickRow({ pick, canEdit }: { pick: CatawikiPick; canEdit: boolean }) {
  const [quantity, setQuantity] = useState(String(pick.quantity));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (action: () => Promise<{ success: boolean; error?: string }>, undo?: () => void) =>
    start(async () => {
      const r = await action().catch(() => ({ success: false, error: "No connection. Try again." }));
      setError(r.success ? null : (r.error ?? "That did not work."));
      if (!r.success) undo?.();
    });
  const save = () => {
    if (Number(quantity) === pick.quantity) return;
    run(() => setCatawikiQuantityAction(pick.productVariantId, Number(quantity)), () => setQuantity(String(pick.quantity)));
  };
  const td = "px-4 py-3 align-top";

  return (
    <tr>
      <td className={`${td} font-bold`}>
        <Link href={`/inventory/${pick.productVariantId}`} className="text-blue-700 hover:underline dark:text-blue-400">
          {pick.setNumber}
        </Link>
      </td>
      <td className={`${td} min-w-[200px]`}>
        {pick.name}
        <span className="block text-xs text-slate-500 dark:text-slate-400">
          {pick.theme} · {pick.condition}
        </span>
      </td>
      <td className={td}>
        <input
          type="number"
          min={1}
          max={pick.stock}
          value={quantity}
          disabled={!canEdit || pending}
          aria-label={`How many of ${pick.setNumber}`}
          onChange={(e) => setQuantity(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="w-20 rounded-lg border border-slate-300 bg-transparent px-2 py-1 tabular-nums dark:border-slate-700"
        />
        {error ? (
          <span role="alert" className="mt-1 block text-xs text-red-700 dark:text-red-400">
            {error}
          </span>
        ) : (
          pick.quantity > pick.stock && <span className="mt-1 block text-xs text-amber-700 dark:text-amber-400">Only {pick.stock} left in stock</span>
        )}
      </td>
      <td className={`${td} tabular-nums`}>{pick.stock}</td>
      <td className={`${td} whitespace-nowrap`}>
        {pick.places.length ? pick.places.map((p) => <span key={p} className="block">{p}</span>) : <span className="text-slate-500">No place yet</span>}
      </td>
      <td className={`${td} whitespace-nowrap`}>
        {formatDate(pick.addedAt)}
        <span className="block text-xs text-slate-500 dark:text-slate-400">{pick.addedBy}</span>
      </td>
      <td className={`${td} text-right`}>
        {canEdit && (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => selectForCatawikiAction(pick.productVariantId, false))}
            className="rounded-lg border border-slate-300 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            Remove
          </button>
        )}
      </td>
    </tr>
  );
}

// Meant to leave the house: no places and no purchase prices in it.
function download(picks: CatawikiPick[]) {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["Set number", "Name", "Theme", "Condition", "Quantity"],
    ...picks.map((p) => [p.setNumber, p.name, p.theme, p.condition, p.quantity]),
  ]);
  sheet["!cols"] = [{ wch: 12 }, { wch: 48 }, { wch: 22 }, { wch: 16 }, { wch: 10 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Catawiki");
  XLSX.writeFile(book, `catawiki-selection-${formatDate(new Date()).replaceAll("/", "-")}.xlsx`);
}

export function CatawikiPicks({ picks, canEdit }: { picks: CatawikiPick[]; canEdit: boolean }) {
  const units = picks.reduce((n, p) => n + p.quantity, 0);
  const th = "px-4 py-3 font-semibold";
  return (
    <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="text-sm font-semibold">
          {picks.length} {picks.length === 1 ? "set" : "sets"}, {units} {units === 1 ? "box" : "boxes"}
        </p>
        <button
          type="button"
          onClick={() => download(picks)}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700"
        >
          <Download className="h-4 w-4" /> Download for Excel
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-y border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th className={th}>Set</th>
              <th className={th}>Name</th>
              <th className={th}>To auction</th>
              <th className={th}>In stock</th>
              <th className={th}>Place</th>
              <th className={th}>Selected</th>
              <th className={th}>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {picks.map((p) => (
              <PickRow key={p.productVariantId} pick={p} canEdit={canEdit} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
