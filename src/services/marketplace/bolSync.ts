/**
 * bol orders. Nothing is written to bol.
 *
 * Reads bol orders into Sale / SaleItem (idempotent per order), takes them off our stock
 * (channelStock.ts) and tells the phones about new orders, cancellation requests, deliveries
 * and returns. No customer details are stored.
 */

import prisma from "@/lib/prisma";
import { AlertSeverity, AlertType, EventStatus, MarketplaceType, Prisma, SaleStatus } from "@prisma/client";
import { sendPush, PushMessage } from "@/services/notifications/pushService";
import { updateChannelStock } from "./channelStock";
import { markLiveChange } from "./shopifyStock";
import { buildMatcher, linkSalesToSheet } from "./shopifyStoreSync";
import { BolApiError, BolClient, BolOrder, bolEnvConfigured, keptQty, orderTotals } from "./bolClient";

const SYNC_ID = "bol";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Chosen by the owner; the bol page can read at any moment. */
const INTERVAL_MS = 30 * MINUTE;
/** After a failed read. Never longer than INTERVAL_MS: it also spaces the successful reads. */
const RETRY_MS = 30 * MINUTE;
const HISTORY_DAYS = 89; // bol keeps three months
const FRESH_MS = DAY; // older news (first import, long outage) is stored without a push
const SHIPMENT_CHECK_MS = 60 * MINUTE;
const SHIPMENT_WINDOW_MS = 21 * DAY;

export interface BolSyncSummary {
  orders: number;
  salesCreated: number;
  salesUpdated: number;
  linesUnmatched: number;
  shipmentsChecked: number;
  pushes: number;
  /** Units waiting for a person's approval before they leave stock. */
  stockWaiting: number;
  durationMs: number;
  /** When parcel tracking was last read; carried from run to run. */
  shipmentsCheckedAt: string | null;
}

const dec = (n: number) => new Prisma.Decimal(n.toFixed(2));
const eur = (n: number) => `€${n.toFixed(2)}`;
const day = (d: Date) => d.toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

/** Which order lists to read so that nothing changed since the last sync is missed. */
export function orderWindows(last: Date | null, now: Date): { changedWithinMinutes?: number; changedOn?: string }[] {
  const gap = last ? now.getTime() - last.getTime() : Infinity;
  if (gap < 50 * MINUTE) return [{ changedWithinMinutes: Math.max(10, Math.ceil(gap / MINUTE) + 5) }];
  // Open orders + everything handled in the last 48 hours.
  const windows: { changedOn?: string }[] = [{}];
  if (gap > 47 * 60 * MINUTE) {
    const days = Math.min(HISTORY_DAYS, Math.ceil(gap / DAY));
    for (let i = days; i >= 0; i--) windows.push({ changedOn: day(new Date(now.getTime() - i * DAY)) });
  }
  return windows;
}

const itemsText = (order: BolOrder) => {
  const [first, ...rest] = order.orderItems;
  const name = first?.product?.title ?? "item";
  const text = `${first && first.quantity > 1 ? `${first.quantity}x ` : ""}${name.length > 70 ? `${name.slice(0, 69)}…` : name}`;
  return rest.length ? `${text} + ${rest.length} more` : text;
};

export function newOrderMessage(order: BolOrder): PushMessage {
  const byBol = order.orderItems.length > 0 && order.orderItems.every((i) => i.fulfilment?.method === "FBB");
  const due = order.orderItems
    .map((i) => i.fulfilment?.latestDeliveryDate ?? i.fulfilment?.exactDeliveryDate)
    .filter((d): d is string => !!d)
    .sort()[0];
  const dueText = due
    ? `deliver by ${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Brussels" }).format(new Date(due))}`
    : null;
  return {
    title: `New bol order: ${eur(orderTotals(order).gross)}`,
    body: [itemsText(order), byBol ? "bol ships it" : dueText].filter(Boolean).join(" · "),
    tag: `bol-order-${order.orderId}`,
  };
}

