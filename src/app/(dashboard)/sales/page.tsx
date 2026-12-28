import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { Calendar } from "lucide-react";
import Link from "next/link";
import { SALE_WITH_ITEMS, costKnown, saleFigures, toPerfSale } from "@/services/performance/salesPerformance";
import { loadCostLots } from "@/services/performance/lotCosts";
import { formatDate } from "@/lib/dates";

const PER_PAGE = 50;

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  // 1. Fetch sales logs sorted by date desc
  const count = await prisma.sale.count({ where: { duplicateOf: null } });
  const pages = Math.max(1, Math.ceil(count / PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number((await searchParams).page)) || 1));
  const sales = await prisma.sale.findMany({
    where: { duplicateOf: null },
    orderBy: [{ saleDate: "desc" }, { id: "asc" }],
    skip: (page - 1) * PER_PAGE,
    take: PER_PAGE,
    include: SALE_WITH_ITEMS,
  });
  const lots = await loadCostLots({ productVariantId: { in: sales.flatMap((s) => s.items.map((i) => i.productVariantId)) } });

  const fmt = (val: string | number | object | unknown) => {
    return new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(Number(val));
  };

  return (
    <div className="space-y-6 font-sans transition-colors duration-200">
      {/* Header */}
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Commercial Orders & Sales
          </h1>
          <p className="text-slate-500 text-xs mt-1.5 font-medium">
            Monitor offline sales transactions and synchronized external marketplace orders.
          </p>
        </div>
        {user.role !== "VIEWER" && (
          <Link
            href="/sales?action=sell"
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-lg shadow-sm transition-colors"
          >
            <span>Record Offline Sale</span>
          </Link>
        )}
      </div>

      {/* Sales Logs Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-sm font-bold text-slate-950 dark:text-white tracking-tight">
            Order Settlement History
          </h2>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {sales.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-400 font-semibold select-none">
              No sales transactions recorded yet.
            </div>
          ) : (
            sales.map((sale) => {
              // Same figures as Sales performance.
              const perf = toPerfSale(sale, lots);
              const figures = saleFigures(perf);
              const hasUnknownCost = !costKnown(perf);
              const cogs = figures.cost;
              const gross = Number(sale.grossRevenue);
              const fees = perf.fees;
              const shippingCost = perf.shippingCost;
              const netRevenueVal = perf.net;
              const profit = figures.profit;
              const roi = profit === null || !cogs ? null : (profit / cogs) * 100;

              return (
                <div key={sale.id} className="p-6 space-y-4">
                  <div className="flex justify-between items-start text-xs font-semibold">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 dark:text-white text-sm">
                          Order Reference: {sale.externalOrderId || `LGO-SL-${sale.id.substring(0, 8).toUpperCase()}`}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide select-none ${
                          sale.marketplaceId
                            ? "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                            : "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-900/40"
                        }`}>
                          {sale.marketplaceId || "OFFLINE SALE"}
                        </span>
                      </div>
                      <div className="flex items-center gap-4 text-[10px] text-slate-400 uppercase tracking-wide">
                        <span className="flex items-center gap-1 font-semibold">
                          <Calendar className="w-3.5 h-3.5" />
                          {formatDate(sale.saleDate)}
                        </span>
                        <span>• Status: {sale.status}</span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="font-extrabold text-slate-950 dark:text-white text-sm block">
                        Gross: {fmt(gross)}
                      </span>
                      <span className="text-[10px] text-slate-500 font-semibold mt-1 block">
                        Net Settlement: {netRevenueVal === null ? "Unknown" : fmt(netRevenueVal)}
                      </span>
                    </div>
                  </div>

                  {/* Items List */}
                  <div className="bg-slate-50 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-850 rounded-lg p-4 text-[11px] font-semibold text-slate-600 dark:text-slate-400 space-y-3">
                    {sale.items.map((item, n) => (
                      <div key={item.id} className="flex justify-between items-center">
                        <div className="min-w-0 pr-4">
                          <span className="text-slate-850 dark:text-slate-200 font-bold block truncate">
                            {item.productVariant.product.setNumber} - {item.productVariant.product.name} ({item.productVariant.condition.replace("_", " ")})
                          </span>
                          <span className="text-[9px] text-slate-400 font-medium block mt-0.5">
                            SKU: {item.productVariant.sku} • Cost Basis at Sale: {perf.items[n].unitCost ? fmt(perf.items[n].unitCost) : "Unknown"} • Account: {item.inventoryAccount.name}
                          </span>
                        </div>
                        <div className="text-right shrink-0 text-slate-900 dark:text-white font-bold">
                          {item.quantity} x {fmt(Number(item.unitSalePrice))}
                        </div>
                      </div>
                    ))}

                    {/* Financial Reconciliation Breakdown */}
                    <div className="border-t border-slate-200 dark:border-slate-800 pt-3 flex flex-wrap justify-between gap-4 text-[10px] text-slate-500 font-bold uppercase tracking-wide">
                      <div className="flex gap-4">
                        <span>COGS: <strong className="text-slate-700 dark:text-slate-300 font-bold normal-case">{cogs !== null ? fmt(cogs) : "Unknown"}</strong></span>
                        {fees === null ? (
                          <span>Fees: <strong className="text-amber-500 font-bold normal-case">Unknown</strong></span>
                        ) : fees > 0 ? (
                          <span>Fees: <strong className="text-slate-700 dark:text-slate-300 font-bold normal-case">{fmt(fees)}</strong></span>
                        ) : null}
                        <span>VAT (estimate): <strong className="text-slate-700 dark:text-slate-300 font-bold normal-case">{fmt(figures.vat)}</strong></span>
                        {shippingCost > 0 && <span>Shipping Cost: <strong className="text-slate-700 dark:text-slate-300 font-bold normal-case">{fmt(shippingCost)}</strong></span>}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-slate-400">Profit and ROI:</span>
                        {sale.status !== "COMPLETED" ? (
                          <span className="font-medium normal-case">Not counted</span>
                        ) : profit === null ? (
                          <span className="text-amber-500 font-medium normal-case">
                            {hasUnknownCost ? "Not known, purchase cost missing" : "Not known"}
                          </span>
                        ) : (
                          <span className={`font-black ${profit >= 0 ? "text-emerald-600" : "text-red-500"}`}>
                            {fmt(profit)} ({roi !== null ? roi.toFixed(1) : "0.0"}%)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {sale.notes && (
                    <p className="text-[10px] text-slate-400 font-medium italic">
                      &ldquo;{sale.notes}&rdquo;
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
        {pages > 1 && (
          <nav aria-label="Pages" className="flex items-center justify-between border-t border-slate-100 px-6 py-4 text-sm font-semibold dark:border-slate-800">
            {page > 1 ? <Link href={`/sales?page=${page - 1}`} className="text-blue-600 dark:text-blue-400">Newer</Link> : <span />}
            <span className="font-medium text-slate-600 dark:text-slate-400">Page {page} of {pages}, {count} sales</span>
            {page < pages ? <Link href={`/sales?page=${page + 1}`} className="text-blue-600 dark:text-blue-400">Older</Link> : <span />}
          </nav>
        )}
      </div>
    </div>
  );
}
