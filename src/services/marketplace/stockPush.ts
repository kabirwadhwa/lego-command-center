/**
 * Sends the stock changes of scans on to Shopify and bol.
 *
 * Only the scanned units go out ("2 more", "1 less"), never our total: the shops hold numbers of
 * their own. Every change is first written down (StockPush) in the same transaction as the scan and
 * then sent, so a shop that does not answer gets it later. A sale is not sent to the shop where it
 * was sold, because that shop already took it off.
 *
 * Off by default: scans only change the tool's own stock. SHOP_PUSH=on lets them write to the shops.
 */
import { AlertSeverity, AlertType, MarketplaceType, Prisma, StockPush } from "@prisma/client";
import prisma from "@/lib/prisma";
import { addBarcode, boxCode, productOfBarcode, setOfBarcode } from "@/services/barcodeService";
import { sendPush } from "@/services/notifications/pushService";
import { BolApiError, BolClient, bolEnvConfigured, envBolClient } from "./bolClient";
import { shopifyEnvConfigured } from "./factory";
import { forgetShopifyAccessToken } from "./shopify";
import { withShopifyLock } from "./shopifyLock";
import { getShopifyAdapter } from "./shopifyStoreSync";

type Tx = Prisma.TransactionClient;
type PushChannel = "SHOPIFY" | "BOL";

const MINUTE = 60_000;
/** A push that was busy this long lost its server; it is sent again exactly as before. */
const STUCK_MS = 5 * MINUTE;
/** Shopify recognises a repeated request for a limited time. After that an unanswered one needs a person. */
const REPEAT_MS = 20 * 60 * MINUTE;
/** The same change can be refused for a while before a person hears about it. */
const ALERT_AFTER = 3;
const OFFERS_MAX_AGE_MS = 6 * 60 * MINUTE;
/** How long a change that was given up stays on the screen. */
const SHOW_FAILED_MS = 3 * 24 * 60 * MINUTE;
export const PUSH_ALERT = "Shop stock: ";

export const NO_SHOPIFY_ACCESS = "The Shopify app may not change stock yet. Give it the write_inventory permission.";

const pushOn = () => process.env.SHOP_PUSH === "on";

function channels(): PushChannel[] {
  if (!pushOn()) return [];
  return [...(shopifyEnvConfigured() ? (["SHOPIFY"] as const) : []), ...(bolEnvConfigured() ? (["BOL"] as const) : [])];
}

/** Writes down what the shops still have to hear. Call in the transaction that changes stock. */
export async function queuePush(tx: Tx, p: { productVariantId: string; units: number; groupId: string; soldOn: string | null }) {
  if (p.soldOn === "ONLINE") return;
  const data = channels()
    .filter((c) => c !== p.soldOn)
    .map((channel) => ({ channel, productVariantId: p.productVariantId, units: p.units, groupId: p.groupId }));
  if (data.length) await tx.stockPush.createMany({ data });
}

/** An undone scan: what was not sent yet never goes, what was sent is given back. */
export async function reversePushes(tx: Tx, groupId: string) {
  await tx.stockPush.updateMany({ where: { groupId, status: "PENDING", request: { equals: Prisma.DbNull } }, data: { status: "CANCELLED", note: "Undone before it was sent" } });
  const sent = await tx.stockPush.findMany({ where: { groupId, reversesId: null, status: { in: ["PENDING", "RUNNING", "DONE"] } } });
  if (sent.length) {
    await tx.stockPush.createMany({
      data: sent.map((p) => ({ channel: p.channel, productVariantId: p.productVariantId, units: -p.units, groupId, reversesId: p.id })),
      skipDuplicates: true,
    });
  }
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

type Outcome = { status: "DONE" | "SKIPPED"; applied: number; note?: string };

/** The shop's answer is lost: nobody knows whether the change went through. */
class Unsure extends Error {}

const g = globalThis as unknown as { __stockPush?: Promise<void>; __stockPushAgain?: boolean };

/** Starts sending without waiting for it. */
export function pushStockSoon(): void {
  if (process.env.NODE_ENV !== "test") void pushStock();
}

/** Sends everything that is due. One run at a time; what is added meanwhile goes in the next. */
export function pushStock(clients: { bol?: BolClient } = {}): Promise<void> {
  if (g.__stockPush) {
    g.__stockPushAgain = true;
    return g.__stockPush;
  }
  g.__stockPush = (async () => {
    do {
      g.__stockPushAgain = false;
      await run(clients);
    } while (g.__stockPushAgain);
  })()
    .catch((err) => console.error("[stock push]", err))
    .finally(() => {
      g.__stockPush = undefined;
    });
  return g.__stockPush;
}

async function run(clients: { bol?: BolClient }) {
  if (!pushOn()) return;
  await prisma.stockPush.updateMany({ where: { status: "RUNNING", updatedAt: { lt: new Date(Date.now() - STUCK_MS) } }, data: { status: "PENDING" } });
  const due = await prisma.stockPush.findMany({ where: { status: "PENDING", nextTryAt: { lte: new Date() } }, orderBy: { createdAt: "asc" }, take: 200 });
  for (const row of due) {
    // Another server may have taken it, or the scan was undone.
    const claimed = await prisma.stockPush.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "RUNNING", attempts: { increment: 1 } } });
    if (claimed.count !== 1) continue;
    const push = await prisma.stockPush.findUniqueOrThrow({ where: { id: row.id } });
    try {
      const units = await unitsToSend(push);
      if (units === null) {
        await prisma.stockPush.update({ where: { id: push.id }, data: { status: "PENDING", nextTryAt: new Date(Date.now() + MINUTE) } });
        continue;
      }
      const outcome: Outcome =
        units === 0
          ? { status: "SKIPPED", applied: 0, note: "Nothing to give back" }
          : push.channel === MarketplaceType.SHOPIFY
            ? await sendToShopify(push, units)
            : await sendToBol(push, units, clients.bol ?? envBolClient());
      await prisma.stockPush.update({ where: { id: push.id }, data: { status: outcome.status, applied: outcome.applied, note: outcome.note ?? null } });
    } catch (err) {
      await later(push, err);
    }
  }
  await closeSolvedAlert();
}

