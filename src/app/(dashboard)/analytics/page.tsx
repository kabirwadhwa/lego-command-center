import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import SalesByMonthChart, { ChartSeries } from "@/components/SalesByMonthChart";
import { DAY, loadCatawikiChecks, loadSales, loadStock, summarise } from "@/services/performance/salesPerformance";

export const dynamic = "force-dynamic";

const PERIODS = [
  { key: "30", label: "30 days" },
  { key: "90", label: "90 days" },
  { key: "year", label: "This year" },
  { key: "all", label: "All" },
];
// Fixed order and colour per channel, so a filter never repaints them.
const CHANNELS: ChartSeries[] = [
  { key: "CATAWIKI", label: "Catawiki", color: "bg-[#257de0] dark:bg-[#338ced]" },
  { key: "SHOPIFY", label: "Shopify", color: "bg-[#f47230] dark:bg-[#e76624]" },
  { key: "OFFLINE", label: "Direct sales", color: "bg-[#00b894] dark:bg-[#00a888]" },
  { key: "BOL", label: "bol", color: "bg-[#f2a600] dark:bg-[#d28e05]" },
  { key: "BRICKLINK", label: "BrickLink", color: "bg-[#ee7fac] dark:bg-[#e24d8b]" },
  { key: "EBAY", label: "eBay", color: "bg-[#008a17] dark:bg-[#0aac23]" },
];
const channelName = (key: string) => CHANNELS.find((c) => c.key === key)?.label ?? key;

const euro = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;

function periodStart(period: string, now: Date): Date | null {
  if (period === "all") return null;
  if (period === "year") return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  return new Date(now.getTime() - Number(period) * DAY);
}

