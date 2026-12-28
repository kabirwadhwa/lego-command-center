/**
 * Shopify store sync — READ ONLY.
 *
 * Reads the store's products (price, compare-at price, stock, status) and its
 * orders into the tool. Nothing is written back to Shopify. A changed stock
 * number moves our stock (see shopifyStock.ts); orders themselves do not,
 * because Shopify already lowers its stock for every order.
 *
 * runShopifyStoreSync reads everything; shopifyLive.ts reads single products
 * and orders as they change, through the same functions.
 *
 * Products  -> ShopifyStoreVariant (every variant) + MarketplaceListing (matched ones)
 * Orders    -> Sale / SaleItem with marketplaceId SHOPIFY, idempotent per order
 */

import prisma from "@/lib/prisma";
import { MarketplaceType, Prisma, ListingStatus, SaleStatus } from "@prisma/client";
import { MarketplaceFactory } from "./factory";
import { ShopifyAdapter } from "./shopify";
import { withShopifyLock } from "./shopifyLock";
import {
  ShopifyStockChange,
  StockProblem,
  CATCH_UP_ID,
  applyShopifyStockChanges,
  catchUpShopifySales,
  checkStockDiscrepancies,
  lockStockSources,
  markLiveChange,
} from "./shopifyStock";
import { boxCode } from "@/services/barcodeService";
import { sendPush } from "@/services/notifications/pushService";

/* eslint-disable @typescript-eslint/no-explicit-any */

const SYNC_ID = "shopify";

export interface ShopifySyncSummary {
  startedAt: string;
  durationMs: number;
  variants: number;
  matched: number;
  unmatched: number;
  listingsUpserted: number;
  listingsRemoved: number;
  /** Sets whose stock in the tool moved. Missing in summaries from before December 2026. */
  stockMoved?: number;
  orders: number;
  salesCreated: number;
  salesUpdated: number;
  ordersAlreadyInSheet: number;
  linesUnmatched: number;
  oldestOrder: string | null;
  note: string | null;
}

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

/** First plausible LEGO set number in a SKU or title ("LEGO 10294 Titanic" -> "10294"). */
export function extractSetNumber(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    if (!t) continue;
    const re = /(?:^|[^\d])(\d{4,7})(?:-\d{1,2})?(?![\d])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) {
      const n = m[1];
      if (n.length === 4 && /^(19|20)\d\d$/.test(n)) continue; // a year, not a set
      return n;
    }
  }
  return null;
}

export interface Matcher {
  match(sku: string | null, barcode: string | null, title: string): { variantId: string | null; setNumber: string | null };
}