/** Giving back waits for the original and never exceeds what that one changed. Null: not known yet. */
async function unitsToSend(push: StockPush): Promise<number | null> {
  if (!push.reversesId) return push.units;
  const original = await prisma.stockPush.findUnique({ where: { id: push.reversesId } });
  if (original?.status === "PENDING" || original?.status === "RUNNING") return null;
  return -(original?.applied ?? 0);
}

async function later(push: StockPush, err: unknown) {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  console.error(`[stock push] ${push.channel}:`, message);
  const sent = await prisma.stockPush.findUniqueOrThrow({ where: { id: push.id }, select: { request: true } });
  const giveUp = sent.request !== null && Date.now() - push.createdAt.getTime() > REPEAT_MS;
  const wait = Math.min(60, 2 ** Math.min(push.attempts - 1, 6)) * MINUTE;
  await prisma.stockPush.update({
    where: { id: push.id },
    data: { status: giveUp ? "FAILED" : "PENDING", note: message, nextTryAt: new Date(Date.now() + wait) },
  });
  if (giveUp || push.attempts >= ALERT_AFTER || message === NO_SHOPIFY_ACCESS) await tell(push.channel, message, giveUp);
}

const shopName = (c: MarketplaceType) => (c === MarketplaceType.BOL ? "bol" : "Shopify");

/** One open alert per shop. */
async function tell(channel: MarketplaceType, message: string, gaveUp: boolean) {
  const prefix = `${PUSH_ALERT}${shopName(channel)} `;
  if (await prisma.alert.findFirst({ where: { type: AlertType.SYNC_ERROR, resolved: false, message: { startsWith: prefix } } })) return;
  const what = gaveUp ? "did not confirm a scanned change. Check that set's stock there." : "does not take scanned stock changes. The tool keeps trying.";
  await prisma.alert.create({ data: { type: AlertType.SYNC_ERROR, severity: AlertSeverity.CRITICAL, message: `${prefix}${what} ${message}` } });
  await sendPush({ title: `${shopName(channel)} stock is not updated`, body: message, tag: `stock-push-${channel}`, url: "/alerts" });
}

/** Changes a shop has not taken, although they were tried. */
const notThere = (): Prisma.StockPushWhereInput => ({
  OR: [{ status: "FAILED", updatedAt: { gt: new Date(Date.now() - SHOW_FAILED_MS) } }, { status: "PENDING", attempts: { gt: 0 }, note: { not: null } }],
});

async function closeSolvedAlert() {
  for (const channel of ["SHOPIFY", "BOL"] as const) {
    if (await prisma.stockPush.count({ where: { channel, ...notThere() } })) continue;
    await prisma.alert.updateMany({
      where: { type: AlertType.SYNC_ERROR, resolved: false, message: { startsWith: `${PUSH_ALERT}${shopName(channel)} ` } },
      data: { resolved: true, resolvedAt: new Date() },
    });
  }
}

/* ---- Shopify ---- */

interface ShopifyRequest {
  key: string;
  shopVariantId: string;
  item: string;
  location: string;
  from: number;
  delta: number;
}

