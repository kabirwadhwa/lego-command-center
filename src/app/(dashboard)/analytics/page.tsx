import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import SalesByMonthChart, { ChartSeries } from "@/components/SalesByMonthChart";
import { DAY, costKnown, loadCatawikiChecks, loadSales, loadStock, moneyByMonth, roi, summarise } from "@/services/performance/salesPerformance";
import { loadPurchases, summariseCapital } from "@/services/performance/lotCosts";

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
const MONEY: ChartSeries[] = [
  { key: "IN", label: "Revenue in", color: "bg-[#008a17] dark:bg-[#0aac23]" },
  { key: "OUT", label: "Paid for sets", color: "bg-[#6a4ce2] dark:bg-[#9887ef]" },
];
const channelName = (key: string) => CHANNELS.find((c) => c.key === key)?.label ?? key;

const cents = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
const euro = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const pct = (v: number) => `${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%`;
const roiText = (t: { profit: number; cost: number }) => {
  const r = roi(t);
  return r === null ? "Not known" : pct(r);
};
const monthYear = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "Europe/Brussels" });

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

  const [everySale, stock, purchases, checks] = await Promise.all([loadSales(), loadStock(), loadPurchases(), loadCatawikiChecks()]);
  const allSales = from ? everySale.filter((s) => s.date >= from) : everySale;
  const used = CHANNELS.filter((c) => allSales.some((s) => s.channel === c.key) || c.key === channel);
  const mine = (s: { channel: string }) => !channel || s.channel === channel;
  const sales = allSales.filter(mine);
  const { total, channels, months, products } = summarise(sales);
  const withCost = summarise(sales.filter(costKnown)).total;
  const withoutCost = summarise(sales.filter((s) => !costKnown(s))).total;
  const before = rolling ? new Date(from!.getTime() - Number(period) * DAY) : null;
  const previous = summarise(before ? everySale.filter((s) => mine(s) && s.date >= before && s.date < from!) : []).total;
  const halfYear = new Date(now.getTime() - 180 * DAY);
  const recent = new Set(everySale.filter((s) => s.date >= halfYear).flatMap((s) => s.items.map((i) => i.productId)));

  const capital = summariseCapital(purchases, from);
  const everything = summarise(everySale).total;
  const inStock = [...stock.values()].reduce((a, s) => a + s.value, 0) - capital.boxPriceStock;
  const firstSale = everySale.length ? new Date(Math.min(...everySale.map((s) => s.date.getTime()))) : null;
  const bought = capital.dated.filter((l) => !from || l.date >= from);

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

  const coverage = `on the ${pct(costCoverage)} of revenue with a known cost`;
  const result = total.valueWithCost > 0;
  const tiles = [
    { label: "Revenue in", value: euro.format(total.value), note: change(total.value, previous.value) ?? `${total.sales} sales, VAT included, shipping left out` },
    {
      label: "Paid for the sets sold",
      value: result ? euro.format(total.cost) : "Not known",
      note: result ? `They brought in ${euro.format(total.valueWithCost)}` : "No purchase cost for these sales",
    },
    {
      label: "Profit",
      value: result ? euro.format(total.profit) : "Not known",
      note: result ? `After fees and VAT, ${coverage}` : "No purchase cost for these sales",
      loss: result && total.profit < 0,
    },
    {
      label: "ROI",
      value: roiText(total),
      note: result ? `${cents.format(Math.abs(total.profit / total.cost))} ${total.profit < 0 ? "lost" : "earned"} for every €1 paid` : "No purchase cost for these sales",
      loss: result && total.profit < 0,
    },
    {
      label: "Items sold",
      value: total.units.toLocaleString("en-IE"),
      note: change(total.units, previous.units) ?? (total.units ? `${euro.format(total.value / total.units)} on average` : ""),
    },
    {
      label: "Channel fees",
      value: total.feesUnknown === total.sales && total.sales > 0 ? "Not known" : euro.format(total.fees),
      note: total.feesUnknown ? `Not known for ${total.feesUnknown} of ${total.sales} sales` : total.value ? `${pct(total.fees / total.value)} of revenue` : "",
    },
    { label: "VAT on these sales", value: euro.format(total.vat), note: "Estimate at 21%" },
    { label: "Bought in this period", value: euro.format(capital.paidInPeriod), note: "All sets, for every channel" },
  ];
  const capitalTiles = [
    {
      label: "Paid for all sets",
      value: euro.format(capital.paid),
      note: capital.withoutCost ? `${capital.withoutCost} lines in the sheet have no cost` : "Every purchase in the sheet",
    },
    { label: "Still in stock", value: euro.format(inStock), note: "At what was paid for it" },
    { label: "On the way", value: euro.format(capital.onTheWay), note: "Bought, not delivered yet" },
    {
      label: "Earned back so far",
      value: capital.paid > 0 ? pct(everything.kept / capital.paid) : "Not known",
      note: `${euro.format(everything.kept)} after fees and VAT${firstSale ? `, sales since ${monthYear.format(firstSale)}` : ""}`,
    },
  ];
  // Revenue down to profit. Sales without a known cost stay apart, so they can't make the profit look better.
  const charges = (t: typeof total) => t.value - t.kept - t.vat;
  const minus = (v: number) => (Math.round(v) === 0 ? euro.format(0) : euro.format(-v));
  const steps: { label: string; cell: (t: typeof total) => string; strong?: boolean; noCost?: string }[] = [
    { label: "Revenue in", cell: (t) => euro.format(t.value), strong: true },
    { label: "Channel fees and shipping", cell: (t) => minus(charges(t)) },
    { label: "VAT (estimate)", cell: (t) => minus(t.vat) },
    { label: "Left after fees and VAT", cell: (t) => euro.format(t.kept), strong: true },
    { label: "Paid for the sets", cell: (t) => minus(t.cost), noCost: "Not known" },
    { label: "Profit", cell: (t) => euro.format(t.profit), strong: true, noCost: "Not known" },
    { label: "ROI", cell: roiText, strong: true, noCost: "Not known" },
  ];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Sales performance</h1>
        <p className={`mt-1 ${muted}`}>What came in, what the sets cost, and what is left.</p>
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

      <Tiles tiles={tiles} card={card} muted={muted} />

      <section>
        <h2 className="text-base font-semibold">All the money put into sets</h2>
        <p className={`mb-3 mt-1 ${muted}`}>Every purchase so far, whatever period or channel is chosen above.</p>
        <Tiles tiles={capitalTiles} card={card} muted={muted} />
        {capital.boxPrices.length > 0 && (
          <div role="note" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
            <p className="font-semibold">Left out of these numbers: the price of a box typed as the price of one piece</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {capital.boxPrices.map((l, i) => (
                <li key={i}>
                  {l.ref ?? "Purchase"}, {l.setNumber} {l.name}: {l.quantity.toLocaleString("en-IE")} pieces at {cents.format(l.unitCost)} each would be{" "}
                  {euro.format(l.quantity * l.unitCost)}.
                </li>
              ))}
            </ul>
            <p className="mt-1">Correct the unit cost in the Google Sheet and it counts again.</p>
          </div>
        )}
      </section>

      {sales.length === 0 ? (
        <p className={`${card} ${muted}`}>No sales in this period.</p>
      ) : (
        <>
          <section className={`${card} overflow-x-auto`}>
            <h2 className="text-base font-semibold">From revenue to profit</h2>
            <table className="mt-2 w-full text-sm">
              <thead className="text-slate-600 dark:text-slate-400">
                <tr>
                  <th className={th}>
                    <span className="sr-only">Step</span>
                  </th>
                  <th className={th}>Cost known</th>
                  <th className={th}>Cost not known</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {steps.map((s) => (
                  <tr key={s.label} className={s.strong ? "font-semibold" : ""}>
                    <td className={td}>{s.label}</td>
                    <td className={td}>{withCost.sales === 0 && s.noCost ? s.noCost : s.cell(withCost)}</td>
                    <td className={td}>{s.noCost && withoutCost.sales > 0 ? s.noCost : s.noCost ? "" : s.cell(withoutCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {!channel && (
            <section className={card}>
              <h2 className="text-base font-semibold">Money in and money out</h2>
              <p className={`mb-4 mt-1 ${muted}`}>
                Revenue and purchases by month.
                {capital.undated > 0 && ` ${euro.format(capital.undated)} of purchases have no date in the sheet and are not in this chart.`}
              </p>
              <SalesByMonthChart months={moneyByMonth(sales, bought)} series={MONEY} sideBySide />
            </section>
          )}

          <section className={card}>
            <h2 className="mb-4 text-base font-semibold">{channel ? "Revenue by month" : "Revenue by channel"}</h2>
            <SalesByMonthChart months={months} series={channel ? CHANNELS.filter((c) => c.key === channel) : used} />
          </section>

          {!channel && (
            <section className={`${card} overflow-x-auto`}>
              <h2 className="text-base font-semibold">Channels</h2>
              <table className="mt-2 w-full text-sm">
                <thead className="text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className={th}>Channel</th>
                    <th className={th}>Revenue</th>
                    <th className={th}>Items</th>
                    <th className={th}>Average</th>
                    <th className={th}>Fees</th>
                    <th className={th}>Paid for the sets</th>
                    <th className={th}>Profit</th>
                    <th className={th}>ROI</th>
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
                      <td className={td}>{c.valueWithCost ? euro.format(c.cost) : "Not known"}</td>
                      <td className={`${td} ${c.profit < 0 ? "text-red-700 dark:text-red-400" : ""}`}>{c.valueWithCost ? euro.format(c.profit) : "Not known"}</td>
                      <td className={td}>{roiText(c)}</td>
                      <td className={td}>{c.value ? pct(c.valueWithCost / c.value) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className={`${card} overflow-x-auto`}>
            <h2 className="text-base font-semibold">Sets with the most revenue</h2>
            <p className={`mt-1 ${muted}`}>Where the cost is only known for some of the sold units, profit and ROI are about those.</p>
            {products.length === 0 ? (
              <p className={`mt-2 ${muted}`}>None of these sales are linked to a set yet.</p>
            ) : (
              <table className="mt-2 w-full text-sm">
                <thead className="text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className={th}>Set</th>
                    <th className={th}>Sold</th>
                    <th className={th}>Revenue</th>
                    <th className={th}>Paid</th>
                    <th className={th}>Profit</th>
                    <th className={th}>ROI</th>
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
                      <td className={td}>
                        {p.cost === null ? "Not known" : euro.format(p.cost)}
                        {p.cost !== null && p.unitsWithCost < p.units && <span className="text-slate-600 dark:text-slate-400"> for {p.unitsWithCost}</span>}
                      </td>
                      <td className={`${td} ${p.profit !== null && p.profit < 0 ? "text-red-700 dark:text-red-400" : ""}`}>
                        {p.profit === null ? "Not known" : euro.format(p.profit)}
                      </td>
                      <td className={td}>{p.profit === null || p.cost === null ? "Not known" : roiText({ profit: p.profit, cost: p.cost })}</td>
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
              {checks.notInSheet} of {checks.sold} Catawiki sales are not in the Google Sheet. The tool takes them off stock itself, on the Catawiki page.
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

      <section className={muted}>
        <h2 className="font-semibold">How this is counted</h2>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>Revenue is what buyers paid for the sets, with refunds taken off. Shipping charged to buyers is assumed to pay for the shipping.</li>
          <li>What was paid comes from the lot in the Google Sheet, or else from the average price of the lots bought before the sale.</li>
          <li>ROI is the profit divided by what the sold sets cost. Sets still in stock are not in it.</li>
          <li>
            VAT is an estimate at 21%. For sets bought second hand (MARGIN in the sheet) it is only on the difference between the sale and the purchase. Buyers in
            other countries can have another rate.
          </li>
          {total.feesUnknown > 0 && <li>Shopify does not report its payment fees to the tool, so they are not taken off the profit yet.</li>}
        </ul>
      </section>
    </div>
  );
}

function Tiles({ tiles, card, muted }: { tiles: { label: string; value: string; note: string; loss?: boolean }[]; card: string; muted: string }) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className={card}>
          <dt className={muted}>{t.label}</dt>
          <dd className={`mt-1 text-2xl font-bold ${t.loss ? "text-red-700 dark:text-red-400" : "text-slate-900 dark:text-white"}`}>{t.value}</dd>
          <dd className={`mt-1 ${muted}`}>{t.note}</dd>
        </div>
      ))}
    </dl>
  );
}