const DELIVERED = new Set(["DELIVERED_AT_CUSTOMER", "DELIVERED_AT_NEIGHBOURS", "PICKED_UP_AT_PICK_UP_POINT"]);

/** The final tracking step of a parcel, or null while it is still travelling. */
export function finalTransportEvent(events: { eventCode: string; eventDateTime?: string }[] | undefined) {
  const list = events ?? [];
  const returned = list.find((e) => e.eventCode === "RETURNED_TO_SENDER");
  if (returned) return { kind: "RETURNED" as const, at: returned.eventDateTime ?? null };
  const delivered = list.find((e) => DELIVERED.has(e.eventCode));
  return delivered ? { kind: "DELIVERED" as const, at: delivered.eventDateTime ?? null } : null;
}

/* ------------------------------------------------------------------ */
/* Sync                                                                */
/* ------------------------------------------------------------------ */

/** True the first time only, so an event is announced once even if two runs overlap. */
async function claimEvent(key: string, eventType: string, orderId: string | null): Promise<boolean> {
  const { count } = await prisma.marketplaceEvent.createMany({
    data: [
      {
        marketplaceId: MarketplaceType.BOL,
        externalEventId: key,
        eventType,
        externalOrderId: orderId,
        processingStatus: EventStatus.SUCCESS,
        processedAt: new Date(),
      },
    ],
    skipDuplicates: true,
  });
  return count === 1;
}

const isFresh = (at: string | null | undefined, now: Date) => !at || now.getTime() - new Date(at).getTime() < FRESH_MS;

let running: Promise<BolSyncSummary> | null = null;

/** Runs one sync; a second caller gets the run that is already going. */
export function runBolSync(client?: BolClient): Promise<BolSyncSummary> {
  if (!running) {
    running = sync(client ?? envClient()).finally(() => {
      running = null;
    });
  }
  return running;
}

let cachedClient: BolClient | null = null;
function envClient(): BolClient {
  if (!bolEnvConfigured()) throw new Error("bol is not configured. Add BOL_CLIENT_ID and BOL_CLIENT_SECRET in Railway.");
  cachedClient ??= new BolClient(process.env.BOL_CLIENT_ID!.trim(), process.env.BOL_CLIENT_SECRET!.trim());
  return cachedClient;
}