const ITEM_QUERY = `
  query StockOfVariant($id: ID!) {
    productVariant(id: $id) {
      inventoryItem {
        id
        tracked
        inventoryLevels(first: 20) { nodes { location { id } quantities(names: ["available"]) { quantity } } }
      }
    }
  }`;

const ADJUST = `
  mutation ScanStock($input: InventoryAdjustQuantitiesInput!, $key: String!) {
    inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
      userErrors { code field message }
    }
  }`;

/** Shopify jobs run one at a time, so a sync never reads its number between our change and our note of it. */
function sendToShopify(push: StockPush, units: number): Promise<Outcome> {
  return withShopifyLock(async () => {
    const adapter = await getShopifyAdapter();
    let request = push.request as unknown as ShopifyRequest | null;
    for (let round = 0; ; round++) {
      if (!request) {
        const shop = await shopVariant(push.productVariantId);
        if (!shop) return { status: "SKIPPED", applied: 0, note: "Not in the Shopify shop" };
        const data = await adapter.graphql(ITEM_QUERY, { id: shop.id }).catch(refused);
        const item = data?.productVariant?.inventoryItem;
        if (!item || item.tracked === false) return { status: "SKIPPED", applied: 0, note: "Shopify does not track stock for it" };
        const levels = (item.inventoryLevels?.nodes ?? [])
          .map((l: { location: { id: string }; quantities: { quantity: number }[] }) => ({ location: l.location.id, from: l.quantities[0]?.quantity ?? 0 }))
          .sort((a: { from: number }, b: { from: number }) => b.from - a.from);
        if (!levels.length) return { status: "SKIPPED", applied: 0, note: "No stock location on Shopify" };
        const delta = units < 0 ? -Math.min(-units, Math.max(0, levels[0].from)) : units;
        if (delta === 0) return { status: "DONE", applied: 0, note: "Shopify already had 0" };
        request = { key: `${push.id}-${push.attempts}-${round}`, shopVariantId: shop.id, item: item.id, ...levels[0], delta } as ShopifyRequest;
        await prisma.stockPush.update({ where: { id: push.id }, data: { request: request as unknown as Prisma.InputJsonValue } });
      }
      const { delta, shopVariantId } = request;
      const answer = await adapter
        .graphql(ADJUST, {
          key: request.key,
          input: {
            name: "available",
            reason: delta > 0 ? "received" : "correction",
            changes: [{ inventoryItemId: request.item, locationId: request.location, delta, changeFromQuantity: request.from }],
          },
        })
        .catch(async (err) => {
          // A refusal changed nothing, so the next try may start afresh. Anything else may have gone through.
          if (isRefusal(err)) await forget(push.id);
          return refused(err);
        });
      const errors: { code?: string; message: string }[] = answer?.inventoryAdjustQuantities?.userErrors ?? [];
      if (errors.length) {
        await forget(push.id);
        request = null;
        // Somebody bought one in between: look again.
        if (errors.some((e) => e.code === "CHANGE_FROM_QUANTITY_STALE") && round < 3) continue;
        throw new Error(`Shopify: ${errors.map((e) => e.message).join(", ")}`);
      }
      // Our own change must not come back as a Shopify change that moves our stock.
      await prisma.shopifyStoreVariant.updateMany({ where: { id: shopVariantId, quantity: { not: null } }, data: { quantity: { increment: delta } } });
      await prisma.marketplaceListing.updateMany({ where: { marketplace: MarketplaceType.SHOPIFY, externalListingId: shopVariantId }, data: { quantity: { increment: delta } } });
      return { status: "DONE", applied: delta, note: delta === units ? undefined : `Shopify only had ${-delta}` };
    }
  });
}

const forget = (id: string) => prisma.stockPush.update({ where: { id }, data: { request: Prisma.DbNull } });
const isRefusal = (err: unknown) => err instanceof Error && !/internal/i.test(err.message) && /access denied|access scope|write_inventory|status 40[0-3]|GraphQL Error/i.test(err.message);

function refused(err: unknown): never {
  if (err instanceof Error && /access denied|access scope|write_inventory/i.test(err.message)) {
    forgetShopifyAccessToken(); // A permission given meanwhile only counts for a new token
    throw new Error(NO_SHOPIFY_ACCESS);
  }
  throw err;
}

/** The shop product of a set. With several, the one whose number is the set number, then the one with most stock. */
async function shopVariant(productVariantId: string) {
  const list = await prisma.shopifyStoreVariant.findMany({ where: { productVariantId, status: { not: "ARCHIVED" } }, orderBy: { id: "asc" } });
  const rank = (v: (typeof list)[number]) => [Number(v.status === "ACTIVE"), Number(!!v.sku && v.sku === v.setNumber), v.quantity ?? 0];
  return list.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  })[0];
}