export async function buildMatcher(): Promise<Matcher> {
  const variants = await prisma.productVariant.findMany({
    select: { id: true, sku: true, product: { select: { setNumber: true, ean: true, barcodes: { select: { code: true } } } } },
  });
  const bySku = new Map<string, string>();
  const byEan = new Map<string, string>();
  const bySet = new Map<string, string>();
  for (const v of variants) {
    bySku.set(v.sku.toUpperCase(), v.id);
    for (const code of [v.product.ean, ...v.product.barcodes.map((b) => b.code)]) if (code) byEan.set(boxCode(code), v.id);
    const set = v.product.setNumber;
    const preferred = v.sku.toUpperCase() === `LGO-${set}-NEW_SEALED`.toUpperCase();
    if (!bySet.has(set) || preferred) bySet.set(set, v.id);
  }
  return {
    match(sku, barcode, title) {
      const setNumber = extractSetNumber(sku, title);
      const id =
        (sku && bySku.get(sku.trim().toUpperCase())) ||
        (barcode && byEan.get(boxCode(barcode))) ||
        (setNumber && bySet.get(setNumber)) ||
        null;
      return { variantId: id, setNumber };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

export const VARIANT_FIELDS = `
  id
  sku
  title
  barcode
  price
  compareAtPrice
  inventoryQuantity
  product {
    id
    title
    handle
    status
    onlineStoreUrl
    featuredMedia { preview { image { url } } }
  }`;

export const ORDER_FIELDS = `
  id
  name
  createdAt
  updatedAt
  cancelledAt
  displayFinancialStatus
  displayFulfillmentStatus
  currencyCode
  totalPriceSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } }
  totalDiscountsSet { shopMoney { amount } }
  totalRefundedSet { shopMoney { amount } }
  lineItems(first: 100) {
    nodes {
      sku
      name
      quantity
      variant { id barcode }
      discountedUnitPriceSet { shopMoney { amount } }
    }
  }`;

const VARIANTS_QUERY = `
  query StoreVariants($cursor: String) {
    productVariants(first: 200, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ${VARIANT_FIELDS} }
    }
  }`;

export const ORDERS_QUERY = `
  query StoreOrders($cursor: String, $q: String) {
    orders(first: 100, after: $cursor, query: $q, sortKey: CREATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { ${ORDER_FIELDS} }
    }
  }`;

export async function getShopifyAdapter(): Promise<ShopifyAdapter> {
  return (await MarketplaceFactory.getAdapter(MarketplaceType.SHOPIFY)) as ShopifyAdapter;
}

export async function paginate<T>(
  adapter: ShopifyAdapter,
  query: string,
  root: string,
  vars: Record<string, unknown>,
  maxPages: number
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const data = await adapter.graphql(query, { ...vars, cursor });
    const conn = data?.[root];
    if (!conn) break;
    out.push(...(conn.nodes as T[]));
    if (!conn.pageInfo?.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  return out;
}

const money = (o: any): number => {
  const n = parseFloat(o?.shopMoney?.amount ?? "0");
  return Number.isFinite(n) ? n : 0;
};
const dec = (n: number) => new Prisma.Decimal(n.toFixed(2));

/* ------------------------------------------------------------------ */
/* Sync                                                                */
/* ------------------------------------------------------------------ */

/** True when every value of `next` is already in `row`. */
function sameValues(row: Record<string, unknown>, next: Record<string, unknown>): boolean {
  return Object.entries(next).every(([k, v]) => String(row[k] ?? "") === String(v ?? ""));
}

export interface VariantResult {
  matched: number;
  stockMoved: number;
  problems: StockProblem[];
}

/**
 * Stores products as Shopify shows them now and applies changed stock numbers to our stock.
 * `complete`: `nodes` is the whole store, so anything missing was deleted there.
 */
export async function applyVariants(nodes: any[], matcher: Matcher, opts: { complete?: boolean } = {}): Promise<VariantResult & { removed: number }> {
  const now = new Date();
  const result = await prisma.$transaction(
    async (tx) => {
      await lockStockSources(tx);
      const ids = nodes.map((v) => v.id as string);
      const known = new Map((await tx.shopifyStoreVariant.findMany({ where: { id: { in: ids } } })).map((v) => [v.id, v]));
      const listings = new Map(
        (await tx.marketplaceListing.findMany({ where: { marketplace: MarketplaceType.SHOPIFY, externalListingId: { in: ids } } })).map((l) => [l.externalListingId, l])
      );
      const changes: ShopifyStockChange[] = [];
      let matched = 0;

      for (const v of nodes) {
        const p = v.product ?? {};
        const title = p.title ?? "";
        const { variantId, setNumber } = matcher.match(v.sku ?? null, v.barcode ?? null, title);
        const price = parseFloat(v.price ?? "0") || 0;
        const compareAt = v.compareAtPrice ? parseFloat(v.compareAtPrice) : null;
        const qty = typeof v.inventoryQuantity === "number" ? v.inventoryQuantity : null;
        const status = String(p.status ?? "ACTIVE");
        const data = {
          shopifyProductId: p.id ?? "",
          productTitle: title,
          variantTitle: v.title && v.title !== "Default Title" ? v.title : null,
          sku: v.sku || null,
          barcode: v.barcode || null,
          price: dec(price),
          compareAtPrice: compareAt !== null && Number.isFinite(compareAt) ? dec(compareAt) : null,
          quantity: qty,
          status,
          handle: p.handle ?? null,
          imageUrl: p.featuredMedia?.preview?.image?.url ?? null,
          storeUrl: p.onlineStoreUrl ?? null,
          setNumber,
          productVariantId: variantId,
        };
        const old = known.get(v.id);
        if (variantId) matched++;
        const listingStatus: ListingStatus =
          status !== "ACTIVE" ? ListingStatus.DRAFT : qty !== null && qty <= 0 ? ListingStatus.SOLD_OUT : ListingStatus.ACTIVE;
        const listing = variantId && {
          productVariantId: variantId,
          listingUrl: p.onlineStoreUrl ?? null,
          status: listingStatus,
          price: dec(price),
          quantity: Math.max(0, qty ?? 0),
        };
        // Most products did not change since the last read: nothing to write for those.
        const oldListing = listings.get(v.id);
        if (old && sameValues(old, data) && (listing ? oldListing && sameValues(oldListing, listing) : !oldListing)) continue;

        await tx.shopifyStoreVariant.upsert({ where: { id: v.id }, create: { id: v.id, ...data, syncedAt: now }, update: { ...data, syncedAt: now } });
        // The first number we see of a product, or of a new match, is a starting point and not a change.
        if (old && variantId && old.productVariantId === variantId && old.quantity !== null && qty !== null && old.quantity !== qty) {
          changes.push({ productVariantId: variantId, from: old.quantity, to: qty });
        }

        if (!listing) {
          await tx.marketplaceListing.deleteMany({ where: { marketplace: MarketplaceType.SHOPIFY, externalListingId: v.id } });
          continue;
        }
        await tx.marketplaceListing.upsert({
          where: { marketplace_externalListingId: { marketplace: MarketplaceType.SHOPIFY, externalListingId: v.id } },
          create: { marketplace: MarketplaceType.SHOPIFY, externalListingId: v.id, ...listing, lastSyncedAt: now },
          update: { ...listing, lastSyncedAt: now },
        });
      }

      let removed = 0;
      if (opts.complete && ids.length > 0) {
        await tx.shopifyStoreVariant.updateMany({ data: { syncedAt: now } });
        await tx.shopifyStoreVariant.deleteMany({ where: { id: { notIn: ids } } });
        removed = (
          await tx.marketplaceListing.deleteMany({ where: { marketplace: MarketplaceType.SHOPIFY, externalListingId: { notIn: ids } } })
        ).count;
      }
      const stock = await applyShopifyStockChanges(tx, changes);
      return { matched, removed, stockMoved: stock.applied, problems: stock.problems };
    },
    { timeout: 120_000, maxWait: 60_000 }
  );
  return result;
}

/** Order numbers the Google Sheet's SALES tab already holds. */
async function sheetOrderRefs(marketplaceId: MarketplaceType): Promise<Set<string>> {
  const sheetSales = await prisma.sale.findMany({
    where: { externalOrderId: { startsWith: "SHEET:" }, marketplaceId },
    select: { notes: true },
  });
  const refs = new Set<string>();
  for (const s of sheetSales) for (const tok of (s.notes ?? "").split(/[\s·,;|]+/)) if (tok) refs.add(tok.replace(/^#/, ""));
  return refs;
}

/**
 * An order now arrives from Shopify or bol before the team writes it in the sheet. Once the sheet has it,
 * only the sheet's sale counts (it knows the cost).
 */
export async function linkSalesToSheet(marketplaceId: "SHOPIFY" | "BOL"): Promise<void> {
  const refs = await sheetOrderRefs(marketplaceId);
  const sales = await prisma.sale.findMany({
    where: { marketplaceId, NOT: { externalOrderId: { startsWith: "SHEET:" } } },
    select: { id: true, notes: true, duplicateOf: true },
  });
  const inSheet: string[] = [];
  const notInSheet: string[] = [];
  for (const s of sales) {
    const name = /^(?:Shopify|bol) #?(\S+)/.exec(s.notes ?? "")?.[1];
    const dup = !!name && refs.has(name);
    if (dup && s.duplicateOf !== "SHEET") inSheet.push(s.id);
    if (!dup && s.duplicateOf === "SHEET") notInSheet.push(s.id);
  }
  if (inSheet.length) await prisma.sale.updateMany({ where: { id: { in: inSheet } }, data: { duplicateOf: "SHEET" } });
  if (notInSheet.length) await prisma.sale.updateMany({ where: { id: { in: notInSheet } }, data: { duplicateOf: null } });
}

/** Stores orders as Sales. Does not touch stock. `notify`: tell the phones about new ones from the last day. */
export async function applyOrders(orders: any[], matcher: Matcher, opts: { notify?: boolean } = {}) {
  const result = { salesCreated: 0, salesUpdated: 0, alreadyInSheet: 0, linesUnmatched: 0, oldest: null as Date | null };
  if (orders.length === 0) return result;

  const company =
    (await prisma.inventoryAccount.findFirst({ where: { type: "COMPANY", status: "ACTIVE" }, orderBy: { createdAt: "asc" } })) ??
    (await prisma.inventoryAccount.findFirst({ where: { type: "COMPANY" } }));
  const sheetRefs = await sheetOrderRefs(MarketplaceType.SHOPIFY);

  for (const o of orders) {
    const created = new Date(o.createdAt);
    if (!result.oldest || created < result.oldest) result.oldest = created;
    const orderName: string = o.name ?? "";
    const where = { marketplaceId_externalOrderId: { marketplaceId: MarketplaceType.SHOPIFY, externalOrderId: o.id as string } };
    const inSheet = sheetRefs.has(orderName.replace(/^#/, ""));
    if (inSheet && !(await prisma.sale.findUnique({ where, select: { id: true } }))) {
      result.alreadyInSheet++;
      continue;
    }

    const items: Prisma.SaleItemCreateManyInput[] = [];
    const unmatchedNames: string[] = [];
    for (const li of o.lineItems?.nodes ?? []) {
      const { variantId } = matcher.match(li.sku ?? null, li.variant?.barcode ?? null, li.name ?? "");
      const unit = money(li.discountedUnitPriceSet);
      if (!variantId || !company) {
        unmatchedNames.push(`${li.quantity}x ${li.name}`);
        result.linesUnmatched++;
        continue;
      }
      items.push({
        saleId: "",
        productVariantId: variantId,
        inventoryAccountId: company.id,
        quantity: li.quantity,
        unitSalePrice: dec(unit),
        lineRevenue: dec(unit * li.quantity),
      });
    }

    const refunded = money(o.totalRefundedSet);
    const notes = [
      `Shopify ${orderName}`,
      o.displayFinancialStatus,
      o.displayFulfillmentStatus,
      refunded > 0 ? `refunded €${refunded.toFixed(2)}` : null,
      unmatchedNames.length ? `not in catalogue: ${unmatchedNames.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const saleData = {
      saleDate: created,
      status: o.cancelledAt ? SaleStatus.CANCELLED : SaleStatus.COMPLETED,
      currency: o.currencyCode ?? "EUR",
      grossRevenue: dec(money(o.totalPriceSet)),
      shippingRevenue: dec(money(o.totalShippingPriceSet)),
      discount: dec(money(o.totalDiscountsSet)),
      notes,
      duplicateOf: inSheet ? "SHEET" : null,
    };

    const isNew = await prisma.$transaction(async (tx) => {
      const existing = await tx.sale.findUnique({ where, select: { id: true } });
      let saleId: string;
      if (existing) {
        await tx.saleItem.deleteMany({ where: { saleId: existing.id } });
        await tx.sale.update({ where: { id: existing.id }, data: saleData });
        saleId = existing.id;
      } else {
        const sale = await tx.sale.create({
          data: { marketplaceId: MarketplaceType.SHOPIFY, externalOrderId: o.id, ...saleData },
        });
        saleId = sale.id;
      }
      if (items.length) await tx.saleItem.createMany({ data: items.map((i) => ({ ...i, saleId })) });
      return !existing;
    });
    if (!isNew) {
      result.salesUpdated++;
      continue;
    }
    result.salesCreated++;
    if (opts.notify && !o.cancelledAt && Date.now() - created.getTime() < 24 * 3600_000) {
      const lines = (o.lineItems?.nodes ?? []).map((li: any) => `${li.quantity}x ${li.name}`);
      await sendPush({
        title: `New Shopify order · €${money(o.totalPriceSet).toFixed(2)}`,
        body: lines.slice(0, 3).join("\n") + (lines.length > 3 ? `\nand ${lines.length - 3} more` : ""),
        tag: `shopify-${orderName}`,
      });
    }
  }
  return result;
}

/** Reads the whole store. The live checks catch changes within a minute; this repairs anything they missed. */
export function runShopifyStoreSync(opts: { fullOrderHistory?: boolean } = {}): Promise<ShopifySyncSummary> {
  return withShopifyLock(() => fullSync(opts));
}

async function fullSync(opts: { fullOrderHistory?: boolean }): Promise<ShopifySyncSummary> {
  const started = Date.now();
  const now = new Date();
  const adapter = await getShopifyAdapter();
  const matcher = await buildMatcher();
  const state = await prisma.integrationSync.findUnique({ where: { id: SYNC_ID } });
  const catchUp = await prisma.integrationSync.findUnique({ where: { id: CATCH_UP_ID } });

  /* ---- 1. Products and stock ---- */
  const nodes = await paginate<any>(adapter, VARIANTS_QUERY, "productVariants", {}, 100);
  const products = await applyVariants(nodes, matcher, { complete: true });

  /* ---- 2. Orders -> Sales ---- */
  // First run (or on request): full history. Afterwards: re-read the last 14
  // days so refunds/cancellations on recent orders are picked up.
  const since =
    !opts.fullOrderHistory && !catchUp && state?.lastOrderSyncAt
      ? new Date(state.lastOrderSyncAt.getTime() - 14 * 24 * 3600 * 1000)
      : null;
  const q = since ? `created_at:>=${since.toISOString()}` : null;
  const orders = await paginate<any>(adapter, ORDERS_QUERY, "orders", { q }, 60);
  const sales = await applyOrders(orders, matcher, { notify: !!since });
  if (catchUp) products.problems.push(...(await catchUpShopifySales(now)));

  const summary: ShopifySyncSummary = {
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    variants: nodes.length,
    matched: products.matched,
    unmatched: nodes.length - products.matched,
    listingsUpserted: products.matched,
    listingsRemoved: products.removed,
    stockMoved: products.stockMoved,
    orders: orders.length,
    salesCreated: sales.salesCreated,
    salesUpdated: sales.salesUpdated,
    ordersAlreadyInSheet: sales.alreadyInSheet,
    linesUnmatched: sales.linesUnmatched,
    oldestOrder: sales.oldest ? sales.oldest.toISOString() : null,
    note: since ? null : "Full order history read. Without the read_all_orders scope Shopify only returns the last 60 days.",
  };

  const done = { lastSyncAt: now, lastOrderSyncAt: now, lastStatus: "OK", lastSummaryJson: JSON.stringify(summary) };
  await prisma.integrationSync.upsert({ where: { id: SYNC_ID }, create: { id: SYNC_ID, ...done }, update: done });
  await prisma.marketplace.upsert({
    where: { id: MarketplaceType.SHOPIFY },
    create: { id: MarketplaceType.SHOPIFY, name: "Shopify", status: "CONNECTED", mode: "REAL", lastSyncedAt: now },
    update: { status: "CONNECTED", mode: "REAL", lastSyncedAt: now },
  });
  if (products.stockMoved || sales.salesCreated || catchUp) await markLiveChange();
  await checkStockDiscrepancies(products.problems);

  return summary;
}

export async function recordShopifySyncFailure(err: unknown): Promise<string> {
  const msg = err instanceof Error ? err.message : String(err);
  await prisma.integrationSync.upsert({
    where: { id: SYNC_ID },
    create: { id: SYNC_ID, lastStatus: `ERROR: ${msg}`.slice(0, 1000) },
    update: { lastStatus: `ERROR: ${msg}`.slice(0, 1000) },
  });
  return msg;
}
