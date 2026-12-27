"use client";

import { useState, useTransition } from "react";
import type { RadarState } from "@/components/RadarPanel";
import { testConnectionsAction } from "@/app/actions/radarActions";
import type { ConnectionTest } from "@/services/scouting/health";

/** What is switched off or missing, so a scan never quietly looks at less than you think. */
function problems(r: RadarState): string[] {
  const out: string[] = [];
  if (!r.brickLink) out.push("BrickLink is not searched: the live tool does not have SCRAPER_API_KEY (Bright Data). If it is saved in Railway, press Deploy there.");
  else if (!r.unlocker) out.push("Shops that block automated visits cannot be read: SCRAPER_API_KEY (Bright Data) is missing.");
  if (!r.searchKey) out.push("Web shops are not searched: BRAVE_SEARCH_API_KEY is missing.");
  if (!r.factsKey) out.push("Set values are missing: BRICKECONOMY_API_KEY is not set.");
  if (!r.settings.enabled) out.push("The Radar is off: nothing is searched by itself.");
  if (r.channels.length === 0) out.push("No phone or other alert is set up: deals only show here.");
  const last = r.runs[0];
  if (last?.status === "ERROR") out.push(`The last Radar run failed: ${last.error ?? "unknown error"}`);
  return out;
}

export default function ScoutHealth({ radar, canEdit }: { radar: RadarState; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [tests, setTests] = useState<ConnectionTest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = problems(radar);

  const run = () =>
    start(async () => {
      setError(null);
      try {
        setTests(await testConnectionsAction());
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    });

  return (
    <section
      aria-label="Scouting health"
      className={`rounded-xl border px-4 py-3 text-xs ${list.length ? "border-amber-500/30 bg-amber-500/5" : "border-emerald-500/30 bg-emerald-500/5"}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        {list.length === 0 ? (
          <p className="text-emerald-300">Everything is set up: BrickLink, web shops, set values, Radar and alerts.</p>
        ) : (
          <ul className="space-y-1 text-amber-200">
            {list.map((p) => (
              <li key={p}>⚠ {p}</li>
            ))}
          </ul>
        )}
        {canEdit && (
          <button onClick={run} disabled={pending} className="rounded-lg bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-60">
            {pending ? "Testing…" : "Test connections"}
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-red-300">{error}</p>}
      {tests && (
        <ul className="mt-3 grid gap-1 border-t border-slate-800 pt-3 sm:grid-cols-2">
          {tests.map((t) => (
            <li key={t.name} className="text-slate-300">
              <span className={t.ok ? "text-emerald-400" : "text-red-300"}>{t.ok ? "✓" : "✗"}</span> <b>{t.name}</b>: {t.detail}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