/* ---- bol ---- */

interface BolRequest {
  offerId: string;
  from: number;
  to: number;
  delta: number;
}

async function sendToBol(push: StockPush, units: number, client: BolClient): Promise<Outcome> {
  const known = push.request as unknown as BolRequest | null;
  const offerId = known?.offerId ?? (await bolOffer(push.productVariantId, client));
  if (!offerId) return { status: "SKIPPED", applied: 0, note: "No offer on bol" };
  const offer = await client.getOffer(offerId);
  if (!offer?.stock || offer.fulfilment?.method === "FBB") return { status: "SKIPPED", applied: 0, note: "bol keeps this stock itself" };
  const { amount, correctedStock, managedByRetailer } = offer.stock;
  // Sent before, and the answer was lost: the number tells whether it arrived.
  if (known && amount === known.to) return { status: "DONE", applied: known.delta };
  if (known && amount !== known.from) throw new Unsure("bol did not confirm the change and its stock has moved since.");

  const free = correctedStock ?? amount;
  const delta = units < 0 ? -Math.min(-units, Math.max(0, free)) : units;
  if (delta === 0) return { status: "DONE", applied: 0, note: "bol already had 0" };
  // bol takes open orders off our number, unless the offer says we do that ourselves.
  const to = (managedByRetailer ? free : amount) + delta;
  const request: BolRequest = { offerId, from: amount, to, delta };
  await prisma.stockPush.update({ where: { id: push.id }, data: { request: request as unknown as Prisma.InputJsonValue } });
  try {
    await client.setOfferStock(offerId, to);
  } catch (err) {
    if (err instanceof BolApiError && err.status >= 400 && err.status < 500) await forget(push.id);
    throw err;
  }
  return { status: "DONE", applied: delta, note: delta === units ? undefined : `bol only had ${-delta}` };
}

/** Our new-condition offer for a set. Reads the offer list again when it is old. */
async function bolOffer(productVariantId: string, client: BolClient): Promise<string | null> {
  const newest = await prisma.bolOffer.findFirst({ orderBy: { syncedAt: "desc" }, select: { syncedAt: true } });
  if (!newest || Date.now() - newest.syncedAt.getTime() > OFFERS_MAX_AGE_MS) await readBolOffers(client);
  const v = await prisma.productVariant.findUniqueOrThrow({
    where: { id: productVariantId },
    select: { sku: true, product: { select: { setNumber: true, ean: true, barcodes: { select: { code: true } } } } },
  });
  const codes = new Set([v.product.ean, ...v.product.barcodes.map((b) => b.code)].filter((c): c is string => !!c).map(boxCode));
  const refs = new Set([v.sku, v.product.setNumber].map((r) => r.toUpperCase()));
  const offers = (await prisma.bolOffer.findMany({ orderBy: { id: "asc" } })).filter((o) => (o.condition ?? "NEW") === "NEW");
  const found = offers.find((o) => codes.has(boxCode(o.ean))) ?? offers.find((o) => o.reference && refs.has(o.reference.trim().toUpperCase()));
  if (found) return found.id;
  // An offer only says its barcode. Ask the catalogue which set each unknown one is, and remember it.
  for (const o of offers) {
    const code = boxCode(o.ean);
    if (await productOfBarcode(prisma, code)) continue;
    const set = await setOfBarcode(code);
    const product = set && (await prisma.product.findUnique({ where: { setNumber: set.setNumber } }));
    if (!product) continue;
    await addBarcode(prisma, product, code, "CATALOGUE");
    if (product.setNumber === v.product.setNumber) return o.id;
  }
  return null;
}

async function readBolOffers(client: BolClient) {
  const syncedAt = new Date();
  const offers = await client.listOffers();
  await prisma.$transaction([
    prisma.bolOffer.deleteMany(),
    prisma.bolOffer.createMany({
      data: offers.map((o) => ({
        id: o.offerId, ean: o.ean, reference: o.reference ?? null, condition: o.condition?.category ?? null, method: o.fulfilment?.method ?? null, syncedAt,
      })),
      skipDuplicates: true,
    }),
  ]);
}

/* ------------------------------------------------------------------ */
/* What the people scanning see                                        */
/* ------------------------------------------------------------------ */

export async function shopState() {
  const rows = await prisma.stockPush.findMany({
    where: notThere(),
    select: { channel: true, note: true, productVariantId: true, units: true },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return {
    on: channels(),
    open: rows.map((r) => ({ s: shopName(r.channel), p: r.productVariantId, n: r.units, note: r.note ?? "" })),
  };
}
