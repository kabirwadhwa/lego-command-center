import Link from "next/link";
import prisma from "@/lib/prisma";
import StockPaused from "@/components/StockPaused";
import { checkRole } from "@/lib/auth";
import { UserRole, MarketplaceType } from "@prisma/client";
import { shopifyEnvConfigured } from "@/services/marketplace/factory";
import type { ShopifySyncSummary } from "@/services/marketplace/shopifyStoreSync";
import ShopifyStoreClient, { StoreRow } from "@/components/ShopifyStoreClient";
import { formatDate } from "@/lib/dates";

export const dynamic = "force-dynamic";

export default async function ShopifyStorePage() {
  await checkRole([UserRole.ADMIN, UserRole.FAMILY_SELLER]);

  const configured = shopifyEnvConfigured();
  const domain = process.env.SHOPIFY_STORE_DOMAIN || process.env.SHOPIFY_SHOP_DOMAIN || process.env.SHOPIFY_STORE_URL || null;

  const [state, variants, recentSales, salesAgg] = await Promise.all([
    prisma.integrationSync.findUnique({ where: { id: "shopify" } }),
    prisma.shopifyStoreVariant.findMany({ orderBy: [{ status: "asc" }, { productTitle: "asc" }] }),
    prisma.sale.findMany({
      where: { marketplaceId: MarketplaceType.SHOPIFY, duplicateOf: null, NOT: { externalOrderId: { startsWith: "SHEET:" } } },
      orderBy: { saleDate: "desc" },
      take: 8,
      select: { id: true, saleDate: true, grossRevenue: true, status: true, notes: true },
    }),
    prisma.sale.aggregate({
      where: { marketplaceId: MarketplaceType.SHOPIFY, duplicateOf: null, NOT: { externalOrderId: { startsWith: "SHEET:" } }, status: "COMPLETED" },
      _count: true,
      _sum: { grossRevenue: true },
    }),
  ]);

  // Our side: company stock per variant + cached BrickEconomy value per set.
  const variantIds = [...new Set(variants.map((v) => v.productVariantId).filter((x): x is string => !!x))];
  const setNumbers = [...new Set(variants.map((v) => v.setNumber).filter((x): x is string => !!x))];
  const [balances, ourVariants, catalog] = await Promise.all([
    prisma.inventoryBalance.groupBy({
      by: ["productVariantId"],
      where: { productVariantId: { in: variantIds }, inventoryAccount: { type: "COMPANY" } },
      _sum: { quantity: true },
    }),
    prisma.productVariant.findMany({ where: { id: { in: variantIds } }, select: { id: true, sku: true } }),
    prisma.catalogCache.findMany({ where: { key: { in: setNumbers } }, select: { key: true, payload: true } }),
  ]);
  const stockBy = new Map(balances.map((b) => [b.productVariantId, b._sum.quantity ?? 0]));
  const skuBy = new Map(ourVariants.map((v) => [v.id, v.sku]));
  const valueBy = new Map(
    catalog.map((c) => [c.key, (c.payload as { currentValueNew?: number | null } | null)?.currentValueNew ?? null])
  );

  const rows: StoreRow[] = variants.map((v) => ({
    id: v.id,
    title: v.variantTitle ? `${v.productTitle} — ${v.variantTitle}` : v.productTitle,
    sku: v.sku,
    setNumber: v.setNumber,
    imageUrl: v.imageUrl,
    storeUrl: v.storeUrl,
    status: v.status,
    price: Number(v.price),
    compareAtPrice: v.compareAtPrice === null ? null : Number(v.compareAtPrice),
    shopifyQty: v.quantity,
    matchedSku: v.productVariantId ? skuBy.get(v.productVariantId) ?? null : null,
    ourStock: v.productVariantId ? stockBy.get(v.productVariantId) ?? 0 : null,
    marketValue: v.setNumber ? valueBy.get(v.setNumber) ?? null : null,
  }));

  let summary: ShopifySyncSummary | null = null;
  try {
    summary = state?.lastSummaryJson ? JSON.parse(state.lastSummaryJson) : null;
  } catch {
    summary = null;
  }

  const fmt = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(n);

  return (
    <main className="flex-1 overflow-y-auto bg-slate-950 p-8 text-white">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            <Link href="/marketplaces" className="hover:text-slate-300">Marketplaces</Link> / Shopify
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">Shopify store</h1>
          <p className="mt-1 text-xs text-slate-400">
            Live from {domain ?? "the store"}: prices, stock and orders. Nothing is written to Shopify. When stock changes on Shopify,
            our stock changes with it, until the Google Sheet has a newer number for that set.
          </p>
        </div>
      </div>

      <StockPaused />

      {!configured ? (
        <div className="max-w-2xl rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-200">
          <p className="font-semibold">Shopify is not connected yet.</p>
          <p className="mt-2 text-amber-100/80">
            In Railway → Variables add <code>SHOPIFY_STORE_DOMAIN</code> (e.g. yourstore.myshopify.com) and either{" "}
            <code>SHOPIFY_CLIENT_ID</code> + <code>SHOPIFY_CLIENT_SECRET</code> (Dev Dashboard app) or{" "}
            <code>SHOPIFY_ADMIN_ACCESS_TOKEN</code> (older custom app). Scopes: read_products, read_inventory, read_orders
            (and read_all_orders for history older than 60 days).
          </p>
        </div>
      ) : (
        <ShopifyStoreClient
          rows={rows}
          lastSyncAt={state?.lastSyncAt?.toISOString() ?? null}
          lastStatus={state?.lastStatus ?? null}
          summary={summary}
          webhookStatus={state?.webhookStatus ?? null}
        />
      )}

      {configured && (
        <section className="mt-8 rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Shopify orders in Sales</h2>
            <Link href="/sales" className="text-xs text-sky-400 hover:underline">
              Open Sales →
            </Link>
          </div>
          <p className="mb-3 text-xs text-slate-400">
            {salesAgg._count} completed orders · {fmt(Number(salesAgg._sum.grossRevenue ?? 0))} gross
          </p>
          <ul className="divide-y divide-slate-800 text-xs">
            {recentSales.map((s) => (
              <li key={s.id} className="flex justify-between gap-4 py-2">
                <span className="text-slate-300">{s.notes}</span>
                <span className="whitespace-nowrap text-slate-400">
                  {formatDate(s.saleDate)} · {fmt(Number(s.grossRevenue))}
                  {s.status === "CANCELLED" ? " · cancelled" : ""}
                </span>
              </li>
            ))}
            {recentSales.length === 0 && <li className="py-2 text-slate-500">No Shopify orders imported yet.</li>}
          </ul>
        </section>
      )}
    </main>
  );
}
