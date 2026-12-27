"use client";

import { useState } from "react";

export interface ChartSeries {
  key: string;
  label: string;
  /** Tailwind background classes, light and dark. */
  color: string;
}

const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

function niceMax(v: number): number {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 8, 10].map((m) => m * p).find((m) => m >= v)!;
}
const axis = (v: number, max: number) => (v > 0 && max >= 10_000 ? `€${v / 1000}K` : `€${v.toLocaleString("en-IE")}`);
const label = (month: string, long = false) =>
  new Intl.DateTimeFormat("en-GB", { month: long ? "long" : "short", ...(long ? { year: "numeric" } : {}), timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

/** Columns per month: stacked parts of one total, or side by side when the series are not parts of a total. */
export default function SalesByMonthChart({
  months,
  series,
  sideBySide = false,
}: {
  months: { month: string; values: Record<string, number> }[];
  series: ChartSeries[];
  sideBySide?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const totals = months.map((m) => series.reduce((a, s) => a + (m.values[s.key] ?? 0), 0));
  const max = niceMax(Math.max(...(sideBySide ? months.flatMap((m) => series.map((s) => m.values[s.key] ?? 0)) : totals), 0));
  const showTotal = series.length > 1 && !sideBySide;
  const ticks = [max, max * 0.75, max * 0.5, max * 0.25, 0];
  const every = Math.ceil(months.length / 14);

  return (
    <div>
      {series.length > 1 && (
        <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-600 dark:text-slate-400">
          {series.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-sm ${s.color}`} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-3">
        <div className="flex h-56 w-12 flex-col justify-between text-right text-xs tabular-nums text-slate-600 dark:text-slate-400">
          {ticks.map((t) => (
            <span key={t} className="-my-2">
              {axis(t, max)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-56" onMouseLeave={() => setActive(null)}>
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 h-px bg-slate-200 dark:bg-slate-800" style={{ bottom: `${(t / max) * 100}%` }} />
            ))}
            <div className="absolute inset-0 flex">
              {months.map((m, i) => (
                <button
                  key={m.month}
                  type="button"
                  aria-label={`${label(m.month, true)}: ${
                    sideBySide ? series.map((s) => `${s.label} ${eur.format(m.values[s.key] ?? 0)}`).join(", ") : eur.format(totals[i])
                  }`}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className={`flex h-full flex-1 items-end justify-center outline-none ${active === i ? "bg-slate-500/10" : ""}`}
                >
                  <span className={`flex h-full w-[70%] gap-0.5 ${sideBySide ? "max-w-12 items-end justify-center" : "max-w-6 flex-col-reverse"}`}>
                    {series
                      .filter((s) => (m.values[s.key] ?? 0) > 0)
                      .map((s, k, shown) => (
                        <span
                          key={s.key}
                          className={`block ${sideBySide ? "max-w-6 flex-1" : "w-full"} ${s.color} ${sideBySide || k === shown.length - 1 ? "rounded-t" : ""}`}
                          style={{ height: `${(m.values[s.key] / max) * 100}%` }}
                        />
                      ))}
                  </span>
                </button>
              ))}
            </div>
            {active !== null && (
              <div
                className="pointer-events-none absolute top-0 z-10 w-52 rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
                style={active < months.length / 2 ? { left: `${((active + 1) / months.length) * 100}%` } : { right: `${((months.length - active) / months.length) * 100}%` }}
              >
                <p className="font-semibold">{label(months[active].month, true)}</p>
                {series
                  .filter((s) => months[active].values[s.key])
                  .map((s) => (
                    <p key={s.key} className="mt-1 flex items-center justify-between gap-3">
                      <span className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
                        <span className={`h-2.5 w-2.5 rounded-sm ${s.color}`} />
                        {s.label}
                      </span>
                      <span className="tabular-nums">{eur.format(months[active].values[s.key])}</span>
                    </p>
                  ))}
                {showTotal && (
                  <p className="mt-2 flex justify-between border-t border-slate-200 pt-2 font-semibold dark:border-slate-700">
                    <span>Total</span>
                    <span className="tabular-nums">{eur.format(totals[active])}</span>
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="mt-2 flex text-xs text-slate-600 dark:text-slate-400">
            {months.map((m, i) => (
              <span key={m.month} className="flex-1 text-center">
                {(months.length - 1 - i) % every === 0 ? label(m.month) : ""}
              </span>
            ))}
          </div>
        </div>
      </div>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-slate-600 dark:text-slate-400">Show as table</summary>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full tabular-nums">
            <thead>
              <tr className="text-left text-slate-600 dark:text-slate-400">
                <th className="py-1 font-medium">Month</th>
                {series.map((s) => (
                  <th key={s.key} className="py-1 text-right font-medium">
                    {s.label}
                  </th>
                ))}
                {!sideBySide && <th className="py-1 text-right font-medium">Total</th>}
              </tr>
            </thead>
            <tbody>
              {months.map((m, i) => (
                <tr key={m.month}>
                  <td className="py-1">{label(m.month, true)}</td>
                  {series.map((s) => (
                    <td key={s.key} className="py-1 text-right">
                      {eur.format(m.values[s.key] ?? 0)}
                    </td>
                  ))}
                  {!sideBySide && <td className="py-1 text-right font-semibold">{eur.format(totals[i])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
