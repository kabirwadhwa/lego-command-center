"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { importCatawikiOrdersAction } from "@/app/actions/catawikiActions";
import { exportTime, FileCell, parseOrdersFile } from "@/services/catawiki/ordersFile";

export default function CatawikiUpload() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    setLines([]);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: false });
      const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }) as FileCell[][];
      const { rows, unknownStatuses, skipped } = parseOrdersFile(grid);
      const r = await importCatawikiOrdersAction({ fileName: file.name, exportedAt: exportTime(file.name), rows });
      if (!r.success) {
        setError(r.error);
        return;
      }
      const c = r.changes;
      const changed = [
        [c.newSales, "new sales"],
        [c.toShip, "to ship"],
        [c.delivered, "delivered"],
        [c.waiting, "waiting for payment"],
        [c.unpaid, "never paid"],
        [c.cancelled, "cancelled"],
        [c.paidOut, "paid out"],
      ].filter(([count]) => count);
      setLines(
        [
          changed.length ? `Changed: ${changed.map(([count, label]) => `${count} ${label}`).join(", ")}.` : "Nothing changed since the last upload.",
          `${r.rebuild.matched} of ${r.rebuild.sales} sales are linked to the inventory, ${r.rebuild.withCost} with a known cost.`,
          r.rebuild.linkedToSheet ? `${r.rebuild.linkedToSheet} were also in the Google Sheet and count once.` : "",
          r.stock.waiting ? `${r.stock.waiting} units are ready to come off your stock. Check the list below first.` : "",
          r.stock.moved ? `Stock updated by ${r.stock.moved} unit${r.stock.moved === 1 ? "" : "s"}.` : "",
          r.pushed ? `Sent to ${r.pushed} phone${r.pushed === 1 ? "" : "s"}.` : "",
          unknownStatuses.length ? `Unknown status in the file: ${unknownStatuses.join(", ")}. Counted as sold.` : "",
          skipped ? `${skipped} unreadable rows were skipped.` : "",
        ].filter(Boolean)
      );
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The file could not be read.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-xl text-sm text-slate-600 dark:text-slate-400">
          On Catawiki, open{" "}
          <a href="https://www.catawiki.com/en/f/seller/orders" target="_blank" rel="noreferrer" className="font-semibold text-blue-600 dark:text-blue-400">
            Orders
          </a>
          , choose Export data and upload the file here, one file per Catawiki account. Buyer names and addresses stay on this computer.
        </p>
        <label className={`cursor-pointer rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white focus-within:ring-2 focus-within:ring-blue-400 hover:bg-blue-700 ${busy ? "pointer-events-none opacity-50" : ""}`}>
          {busy ? "Uploading…" : "Upload Orders file"}
          <input
            ref={input}
            type="file"
            accept=".xlsx,.csv"
            disabled={busy}
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
            }}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="mt-4 text-sm font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {lines.length > 0 && (
        <ul role="status" className="mt-4 space-y-1 text-sm">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