async function sync(client: BolClient): Promise<BolSyncSummary> {
  const now = new Date();
  const state = await prisma.integrationSync.findUnique({ where: { id: SYNC_ID } });
  let checkedAt: string | null = null;
  try {
    checkedAt = state?.lastSummaryJson ? ((JSON.parse(state.lastSummaryJson) as BolSyncSummary).shipmentsCheckedAt ?? null) : null;
  } catch {}

  const summary: BolSyncSummary = {
    orders: 0,
    salesCreated: 0,
    salesUpdated: 0,
    linesUnmatched: 0,
    shipmentsChecked: 0,
    pushes: 0,
    stockWaiting: 0,
    durationMs: 0,
    shipmentsCheckedAt: checkedAt,
  };

  /* ---- 1. Orders ---- */
  const ids = new Set<string>();
  for (const w of orderWindows(state?.lastOrderSyncAt ?? null, now)) for (const o of await client.listOrders(w)) ids.add(o.orderId);

  if (ids.size > 0) {
    const [matcher, company] = await Promise.all([
      buildMatcher(),
      prisma.inventoryAccount.findFirst({ where: { type: "COMPANY", status: "ACTIVE" }, orderBy: { createdAt: "asc" } }),
    ]);

    for (const id of ids) {
      const order = await client.getOrder(id);
      if (!order?.orderItems?.length) continue;
      summary.orders++;

      const { gross, fees, cancelled } = orderTotals(order);
      const items: Omit<Prisma.SaleItemCreateManyInput, "saleId">[] = [];
      const unmatched: string[] = [];
      for (const i of order.orderItems) {
        const quantity = cancelled ? i.quantity : keptQty(i);
        if (quantity === 0) continue;
        const { variantId } = matcher.match(i.offer?.reference ?? null, i.product?.ean ?? null, i.product?.title ?? "");
        if (!variantId || !company) {
          unmatched.push(`${quantity}x ${i.product?.title ?? i.product?.ean ?? "unknown item"}`);
          summary.linesUnmatched++;
          continue;
        }
        const unit = i.quantity > 0 && i.totalPrice !== undefined ? i.totalPrice / i.quantity : (i.unitPrice ?? 0);
        items.push({
          productVariantId: variantId,
          inventoryAccountId: company.id,
          quantity,
          unitSalePrice: dec(unit),
          lineRevenue: dec(unit * quantity),
        });
      }

      const cancelRequests = order.orderItems.filter((i) => i.cancellationRequest && keptQty(i) > (i.quantityShipped ?? 0));
      const shipped = order.orderItems.every((i) => (i.quantityShipped ?? 0) >= keptQty(i));
      const saleData = {
        saleDate: new Date(order.orderPlacedDateTime),
        status: cancelled ? SaleStatus.CANCELLED : SaleStatus.COMPLETED,
        currency: "EUR",
        grossRevenue: dec(gross),
        marketplaceFees: fees === null ? null : dec(fees),
        netRevenue: fees === null ? null : dec(gross - fees),
        notes: [
          `bol ${id}`,
          cancelled ? "CANCELLED" : shipped ? "SHIPPED" : "TO SHIP",
          cancelRequests.length ? "customer asked to cancel" : null,
          unmatched.length ? `not in catalogue: ${unmatched.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      };

      const created = await prisma.$transaction(async (tx) => {
        const key = { marketplaceId: MarketplaceType.BOL, externalOrderId: id };
        const existing = await tx.sale.findUnique({ where: { marketplaceId_externalOrderId: key }, select: { id: true } });
        if (existing) await tx.saleItem.deleteMany({ where: { saleId: existing.id } });
        const sale = existing
          ? await tx.sale.update({ where: { id: existing.id }, data: saleData })
          : await tx.sale.create({ data: { ...key, ...saleData } });
        if (items.length) await tx.saleItem.createMany({ data: items.map((i) => ({ ...i, saleId: sale.id })) });
        return !existing;
      });
      if (created) summary.salesCreated++;
      else summary.salesUpdated++;

      if (!cancelled && isFresh(order.orderPlacedDateTime, now) && (await claimEvent(`order:${id}`, "order", id))) {
        summary.pushes += await sendPush(newOrderMessage(order));
      }
      if (cancelRequests.length && (await claimEvent(`cancel:${id}`, "cancellation_request", id))) {
        summary.pushes += await sendPush({
          title: "bol customer wants to cancel",
          body: `${itemsText(order)} · answer it in your bol account before you ship`,
          tag: `bol-cancel-${id}`,
        });
      }
    }
  }

  if (ids.size > 0) {
    await linkSalesToSheet(MarketplaceType.BOL);
    await markLiveChange();
  }
  summary.stockWaiting = (await updateChannelStock()).waiting;

  /* ---- 2. Parcels (hourly) ---- */
  if (!checkedAt || now.getTime() - new Date(checkedAt).getTime() >= SHIPMENT_CHECK_MS) {
    await checkShipments(client, now, summary);
    summary.shipmentsCheckedAt = now.toISOString();
  }

  /* ---- 3. State ---- */
  summary.durationMs = Date.now() - now.getTime();
  const done = { lastSyncAt: now, lastOrderSyncAt: now, lastStatus: "OK", lastSummaryJson: JSON.stringify(summary) };
  await prisma.integrationSync.upsert({ where: { id: SYNC_ID }, create: { id: SYNC_ID, ...done }, update: done });
  const live = { status: "CONNECTED", mode: "REAL", supportsInventorySync: false, lastSyncedAt: now };
  await prisma.marketplace.upsert({
    where: { id: MarketplaceType.BOL },
    create: { id: MarketplaceType.BOL, name: "bol", ...live },
    update: live,
  });
  await prisma.alert.updateMany({
    where: { type: AlertType.EXTERNAL_AUTH_FAILURE, resolved: false, message: { startsWith: "bol " } },
    data: { resolved: true, resolvedAt: now },
  });
  return summary;
}

async function checkShipments(client: BolClient, now: Date, summary: BolSyncSummary): Promise<void> {
  const recent: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const list = await client.listShipments(page);
    const inWindow = list.filter((s) => !s.shipmentDateTime || now.getTime() - new Date(s.shipmentDateTime).getTime() < SHIPMENT_WINDOW_MS);
    recent.push(...inWindow.map((s) => s.shipmentId));
    if (list.length < 50 || inWindow.length < list.length) break;
  }
  const settled = await prisma.marketplaceEvent.findMany({
    where: { marketplaceId: MarketplaceType.BOL, externalEventId: { in: recent.map((id) => `parcel:${id}`) } },
    select: { externalEventId: true },
  });
  const done = new Set(settled.map((e) => e.externalEventId));
  for (const id of recent) {
    if (done.has(`parcel:${id}`)) continue;
    const shipment = await client.getShipment(id);
    summary.shipmentsChecked++;
    const end = finalTransportEvent(shipment?.transport?.transportEvents);
    if (!end) continue;
    if (!(await claimEvent(`parcel:${id}`, end.kind.toLowerCase(), shipment?.order?.orderId ?? null)) || !isFresh(end.at, now)) continue;
    const what = shipment?.shipmentItems?.[0]?.product?.title ?? `Order ${shipment?.order?.orderId ?? ""}`.trim();
    summary.pushes += await sendPush({
      title: end.kind === "DELIVERED" ? "bol parcel delivered" : "bol parcel is coming back",
      body: what,
      tag: `bol-parcel-${id}`,
    });
  }
}

export async function recordBolSyncFailure(err: unknown): Promise<string> {
  const msg = err instanceof Error ? err.message : String(err);
  const lastStatus = `ERROR: ${msg}`.slice(0, 1000);
  await prisma.integrationSync.upsert({ where: { id: SYNC_ID }, create: { id: SYNC_ID, lastStatus }, update: { lastStatus } });
  if (err instanceof BolApiError && (err.status === 401 || err.status === 403)) {
    const open = await prisma.alert.findFirst({
      where: { type: AlertType.EXTERNAL_AUTH_FAILURE, resolved: false, message: { startsWith: "bol " } },
    });
    if (!open) {
      const message = `bol connection stopped: ${msg}`;
      await prisma.alert.create({ data: { type: AlertType.EXTERNAL_AUTH_FAILURE, severity: AlertSeverity.CRITICAL, message } });
      await sendPush({ title: "bol connection stopped", body: "New bol orders are not coming in. Check the API keys.", tag: "bol-auth" });
    }
  }
  return msg;
}

let lastTry = 0;

/** Called every minute by the server; reads bol when the last read is 30 minutes old. Silent while bol is not configured. */
export async function bolTick(): Promise<void> {
  if (!bolEnvConfigured() || Date.now() - lastTry < RETRY_MS) return;
  try {
    const state = await prisma.integrationSync.findUnique({ where: { id: SYNC_ID }, select: { lastSyncAt: true } });
    if (state?.lastSyncAt && Date.now() - state.lastSyncAt.getTime() < INTERVAL_MS) return;
    lastTry = Date.now();
    await runBolSync();
  } catch (err) {
    console.error("[bol-sync]", await recordBolSyncFailure(err));
  }
}
