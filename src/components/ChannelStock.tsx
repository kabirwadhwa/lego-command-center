import { outgoingUnits, shortChannelSets, waitingChannelStock } from "@/services/marketplace/channelStock";
import StockPaused from "./StockPaused";
import StockApprovalButton from "./StockApprovalButton";

/** What Catawiki and bol sales still have to do to our stock, and the sets that need a count. */
export default async function ChannelStock() {
  const [waiting, short] = await Promise.all([waitingChannelStock(), shortChannelSets()]);
  const card = "rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900";
  const muted = "text-sm text-slate-600 dark:text-slate-400";
  return (
    <>
      <StockPaused />
      {waiting.length > 0 && (
        <section className={card}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <h2 className="text-base font-semibold">Sold on Catawiki or bol, still in your stock</h2>
              <p className={`mt-1 ${muted}`}>
                Nothing has changed yet. Used sets, and sales the Google Sheet already took off, are left out. When a sale falls through, the set comes back.
              </p>
            </div>
            <StockApprovalButton units={outgoingUnits(waiting)} />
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
          <p className={`mt-1 ${muted}`}>More of them were sold on Catawiki or bol than the tool had in stock, so a purchase is probably missing in the Google Sheet.</p>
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
    </>
  );
}
