import Link from "next/link";
import { UserRole } from "@prisma/client";
import prisma from "@/lib/prisma";
import { checkRole } from "@/lib/auth";
import { loadCatawikiChecks } from "@/services/performance/salesPerformance";
import { outgoingUnits, shortCatawikiSets, waitingCatawikiStock } from "@/services/catawiki/catawikiStock";
import CatawikiStockApproval from "@/components/CatawikiStockApproval";
import CatawikiUpload from "@/components/CatawikiUpload";
import CatawikiSetForm from "@/components/CatawikiSetForm";

export const dynamic = "force-dynamic";

const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
const time = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Brussels" });

export default async function CatawikiPage() {
  await checkRole([UserRole.ADMIN, UserRole.FAMILY_SELLER]);
  const [c, imports, waiting, short] = await Promise.all([
    loadCatawikiChecks(),
    prisma.catawikiImport.findMany({ orderBy: { createdAt: "desc" }, take: 8 }),
    waitingCatawikiStock(),
    shortCatawikiSets(),
  ]);
  const card = "rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900";
  const muted = "text-sm text-slate-600 dark:text-slate-400";

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Catawiki</h1>
          <p className={`mt-1 ${muted}`}>
            {c.lastImport
              ? `Data from ${time.format(c.lastImport.exportedAt ?? c.lastImport.createdAt)}. Upload a new file to update it.`
              : "Upload the Orders file to bring in the Catawiki sales."}
          </p>
        </div>
        <Link href="/analytics?channel=CATAWIKI" className="text-sm font-semibold text-blue-600 dark:text-blue-400">
          Sales performance
        </Link>
      </header>

      <CatawikiUpload />

      {waiting.length > 0 && (
        <section className={card}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <h2 className="text-base font-semibold">Sold on Catawiki, still in your stock</h2>
              <p className={`mt-1 ${muted}`}>
                Nothing has changed yet. Used sets, and sales the Google Sheet already took off, are left out. When a buyer cancels or never pays, the set comes back.
              </p>
            </div>
            <CatawikiStockApproval units={outgoingUnits(waiting)} />
          </div>
          <div className="mt-4 max-h-[32rem] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white text-left dark:bg-slate-900">
                <tr>
                  <th className="py-2 pr-4 font-semibold">Set</th>
                  <th className="py-2 pr-4 text-right font-semibold">Sold</th>
                  <th className="py-2 pr-4 text-right font-semibold">Stock now</th>
                  <th className="py-2 text-right font-semibold">Stock after</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {waiting.map((l) => (
                  <tr key={l.productVariantId}>
                    <td className="py-2 pr-4">
                      {l.setNumber} {l.name}
                      {l.short > 0 && <span className="block text-amber-700 dark:text-amber-400">{l.short} more sold than the tool has. Please count this set.</span>}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">{l.sold}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{l.stock}</td>
                    <td className="py-2 text-right tabular-nums">{l.stock + l.change}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {short.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">Please count these sets ({short.length})</h2>
          <p className={`mt-1 ${muted}`}>Catawiki sold more of them than the tool had in stock, so a purchase is probably missing in the Google Sheet.</p>
          <ul className="mt-3 max-h-80 divide-y divide-slate-100 overflow-y-auto text-sm dark:divide-slate-800">
            {short.map((s) => (
              <li key={s.setNumber} className="flex justify-between gap-4 py-2">
                <span className="min-w-0 truncate">
                  {s.setNumber} {s.name}
                </span>
                <span className="shrink-0 tabular-nums">{s.units} too few</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {c.objects > 0 && (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <section className={card}>
              <h2 className="text-base font-semibold">To ship ({c.toShip.length})</h2>
              {c.toShip.length === 0 && <p className={`mt-2 ${muted}`}>Nothing to ship.</p>}
              <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                {c.toShip.map((o) => (
                  <li key={o.objectNumber} className="flex justify-between gap-4 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{o.title}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        Ordered {o.orderDate ? time.format(o.orderDate) : ""}
                        {o.country ? ` · to ${o.country}` : ""}
                      </span>
                    </span>
                    {o.orderNumber && (
                      <a
                        href={`https://www.catawiki.com/en/f/seller/orders/${o.orderNumber}/packing_slip`}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 font-semibold text-blue-600 dark:text-blue-400"
                      >
                        Packing slip
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </section>
            <section className={card}>
              <h2 className="text-base font-semibold">Waiting for the buyer to pay ({c.waiting.length})</h2>
              <p className={`mt-1 ${muted}`}>{eur.format(c.waitingValue)} in total. Do not ship these yet.</p>
              <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                {c.waiting.map((o) => (
                  <li key={o.objectNumber} className="flex justify-between gap-4 py-2 text-sm">
                    <span className="min-w-0 truncate">{o.title}</span>
                    <span className="shrink-0 tabular-nums">
                      {eur.format(Number(o.bid))} · {day.format(o.auctionEnd)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <section className={card}>
            <h2 className="text-base font-semibold">Sales without a match in the inventory ({c.unmatched.length})</h2>
            <p className={`mt-1 ${muted}`}>
              {c.unmatched.length === 0
                ? "Every sale is linked to a set."
                : "These count as sales, but their cost and stock are unknown. Type the set number, or several for a bundle."}
            </p>
            {c.unmatched.length > 0 && (
              <ul className="mt-3 max-h-[32rem] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
                {c.unmatched.map((o) => (
                  <li key={o.objectNumber} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0 flex-1 basis-64">
                      <span className="block">{o.title}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {eur.format(o.bid)}
                        {o.sets.length ? ` · ${o.sets.join(", ")} is not in the inventory` : " · no set number in the title"}
                      </span>
                    </span>
                    <CatawikiSetForm objectNumber={o.objectNumber} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={card}>
            <h2 className="text-base font-semibold">Uploads</h2>
            <ul className={`mt-2 space-y-1 ${muted}`}>
              {imports.map((i) => (
                <li key={i.id}>
                  {time.format(i.createdAt)} · {i.actorName} · {i.objects} objects · {(i.changes as { newSales?: number }).newSales ?? 0} new sales
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