export default async function SalesPerformancePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const query = await searchParams;
  const period = PERIODS.some((p) => p.key === query.period) ? String(query.period) : "year";
  const channel = CHANNELS.some((c) => c.key === query.channel) ? String(query.channel) : null;
  const now = new Date();
  const from = periodStart(period, now);
  const rolling = period === "30" || period === "90";

  const [allSales, previousSales, stock] = await Promise.all([
    loadSales({ from }),
    rolling ? loadSales({ from: new Date(from!.getTime() - Number(period) * DAY), to: from!, channel }) : Promise.resolve([]),
    loadStock(),
  ]);
  const checks = await loadCatawikiChecks(stock);
  const used = CHANNELS.filter((c) => allSales.some((s) => s.channel === c.key) || c.key === channel);
  const sales = channel ? allSales.filter((s) => s.channel === channel) : allSales;
  const { total, channels, months, products } = summarise(sales);
  const previous = summarise(previousSales).total;
  const recent = new Set((await loadSales({ from: new Date(now.getTime() - 180 * DAY) })).flatMap((s) => s.items.map((i) => i.productId)));

  const soldOut = products.filter((p) => p.units >= 2 && !stock.has(p.productId)).slice(0, 8);
  const slow = [...stock].filter(([id, s]) => !recent.has(id) && s.value > 0).sort((a, b) => b[1].value - a[1].value);
  const slowValue = slow.reduce((a, [, s]) => a + s.value, 0);
  const costCoverage = total.value > 0 ? total.valueWithCost / total.value : 0;
  const showCatawiki = checks.objects > 0 && (!channel || channel === "CATAWIKI");

  const href = (change: { period?: string; channel?: string | null }) => {
    const c = change.channel === undefined ? channel : change.channel;
    return `/analytics?period=${change.period ?? period}${c ? `&channel=${c}` : ""}`;
  };
  const card = "rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900";
  const muted = "text-sm text-slate-600 dark:text-slate-400";
  const pill = (on: boolean) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium ${on ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900" : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"}`;
  const th = "py-2 pl-4 text-right font-medium first:pl-0 first:text-left";
  const td = "py-2 pl-4 text-right tabular-nums first:pl-0 first:text-left";
  const change = (current: number, before: number) =>
    rolling && before > 0 ? `${current >= before ? "+" : ""}${Math.round((current / before - 1) * 100)}% on the ${period} days before` : null;

  const tiles = [
    { label: "Sales", value: euro.format(total.value), note: change(total.value, previous.value) ?? "Without shipping" },
    {
      label: "Items sold",
      value: total.units.toLocaleString("en-IE"),
      note: change(total.units, previous.units) ?? (total.units ? `${euro.format(total.value / total.units)} on average` : ""),
    },
    {
      label: "Channel fees",
      value: euro.format(total.fees),
      note: total.feesUnknown ? `Not known for ${total.feesUnknown} of ${total.sales} sales` : total.value ? `${pct(total.fees / total.value)} of sales` : "",
    },
    {
      label: "Profit before VAT",
      value: total.valueWithCost > 0 ? euro.format(total.profit) : "Not known",
      note:
        total.valueWithCost > 0
          ? `${pct(total.profit / total.valueWithCost)} margin, on the ${pct(costCoverage)} of sales with a known cost`
          : "No purchase cost for these sales",
    },
  ];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Sales performance</h1>
        <p className={`mt-1 ${muted}`}>All channels together, matched to your stock and what you paid for it.</p>
      </header>

      <nav aria-label="Filters" className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex flex-wrap gap-1">
          {PERIODS.map((p) => (
            <Link key={p.key} href={href({ period: p.key })} aria-current={p.key === period ? "true" : undefined} className={pill(p.key === period)}>
              {p.label}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          <Link href={href({ channel: null })} aria-current={!channel ? "true" : undefined} className={pill(!channel)}>
            All channels
          </Link>
          {used.map((c) => (
            <Link key={c.key} href={href({ channel: c.key })} aria-current={c.key === channel ? "true" : undefined} className={pill(c.key === channel)}>
              {c.label}
            </Link>
          ))}
        </div>
      </nav>

      <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className={card}>
            <dt className={muted}>{t.label}</dt>
            <dd className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{t.value}</dd>
            <dd className={`mt-1 ${muted}`}>{t.note}</dd>
          </div>
        ))}
      </dl>

      {sales.length === 0 ? (
        <p className={`${card} ${muted}`}>No sales in this period.</p>
      ) : (
        <>
          <section className={card}>
            <h2 className="mb-4 text-base font-semibold">Sales by month</h2>
            <SalesByMonthChart months={months} series={channel ? CHANNELS.filter((c) => c.key === channel) : used} />
          </section>

          {!channel && (
            <section className={`${card} overflow-x-auto`}>
              <h2 className="text-base font-semibold">Channels</h2>
              <table className="mt-2 w-full text-sm">
                <thead className="text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className={th}>Channel</th>
                    <th className={th}>Sales</th>
                    <th className={th}>Items</th>
                    <th className={th}>Average</th>
                    <th className={th}>Fees</th>
                    <th className={th}>Profit before VAT</th>
                    <th className={th}>Margin</th>
                    <th className={th}>Cost known</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {channels.map((c) => (
                    <tr key={c.channel}>
                      <td className={`${td} font-medium`}>{channelName(c.channel)}</td>
                      <td className={td}>{euro.format(c.value)}</td>
                      <td className={td}>{c.units}</td>
                      <td className={td}>{euro.format(c.value / c.units)}</td>
                      <td className={td}>{c.feesUnknown === c.sales ? "Not known" : euro.format(c.fees)}</td>
                      <td className={td}>{c.valueWithCost ? euro.format(c.profit) : "Not known"}</td>
                      <td className={td}>{c.valueWithCost ? pct(c.profit / c.valueWithCost) : ""}</td>
                      <td className={td}>{c.value ? pct(c.valueWithCost / c.value) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className={`${card} overflow-x-auto`}>
            <h2 className="text-base font-semibold">Best selling sets</h2>
            {products.length === 0 ? (
              <p className={`mt-2 ${muted}`}>None of these sales are linked to a set yet.</p>
            ) : (
              <table className="mt-2 w-full text-sm">
                <thead className="text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className={th}>Set</th>
                    <th className={th}>Sold</th>
                    <th className={th}>Sales</th>
                    <th className={th}>Average</th>
                    <th className={th}>Profit before VAT</th>
                    <th className={th}>In stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {products.slice(0, 15).map((p) => (
                    <tr key={p.productId}>
                      <td className={td}>
                        <span className="font-medium">{p.setNumber}</span> {p.name}
                      </td>
                      <td className={td}>{p.units}</td>
                      <td className={td}>{euro.format(p.value)}</td>
                      <td className={td}>{euro.format(p.value / p.units)}</td>
                      <td className={`${td} ${p.profit !== null && p.profit < 0 ? "text-red-700 dark:text-red-400" : ""}`}>
                        {p.profit === null ? "Not known" : euro.format(p.profit)}
                      </td>
                      <td className={td}>{stock.get(p.productId)?.quantity ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {showCatawiki && (
        <section className={card}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Catawiki now</h2>
            <Link href="/marketplaces/catawiki" className="text-sm font-semibold text-blue-600 dark:text-blue-400">
              Upload and details
            </Link>
          </div>
          <dl className="mt-3 grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
            {[
              ["To ship", String(checks.toShip.length)],
              ["Waiting for payment", `${checks.waiting.length} (${euro.format(checks.waitingValue)})`],
              ["Still to be paid out", `${euro.format(checks.payoutDue)} for ${checks.payoutDueCount} sales`],
              ["Buyers who never paid", `${checks.unpaid} (${pct(checks.unpaidRate)} of finished auctions)`],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-slate-600 dark:text-slate-400">{k}</dt>
                <dd className="mt-0.5 font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {showCatawiki && (
        <section className={card}>
          <h2 className="text-base font-semibold">Catawiki sales against your inventory</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            <li>
              {checks.notInSheet} of {checks.sold} Catawiki sales are not in the Google Sheet, so the stock count may still include them.
            </li>
            <li>
              {checks.unmatched.length} sales could not be linked to a set in the inventory.{" "}
              {checks.unmatched.length > 0 && (
                <Link href="/marketplaces/catawiki" className="font-semibold text-blue-600 dark:text-blue-400">
                  Link them
                </Link>
              )}
            </li>
            <li>{checks.noCost} linked sales have no purchase cost. For a used set, the cost is only known if the sheet names its lot.</li>
            {checks.sheetNotFound > 0 && (
              <li>
                {checks.sheetNotFound} Catawiki sales in the Google Sheet are not in the Catawiki file for the same dates. They are left out of the totals.
              </li>
            )}
          </ul>
          {checks.costToCheck.length > 0 && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer font-semibold">
                Costs to check: {checks.costToCheck.length} sales with a cost of more than twice the price
              </summary>
              <p className={`mt-1 ${muted}`}>Often the lot has the price of a whole box as the price of one set.</p>
              <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                {checks.costToCheck.map((o) => (
                  <li key={o.objectNumber} className="flex justify-between gap-4 py-2">
                    <span className="min-w-0 truncate">{o.title}</span>
                    <span className="shrink-0 tabular-nums">
                      sold {euro.format(o.bid)}, cost {euro.format(o.cost)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {checks.stockToCheck.length > 0 && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer font-semibold">
                Stock to count: {checks.stockToCheck.length} sets sold on Catawiki, not in the sheet, and still shown in stock
              </summary>
              <table className="mt-2 w-full">
                <thead className="text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className={th}>Set</th>
                    <th className={th}>Sold, not in the sheet</th>
                    <th className={th}>Stock shown</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {checks.stockToCheck.slice(0, 100).map((s) => (
                    <tr key={s.setNumber}>
                      <td className={td}>
                        <span className="font-medium">{s.setNumber}</span> {s.name}
                      </td>
                      <td className={td}>{s.sold}</td>
                      <td className={td}>{s.stock}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className={card}>
          <h2 className="text-base font-semibold">Sold out, but selling</h2>
          <p className={`mt-1 ${muted}`}>Sold at least twice in this period, none left in stock.</p>
          <ul className="mt-2 divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {soldOut.map((p) => (
              <li key={p.productId} className="flex justify-between gap-4 py-2">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{p.setNumber}</span> {p.name}
                </span>
                <span className="shrink-0 tabular-nums">
                  {p.units} sold, {euro.format(p.value / p.units)} each
                </span>
              </li>
            ))}
            {soldOut.length === 0 && <li className={`py-2 ${muted}`}>None.</li>}
          </ul>
        </section>
        <section className={card}>
          <h2 className="text-base font-semibold">Not selling</h2>
          <p className={`mt-1 ${muted}`}>
            {slow.length} sets in stock without a sale in 180 days, {euro.format(slowValue)} at purchase cost. The largest:
          </p>
          <ul className="mt-2 divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {slow.slice(0, 8).map(([id, s]) => (
              <li key={id} className="flex justify-between gap-4 py-2">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{s.setNumber}</span> {s.name}
                </span>
                <span className="shrink-0 tabular-nums">
                  {s.quantity} in stock, {euro.format(s.value)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <p className={muted}>
        Sales leave out shipping charged to buyers, which is assumed to pay for the shipping. Cost comes from the lot in the Google Sheet, or else from the
        average price of the lots bought before the sale.
      </p>
    </div>
  );
}
