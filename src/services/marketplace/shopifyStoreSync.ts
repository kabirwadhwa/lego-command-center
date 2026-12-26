/**
 * Shopify store sync — READ ONLY.
 *
 * Pulls the store's products (price, compare-at price, stock, status) and its
 * orders into the tool so the Sales and Marketplaces pages show what is
 * really on brickworld.be. Nothing is written back to Shopify, and orders do
 * NOT move stock: until the switch-over the Google Sheet stays the stock
 * source of truth (its lots already net out every sale).
 *
 * Products  -> ShopifyStoreVariant (every variant) + MarketplaceListing (matched ones)
 * Orders    -> Sale / SaleItem with marketplaceId SHOPIFY, idempotent per order
 */

import prisma from "@/lib/prisma";
import { MarketplaceType, Prisma, ListingStatus, SaleStatus } from "@prisma/client";
import { MarketplaceFactory } from "./factory";
import { ShopifyAdapter } from "./shopify";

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

interface Matcher {
  match(sku: string | null, barcode: string | null, title: string): { variantId: string | null; setNumber: string | null };
}

export async function buildMatcher(): Promise<Matcher> {
  const variants = await prisma.productVariant.findMany({
    select: { id: true, sku: true, product: { select: { setNumber: true, ean: true } } },
  });
  const bySku = new Map<string, string>();
  const byEan = new Map<string, string>();
  const bySet = new Map<string, string>();
  for (const v of variants) {
    bySku.set(v.sku.toUpperCase(), v.id);
    if (v.product.ean) byEan.set(v.product.ean.trim(), v.id);
    const set = v.product.setNumber;
    const preferred = v.sku.toUpperCase() === `LGO-${set}-NEW_SEALED`.toUpperCase();
    if (!bySet.has(set) || preferred) bySet.set(set, v.id);
  }
  return {
    match(sku, barcode, title) {
      const setNumber = extractSetNumber(sku, title);
      const id =
        (sku && bySku.get(sku.trim().toUpperCase())) ||
        (barcode && byEan.get(barcode.trim())) ||
        (setNumber && bySet.get(setNumber)) ||
        null;
      return { variantId: id, setNumber };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

const VARIANTS_QUERY = `
  query StoreVariants($cursor: String) {
    productVariants(first: 200, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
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
        }
      }
    }
  }`;

const ORDERS_QUERY = `
  query StoreOrders($cursor: String, $q: String) {
    orders(first: 100, after: $cursor, query: $q, sortKey: CREATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        name
        createdAt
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
        }
      }
    }
  }`;

async function paginate<T>(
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

export async function runShopifyStoreSync(opts: { fullOrderHistory?: boolean } = {}): Promise<ShopifySyncSummary> {
  const started = Date.now();
  const adapter = (await MarketplaceFactory.getAdapter(MarketplaceType.SHOPIFY)) as ShopifyAdapter;
  const matcher = await buildMatcher();
  const state = await prisma.integrationSync.findUnique({ where: { id: SYNC_ID } });

  /* ---- 1. Products ---- */
  const nodes = await paginate<any>(adapter, VARIANTS_QUERY, "productVariants", {}, 100);
  const now = new Date();
  let matched = 0;
  let listingsUpserted = 0;
  const seenListingIds: string[] = [];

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
      syncedAt: now,
    };
    await prisma.shopifyStoreVariant.upsert({ where: { id: v.id }, create: { id: v.id, ...data }, update: data });

    if (variantId) {
      matched++;
      const listingStatus: ListingStatus =
        status !== "ACTIVE" ? ListingStatus.DRAFT : qty !== null && qty <= 0 ? ListingStatus.SOLD_OUT : ListingStatus.ACTIVE;
      const listing = {
        productVariantId: variantId,
        listingUrl: p.onlineStoreUrl ?? null,
        status: listingStatus,
        price: dec(price),
        quantity: Math.max(0, qty ?? 0),
        lastSyncedAt: now,
      };
      await prisma.marketplaceListing.upsert({
        where: { marketplace_externalListingId: { marketplace: MarketplaceType.SHOPIFY, externalListingId: v.id } },
        create: { marketplace: MarketplaceType.SHOPIFY, externalListingId: v.id, ...listing },
        update: listing,
      });
      listingsUpserted++;
      seenListingIds.push(v.id);
    }
  }

  // Variants deleted from the store disappear from the mirror and the listings.
  await prisma.shopifyStoreVariant.deleteMany({ where: { syncedAt: { lt: now } } });
  const removed = await prisma.marketplaceListing.deleteMany({
    where: { marketplace: MarketplaceType.SHOPIFY, externalListingId: { notIn: seenListingIds } },
  });

  /* ---- 2. Orders -> Sales (no stock movement) ---- */
  // First run (or on request): full history. Afterwards: re-read the last 14
  // days so refunds/cancellations on recent orders are picked up.
  const since =
    !opts.fullOrderHistory && state?.lastOrderSyncAt
      ? new Date(state.lastOrderSyncAt.getTime() - 14 * 24 * 3600 * 1000)
      : null;
  const q = since ? `created_at:>=${since.toISOString()}` : null;
  const orders = await paginate<any>(adapter, ORDERS_QUERY, "orders", { q }, 60);

  const company =
    (await prisma.inventoryAccount.findFirst({ where: { type: "COMPANY", status: "ACTIVE" }, orderBy: { createdAt: "asc" } })) ??
    (await prisma.inventoryAccount.findFirst({ where: { type: "COMPANY" } }));

  // Shopify orders the sheet already recorded (its SALES tab carries the order ref).
  const sheetSales = await prisma.sale.findMany({
    where: { externalOrderId: { startsWith: "SHEET:" }, marketplaceId: MarketplaceType.SHOPIFY },
    select: { notes: true },
  });
  const sheetRefs = new Set<string>();
  for (const s of sheetSales) for (const tok of (s.notes ?? "").split(/[\s·,;|]+/)) if (tok) sheetRefs.add(tok.replace(/^#/, ""));

  let salesCreated = 0;
  let salesUpdated = 0;
  let alreadyInSheet = 0;
  let linesUnmatched = 0;
  let oldest: Date | null = null;

  for (const o of orders) {
    const created = new Date(o.createdAt);
    if (!oldest || created < oldest) oldest = created;
    const orderName: string = o.name ?? "";
    if (sheetRefs.has(orderName.replace(/^#/, ""))) {
      alreadyInSheet++;
      continue;
    }

    const items: Prisma.SaleItemCreateManyInput[] = [];
    const unmatchedNames: string[] = [];
    for (const li of o.lineItems?.nodes ?? []) {
      const { variantId } = matcher.match(li.sku ?? null, li.variant?.barcode ?? null, li.name ?? "");
      const unit = money(li.discountedUnitPriceSet);
      if (!variantId || !company) {
        unmatchedNames.push(`${li.quantity}x ${li.name}`);
        linesUnmatched++;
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
    };

    await prisma.$transaction(async (tx) => {
      const existing = await tx.sale.findUnique({
        where: { marketplaceId_externalOrderId: { marketplaceId: MarketplaceType.SHOPIFY, externalOrderId: o.id } },
        select: { id: true },
      });
      let saleId: string;
      if (existing) {
        await tx.saleItem.deleteMany({ where: { saleId: existing.id } });
        await tx.sale.update({ where: { id: existing.id }, data: saleData });
        saleId = existing.id;
        salesUpdated++;
      } else {
        const sale = await tx.sale.create({
          data: { marketplaceId: MarketplaceType.SHOPIFY, externalOrderId: o.id, ...saleData },
        });
        saleId = sale.id;
        salesCreated++;
      }
      if (items.length) await tx.saleItem.createMany({ data: items.map((i) => ({ ...i, saleId })) });
    });
  }

  const summary: ShopifySyncSummary = {
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    variants: nodes.length,
    matched,
    unmatched: nodes.length - matched,
    listingsUpserted,
    listingsRemoved: removed.count,
    orders: orders.length,
    salesCreated,
    salesUpdated,
    ordersAlreadyInSheet: alreadyInSheet,
    linesUnmatched,
    oldestOrder: oldest ? oldest.toISOString() : null,
    note: since ? null : "Full order history read. Without the read_all_orders scope Shopify only returns the last 60 days.",
  };

  await prisma.integrationSync.upsert({
    where: { id: SYNC_ID },
    create: { id: SYNC_ID, lastSyncAt: now, lastOrderSyncAt: now, lastStatus: "OK", lastSummaryJson: JSON.stringify(summary) },
    update: { lastSyncAt: now, lastOrderSyncAt: now, lastStatus: "OK", lastSummaryJson: JSON.stringify(summary) },
  });
  await prisma.marketplace.upsert({
    where: { id: MarketplaceType.SHOPIFY },
    create: { id: MarketplaceType.SHOPIFY, name: "Shopify", status: "CONNECTED", mode: "REAL", lastSyncedAt: now },
    update: { status: "CONNECTED", mode: "REAL", lastSyncedAt: now },
  });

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
