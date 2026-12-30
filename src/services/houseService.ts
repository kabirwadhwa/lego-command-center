/**
 * Data behind the 3D house (public/stock3d). It shows and changes the tool's own placements:
 * which box is where. Boxes that arrive and boxes that are sold also change our company stock, and
 * the same units go on to Shopify and bol (services/marketplace/stockPush.ts). Everything else only
 * changes places.
 */
import { ActorType, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DomainError } from "@/lib/domainError";
import { plainCode } from "@/lib/scanCode";
import { boxCode, isBoxBarcode, setOfBarcode } from "@/services/barcodeService";
import { ApiError, type ApiErrorCode, apiKey, fetchUsage } from "@/services/pricing/setFacts/brickEconomyClient";
import { prismaFactsStore } from "@/services/pricing/setFacts/catalogCache";
import { lookupSet } from "@/services/pricing/setFacts/setFactsService";
import {
  LIVE_CHANGE,
  StockProblem,
  canonicalAccount,
  checkStockDiscrepancies,
  lockStockSources,
  lockedQuantity,
  markLiveChange,
  moveCompanyStock,
  stockPausedSince,
} from "@/services/marketplace/shopifyStock";
import { pushStockSoon, queuePush, reversePushes, shopState } from "@/services/marketplace/stockPush";
import {
  Actor,
  changePlacement,
  linkBarcode,
  lockItem,
  logMove,
  refreshMainLocation,
  settlePlacements,
} from "@/services/locationService";

type Tx = Prisma.TransactionClient;

const PLAN_ID = "default";
const MOVES_SHOWN = 200;
const MAX_UNITS = 99_999;
const MAX_PEOPLE = 20;
/** How long a box that left stock (a shop order) is still offered for picking at its place. */
const TO_PICK_DAYS = 14;

/** Who holds the scanner. Several people share one signed-in device, so this is only a name. */
export interface Worker extends Actor {
  person?: number | null;
}

/** "e" + barcode stands for a box that is not linked to a set yet. */
const UNKNOWN_BOX = /^e(\d{8,14})$/;
const unknownBarcode = (item: string) => UNKNOWN_BOX.exec(item)?.[1] ?? null;

// ---------- House plan ----------

interface PlanLocation {
  id: string;
  f: number;
  room: string;
  tipo: string;
  est: string;
  desc: string;
  nota: string;
  r: number[];
  ver: number;
}

export interface HousePlanData {
  cuerpo: number[];
  garaje: number[];
  pl: { w: unknown[][] }[];
  esc: number[][];
  loc: PlanLocation[];
  /** Room names: English → [Spanish, Dutch]. */
  hab?: Record<string, [string, string]>;
}

const numbers = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x));

export function parseHousePlan(raw: unknown): HousePlanData {
  const p = raw as HousePlanData;
  const ok =
    p &&
    typeof p === "object" &&
    numbers(p.cuerpo, 4) &&
    numbers(p.garaje, 4) &&
    Array.isArray(p.pl) &&
    p.pl.length === 3 &&
    p.pl.every((f) => Array.isArray(f?.w) && f.w.every((w) => Array.isArray(w) && numbers(w.slice(0, 5), 5))) &&
    Array.isArray(p.esc) &&
    p.esc.every((e) => numbers(e, 5)) &&
    Array.isArray(p.loc) &&
    p.loc.length > 0 &&
    p.loc.every(
      (l) =>
        typeof l?.id === "string" &&
        /^[0-9A-Z-]{3,60}$/.test(l.id) &&
        [0, 1, 2].includes(l.f) &&
        typeof l.room === "string" &&
        typeof l.tipo === "string" &&
        ["Fixed", "Temporary", "Exceptional"].includes(l.est) &&
        numbers(l.r, 4)
    );
  if (!ok) throw new DomainError("VALIDATION_ERROR", "This is not a house plan file.");
  if (new Set(p.loc.map((l) => l.id)).size !== p.loc.length) throw new DomainError("VALIDATION_ERROR", "The plan lists a location twice.");
  return p;
}

/** Stores the plan and adds the locations it has that the tool does not know yet. */
export async function importHousePlan(params: Actor & { plan: unknown }) {
  const plan = parseHousePlan(params.plan);
  return prisma.$transaction(async (tx) => {
    const known = new Map((await tx.stockLocation.findMany()).map((l) => [plainCode(l.name), l.name]));
    const missing = plan.loc.filter((l) => !known.has(plainCode(l.id)));
    await tx.stockLocation.createMany({
      data: missing.map((l) => ({
        name: l.id,
        room: l.room,
        storageType: l.tipo,
        kind: l.est.toUpperCase(),
        description: l.desc || null,
        notes: l.nota || null,
      })),
    });
    // The house and the tool must use the very same spelling of a code.
    const loc = plan.loc.map((l) => ({ ...l, id: known.get(plainCode(l.id)) ?? l.id }));
    const data = { plan: { ...plan, loc } as unknown as Prisma.InputJsonValue };
    await tx.housePlan.upsert({ where: { id: PLAN_ID }, create: { id: PLAN_ID, ...data }, update: data });
    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "IMPORT_HOUSE_PLAN",
        details: `House plan imported: ${loc.length} locations, ${missing.length} of them new.`,
      },
    });
    return { locations: loc.length, created: missing.length };
  });
}

export async function hasHousePlan() {
  return (await prisma.housePlan.count({ where: { id: PLAN_ID } })) > 0;
}

// ---------- Reading ----------

const CONDITION_LABEL: Record<string, string> = { NEW_SEALED: "" };

/** Everything that rarely changes: the plan and all products. */
/** Changes when a set is added or gets another name, so open pages know when to read the catalog again. */
async function namesKey(): Promise<string> {
  const [row] = await prisma.$queryRaw<{ key: string | null }[]>`
    SELECT md5(string_agg(v."id" || p."setNumber" || p."name", '|' ORDER BY v."id")) AS key
    FROM "ProductVariant" v JOIN "Product" p ON p."id" = v."productId"`;
  return row?.key ?? "";
}

export async function getHouseCatalog() {
  const names = await namesKey(); // read first: a set added meanwhile is then read once more, never missed
  const [plan, variants, shop, sync] = await Promise.all([
    prisma.housePlan.findUnique({ where: { id: PLAN_ID } }),
    prisma.productVariant.findMany({
      where: { OR: [{ status: "ACTIVE" }, { placements: { some: {} } }] },
      select: { id: true, sku: true, condition: true, product: { select: { setNumber: true, name: true, imageUrl: true } } },
      orderBy: [{ product: { name: "asc" } }, { sku: "asc" }],
    }),
    prisma.shopifyStoreVariant.findMany({
      where: { productVariantId: { not: null }, status: "ACTIVE" },
      select: { productVariantId: true, price: true, quantity: true, imageUrl: true, storeUrl: true },
    }),
    prisma.integrationSync.findUnique({ where: { id: "shopify" }, select: { lastSyncAt: true } }),
  ]);
  const inShop = new Map<string, { price: number; quantity: number; imageUrl: string | null; storeUrl: string | null }>();
  for (const s of shop) {
    const seen = inShop.get(s.productVariantId!);
    inShop.set(s.productVariantId!, {
      price: seen?.price ?? Number(s.price),
      quantity: (seen?.quantity ?? 0) + Math.max(0, s.quantity ?? 0),
      imageUrl: seen?.imageUrl ?? s.imageUrl,
      storeUrl: seen?.storeUrl ?? s.storeUrl,
    });
  }
  return {
    names,
    plan: plan?.plan ?? null,
    shopDate: sync?.lastSyncAt ?? null,
    products: variants.map((v) => {
      const s = inShop.get(v.id);
      const label = CONDITION_LABEL[v.condition] ?? v.condition.toLowerCase().replace(/_/g, " ");
      return {
        id: v.id,
        sku: v.sku.toUpperCase(),
        t: v.product.name + (label ? ` (${label})` : ""),
        set: v.product.setNumber,
        e: s?.price ?? 0,
        shop: s?.quantity ?? null,
        img: v.product.imageUrl ?? s?.imageUrl ?? null,
        url: s?.storeUrl ?? null,
      };
    }),
  };
}

/** The variant a barcode or set number stands for: one with stock first, then a new sealed one. */
const preferred = <T extends { onHand: number; condition: string; sku: string }>(list: T[]) =>
  [...list].sort(
    (a, b) =>
      Number(b.onHand > 0) - Number(a.onHand > 0) ||
      Number(b.condition === "NEW_SEALED") - Number(a.condition === "NEW_SEALED") ||
      a.sku.localeCompare(b.sku)
  )[0];

async function barcodeMap(db: Tx | typeof prisma): Promise<Record<string, string>> {
  const variants = { where: { status: "ACTIVE" as const }, select: { id: true, sku: true, condition: true, balances: { select: { quantity: true } } } };
  const [products, shop] = await Promise.all([
    db.product.findMany({
      where: { OR: [{ ean: { not: null } }, { barcodes: { some: {} } }] },
      select: { ean: true, barcodes: { select: { code: true } }, variants },
    }),
    db.shopifyStoreVariant.findMany({
      where: { barcode: { not: null }, productVariantId: { not: null } },
      select: { barcode: true, productVariantId: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const map: Record<string, string> = {};
  const add = (raw: string, id: string) => {
    for (const code of new Set([plainCode(raw), boxCode(raw)])) if (code) map[code] = id;
  };
  // A shop barcode on two different sets says nothing: better ask than count the wrong set.
  const owner = new Map<string, string | null>();
  for (const s of shop) {
    const code = boxCode(s.barcode!);
    owner.set(code, owner.has(code) && owner.get(code) !== s.productVariantId ? null : s.productVariantId);
  }
  for (const s of shop) if (owner.get(boxCode(s.barcode!))) add(s.barcode!, s.productVariantId!);
  for (const p of products) {
    const v = preferred(p.variants.map((x) => ({ ...x, onHand: x.balances.reduce((n, b) => n + b.quantity, 0) })));
    if (v) for (const code of [p.ean, ...p.barcodes.map((b) => b.code)]) if (code) add(code, v.id);
  }
  return map;
}

/** Codes of cartons: how many sets one scan stands for. */
async function cartons(db: Tx | typeof prisma): Promise<Record<string, number>> {
  return Object.fromEntries((await db.productBarcode.findMany({ where: { units: { gt: 1 } }, select: { code: true, units: true } })).map((b) => [b.code, b.units]));
}

/** Everything that changes while people work. */
export async function getHouseState() {
  const [placements, unknown, locations, balances, moves, plan, codes, people, reservations, toPick, shops, units, names, paused] = await Promise.all([
    prisma.stockPlacement.findMany({ select: { productVariantId: true, quantity: true, location: { select: { name: true } } } }),
    prisma.unknownBoxCount.findMany({ include: { location: { select: { name: true } } } }),
    prisma.stockLocation.findMany({ select: { name: true, notes: true, maxUnits: true, verified: true, countedAt: true, countedBy: true } }),
    prisma.inventoryBalance.groupBy({ by: ["productVariantId"], _sum: { quantity: true } }),
    prisma.placementMove.findMany({ orderBy: { createdAt: "desc" }, take: MOVES_SHOWN }),
    prisma.housePlan.findUnique({ where: { id: PLAN_ID }, select: { countStartedAt: true } }),
    barcodeMap(prisma),
    prisma.housePerson.findMany(),
    prisma.stockReservation.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.placementMove.findMany({ where: stillToPick() }),
    shopState(),
    cartons(prisma),
    namesKey(),
    stockPausedSince(),
  ]);
  return {
    names,
    /** Nothing changes stock by itself: a scan of a shop's sale takes it off. */
    byHand: !!paused,
    stock: [
      ...placements.map((p) => [p.location.name, p.productVariantId, p.quantity] as const),
      ...unknown.map((u) => [u.location.name, `e${u.barcode}`, u.quantity] as const),
    ],
    onHand: Object.fromEntries(balances.filter((b) => (b._sum.quantity ?? 0) > 0).map((b) => [b.productVariantId, b._sum.quantity])),
    places: Object.fromEntries(
      locations.map((l) => [l.name, { cap: l.maxUnits, nota: l.notes ?? "", ver: l.verified, inv: l.countedAt?.getTime() ?? 0, qn: l.countedBy ?? "" }])
    ),
    codes,
    units,
    /** Changes on their way to the shops, and why one does not get there. */
    shops,
    people: Object.fromEntries(people.map((p) => [p.id, { n: p.name, at: p.lastSeenAt?.getTime() ?? 0, l: p.location ?? "" }])),
    reservations: reservations.map((r) => ({
      id: r.id, p: r.productVariantId, n: r.quantity, ref: r.reference, qn: r.personName ?? "", at: r.createdAt.getTime(),
    })),
    /** Boxes that stock no longer counts but that still have to be taken from their place. */
    toPick: toPick.filter((m) => m.picked < m.quantity).map((m) => [m.fromLocation!, m.item, m.quantity - m.picked] as const),
    countStartedAt: plan?.countStartedAt?.getTime() ?? 0,
    moves: moves.map((m) => ({
      id: m.id,
      tp: m.type,
      p: m.item,
      a: m.fromLocation ?? "",
      b: m.toLocation ?? "",
      n: m.quantity,
      an: m.previous,
      g: m.groupId ?? "",
      ref: m.reference ?? "",
      q: m.personId ?? "",
      qn: m.personName ?? m.actorName,
      at: m.createdAt.getTime(),
      x: m.undoneAt !== null,
      via: m.channel ?? "",
      st: m.stockChange,
    })),
  };
}

const stillToPick = () => ({
  type: "LEFT",
  undoneAt: null,
  fromLocation: { not: null },
  createdAt: { gte: new Date(Date.now() - TO_PICK_DAYS * 86_400_000) },
});

// ---------- Changing ----------

function checkUnits(n: unknown, min: number): number {
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > MAX_UNITS) {
    throw new DomainError("VALIDATION_ERROR", "Quantity must be a whole number.");
  }
  return n;
}

async function locationByName(tx: Tx, name: unknown) {
  const loc = typeof name === "string" ? await tx.stockLocation.findUnique({ where: { name } }) : null;
  if (!loc) throw new DomainError("NOT_FOUND", "Location not found.");
  return loc;
}

/** Sets the units of one item at a place. Returns what was registered before. */
async function setUnits(tx: Tx, item: string, locationId: string, quantity: number): Promise<number> {
  const barcode = unknownBarcode(item);
  if (barcode) {
    const where = { barcode_locationId: { barcode, locationId } };
    const before = (await tx.unknownBoxCount.findUnique({ where }))?.quantity ?? 0;
    if (quantity > 0) await tx.unknownBoxCount.upsert({ where, create: { barcode, locationId, quantity }, update: { quantity } });
    else await tx.unknownBoxCount.deleteMany({ where: { barcode, locationId } });
    return before;
  }
  const v = await lockItem(tx, item);
  const before = v.places.find((p) => p.locationId === locationId)?.quantity ?? 0;
  if (before !== quantity) {
    await changePlacement(tx, v, locationId, quantity - before);
    await refreshMainLocation(tx, item);
  }
  return before;
}

async function unitsAt(tx: Tx, item: string, locationId: string): Promise<number> {
  const barcode = unknownBarcode(item);
  const row = barcode
    ? await tx.unknownBoxCount.findUnique({ where: { barcode_locationId: { barcode, locationId } } })
    : await tx.stockPlacement.findUnique({ where: { productVariantId_locationId: { productVariantId: item, locationId } } });
  return row?.quantity ?? 0;
}

async function addUnits(tx: Tx, item: string, loc: { id: string; name: string }, delta: number) {
  const units = (await unitsAt(tx, item, loc.id)) + delta;
  if (units < 0) throw new DomainError("NONE_LEFT", `Not enough boxes at ${loc.name}.`);
  await setUnits(tx, item, loc.id, units);
}

/** Locks all sets up front, always in the same order, so a sale of the same sets cannot block. */
async function lockItems(tx: Tx, items: string[]) {
  for (const id of [...new Set(items)].filter((i) => !unknownBarcode(i)).sort()) await lockItem(tx, id);
}

async function workerName(tx: Tx, person: number | null | undefined) {
  const p = person ? await tx.housePerson.findUnique({ where: { id: person } }) : null;
  return { personId: p?.id, personName: p?.name };
}

async function sawAt(tx: Tx, person: number | undefined, location: string | null | undefined) {
  if (person && location) await tx.housePerson.updateMany({ where: { id: person }, data: { lastSeenAt: new Date(), location } });
}

export type WorkType = "STORE" | "ARRIVED" | "TAKE_OUT" | "SALE" | "MOVE" | "SWAP";
export interface WorkLine {
  item: string;
  from: string | null;
  to: string | null;
  quantity: number;
}

/** Which ends a line of each kind of work has. A sale can also be of a box without a place. */
const ENDS: Record<WorkType, (l: WorkLine) => boolean> = {
  STORE: (l) => !l.from && !!l.to,
  ARRIVED: (l) => !l.from && !!l.to,
  TAKE_OUT: (l) => !!l.from && !l.to,
  SALE: (l) => !l.to,
  MOVE: (l) => !!l.from && !!l.to,
  SWAP: (l) => !!l.from && !!l.to,
};

/** Where a sale was made. ONLINE: a shop order that already left our stock, so there is nothing to change. */
export type SaleChannel = "DIRECT" | "SHOPIFY" | "BOL" | "CATAWIKI" | "ONLINE";
const CHANNELS: SaleChannel[] = ["DIRECT", "SHOPIFY", "BOL", "CATAWIKI", "ONLINE"];

/**
 * Our company stock follows a scan. Arrived boxes come in; directly sold ones go out. An order from
 * Shopify, bol or Catawiki lowers our stock by itself when the tool reads it, so its scan does not,
 * except while automatic changes are paused: then the scan takes it off, unless the order already did.
 * Returns what moved; the caller holds lockStockSources.
 */
async function stockOfScan(
  tx: Tx,
  actor: Actor,
  m: { type: string; item: string; quantity: number; channel?: string | null; groupId: string; alreadyLeft?: number; problems: StockProblem[] }
): Promise<number> {
  const arrived = m.type === "ARRIVED";
  if (unknownBarcode(m.item) || !(arrived || (m.type === "SALE" && m.channel))) return 0;
  let change = 0;
  let units = arrived || m.channel === "DIRECT" ? m.quantity : 0;
  if (!units && m.channel !== "ONLINE") {
    const since = await stockPausedSince(tx);
    if (since) units = Math.max(0, m.quantity - Math.max(m.alreadyLeft ?? 0, await takenBeforePause(tx, m.item, m.channel!, since)));
  }
  if (units) {
    const company = await canonicalAccount(tx, "COMPANY", "Vervliet Enterprises");
    const before = await lockedQuantity(tx, m.item, company.id);
    change = arrived ? units : -Math.min(units, Math.max(0, before));
    if (!arrived && -change < units) {
      m.problems.push({ productVariantId: m.item, text: `${units} sold in the house, but the tool only had ${before}. Please count this set.` });
    }
    if (change !== 0) {
      await moveCompanyStock(tx, {
        productVariantId: m.item,
        companyId: company.id,
        change,
        userId: actor.actorId,
        actorName: actor.actorName,
        reason: arrived ? "Scanned as arrived" : `Scanned as sold ${m.channel === "DIRECT" ? "directly" : `on ${CHANNEL_NAME[m.channel!]}`}`,
        arrived,
      });
    }
  }
  await queuePush(tx, { productVariantId: m.item, units: arrived ? m.quantity : -m.quantity, groupId: m.groupId, soldOn: m.channel ?? null });
  return change;
}

const CHANNEL_NAME: Record<string, string> = { SHOPIFY: "Shopify", BOL: "bol", CATAWIKI: "Catawiki" };
/** An order is fetched within this time. Older ones left without a scan and say nothing about a new sale. */
const FETCH_MS = 7 * 86_400_000;

/** Units that orders from just before the pause already took off by themselves and that nobody scanned out yet. */
async function takenBeforePause(tx: Tx, item: string, channel: string, since: Date): Promise<number> {
  if (Date.now() - since.getTime() > FETCH_MS) return 0;
  const from = new Date(since.getTime() - FETCH_MS);
  let taken = 0;
  if (channel === "SHOPIFY") {
    const sum = await tx.inventoryTransaction.aggregate({
      where: { productVariantId: item, channel: "SHOPIFY", quantity: { lt: 0 }, notes: { startsWith: LIVE_CHANGE }, createdAt: { gte: from } },
      _sum: { quantity: true },
    });
    taken = -(sum._sum.quantity ?? 0);
  } else {
    const rows =
      channel === "BOL"
        ? await tx.sale.findMany({ where: { marketplaceId: "BOL", saleDate: { gte: from }, NOT: { stock: { equals: Prisma.DbNull } } }, select: { stock: true } })
        : await tx.catawikiObject.findMany({ where: { auctionEnd: { gte: from }, NOT: { stock: { equals: Prisma.DbNull } } }, select: { stock: true } });
    for (const r of rows) taken += (r.stock as { took?: Record<string, number> } | null)?.took?.[item] ?? 0;
  }
  const scans = await tx.placementMove.findMany({
    where: { type: "SALE", item, channel: { in: [channel, "ONLINE"] }, undoneAt: null, createdAt: { gte: from } },
    select: { quantity: true, stockChange: true },
  });
  return Math.max(0, taken - scans.reduce((n, s) => n + s.quantity + s.stockChange, 0));
}

/** After a scan changed stock: shops, open pages and alerts. Never holds up the person scanning. */
function afterStock(problems: StockProblem[]) {
  pushStockSoon();
  void markLiveChange()
    .then(() => (problems.length ? checkStockDiscrepancies(problems) : 0))
    .catch((err) => console.error("[house stock]", err));
}

/**
 * Writes one finished task: all lines or none. `id` makes a repeated request harmless.
 * ARRIVED and SALE also change stock. ARRIVED with `inSheet` does not: those boxes are in the
 * Google Sheet's stock already and only get their place.
 */
export async function doWork(
  params: Worker & { id: string; type: WorkType; lines: WorkLine[]; reference?: string; reservation?: string; channel?: SaleChannel; inSheet?: boolean }
) {
  const { id, lines, actorId, actorName } = params;
  const type: WorkType = params.type === "ARRIVED" && params.inSheet ? "STORE" : params.type;
  if (!/^[\w-]{8,60}$/.test(id) || !Object.hasOwn(ENDS, type) || !Array.isArray(lines) || lines.length === 0 || lines.length > 500) {
    throw new DomainError("VALIDATION_ERROR", "Invalid task.");
  }
  if (type === "SALE" && !CHANNELS.includes(params.channel as SaleChannel)) throw new DomainError("SALE_CHANNEL", "Choose where it was sold.");
  for (const l of lines) {
    checkUnits(l?.quantity, 1);
    if (typeof l.item !== "string" || !ENDS[type](l)) throw new DomainError("VALIDATION_ERROR", "Choose a location.");
    if (l.from && l.from === l.to) throw new DomainError("VALIDATION_ERROR", "It is already at that location.");
  }
  const channel = type === "SALE" ? params.channel : undefined;
  const problems: StockProblem[] = [];
  const counts = type === "ARRIVED" || type === "SALE";
  await prisma.$transaction(
    async (tx) => {
      if (counts) await lockStockSources(tx);
      await lockCounts(tx);
      if (await tx.placementMove.findFirst({ where: { groupId: id }, select: { id: true } })) return;
      await lockItems(tx, lines.map((l) => l.item));
      const who = await workerName(tx, params.person);
      const reference = String(params.reference ?? "").trim().slice(0, 80) || undefined;
      for (const { item, from, to, quantity } of lines) {
        const a = from ? await locationByName(tx, from) : null;
        const b = to ? await locationByName(tx, to) : null;
        // A direct sale has no order that could have taken the box off its place, unless nothing else is left there.
        const mayHaveLeft = type !== "SALE" || !a ? 0 : channel === "DIRECT" ? Math.max(0, quantity - (await unitsAt(tx, item, a.id))) : quantity;
        const alreadyLeft = a && mayHaveLeft ? await pickLeftBoxes(tx, item, a.name, mayHaveLeft) : 0;
        if (a) await addUnits(tx, item, a, alreadyLeft - quantity);
        if (b) await addUnits(tx, item, b, quantity);
        const stockChange = counts ? await stockOfScan(tx, params, { type, item, quantity, channel, groupId: id, alreadyLeft, problems }) : 0;
        if (stockChange < 0 && !a) await dropSold(tx, item, stockChange);
        await logMove(tx, params, { type, item, from: a?.name, to: b?.name, quantity, groupId: id, reference, alreadyLeft, channel, stockChange, ...who });
      }
      if (params.reservation) await lowerReservation(tx, params.reservation, lines.reduce((n, l) => n + l.quantity, 0));
      const last = lines[lines.length - 1];
      await sawAt(tx, who.personId, last.to ?? last.from);
      await tx.auditLog.create({
        data: {
          actorType: ActorType.USER,
          actorId,
          actorName,
          action: `HOUSE_${type}`,
          details: `3D house: ${lines.reduce((n, l) => n + l.quantity, 0)} boxes, ${lines.length} lines${channel ? `, sold: ${channel}` : ""}${reference ? `, for ${reference}` : ""}${who.personName ? `, by ${who.personName}` : ""}.`,
        },
      });
    },
    { timeout: 60_000, maxWait: 20_000 }
  );
  if (counts) afterStock(problems);
}

/** Sold without saying from which place: when every box had one, it left the only place there is. Nobody has to pick it any more. */
async function dropSold(tx: Tx, item: string, change: number) {
  const since = new Date();
  await settlePlacements(tx, [item], new Map([[item, change]]));
  for (const m of await tx.placementMove.findMany({ where: { type: "LEFT", item, createdAt: { gte: since } } })) {
    await tx.placementMove.update({ where: { id: m.id }, data: { picked: m.quantity } });
  }
}

/**
 * A shop order can reach the stock before anyone fetches the box; the box is then already off its
 * place. Taking it marks it as picked instead of removing a second one.
 */
async function pickLeftBoxes(tx: Tx, item: string, location: string, quantity: number): Promise<number> {
  let open = quantity;
  for (const m of await tx.placementMove.findMany({ where: { ...stillToPick(), item, fromLocation: location }, orderBy: { createdAt: "asc" } })) {
    const n = Math.min(open, m.quantity - m.picked);
    if (n > 0) await tx.placementMove.update({ where: { id: m.id }, data: { picked: { increment: n } } });
    open -= Math.max(0, n);
  }
  return quantity - open;
}

async function returnLeftBoxes(tx: Tx, item: string, location: string, quantity: number) {
  let open = quantity;
  for (const m of await tx.placementMove.findMany({ where: { type: "LEFT", item, fromLocation: location, picked: { gt: 0 } }, orderBy: { createdAt: "desc" } })) {
    const n = Math.min(open, m.picked);
    if (n > 0) await tx.placementMove.update({ where: { id: m.id }, data: { picked: { decrement: n } } });
    open -= n;
  }
}

// ---------- Reservations ----------

/** Holds units for an order. Only a note for the people in the house: stock and shops do not change. */
export async function reserveBoxes(params: Worker & { id: string; items: [string, number][]; reference: string }) {
  const reference = String(params.reference ?? "").trim().slice(0, 80);
  if (!reference) throw new DomainError("VALIDATION_ERROR", "Enter an order number or name.");
  if (!/^[\w-]{8,60}$/.test(params.id) || !Array.isArray(params.items) || params.items.length === 0 || params.items.length > 500) {
    throw new DomainError("VALIDATION_ERROR", "Invalid reservation.");
  }
  await prisma.$transaction(async (tx) => {
    await lockCounts(tx);
    if (await tx.placementMove.findFirst({ where: { groupId: params.id }, select: { id: true } })) return;
    const who = await workerName(tx, params.person);
    for (const [item, n] of params.items) {
      const quantity = checkUnits(n, 1);
      if (!(await tx.productVariant.count({ where: { id: String(item) } }))) throw new DomainError("NOT_FOUND", "Item not found.");
      await tx.stockReservation.create({ data: { productVariantId: item, quantity, reference, personName: who.personName } });
      await logMove(tx, params, { type: "RESERVE", item, quantity, reference, groupId: params.id, ...who });
    }
  });
}

async function lowerReservation(tx: Tx, id: string, quantity: number) {
  const r = await tx.stockReservation.findUnique({ where: { id } });
  if (!r) return null; // Handed over or cancelled on another device
  if (r.quantity > quantity) await tx.stockReservation.update({ where: { id }, data: { quantity: r.quantity - quantity } });
  else await tx.stockReservation.delete({ where: { id } });
  return r;
}

export async function cancelReservation(params: Worker & { id: string }) {
  await prisma.$transaction(async (tx) => {
    await lockCounts(tx);
    const r = await lowerReservation(tx, params.id, MAX_UNITS);
    if (!r) return;
    const who = await workerName(tx, params.person);
    await logMove(tx, params, { type: "CANCEL", item: r.productVariantId, quantity: r.quantity, reference: r.reference, ...who });
  });
}

// ---------- People ----------

function checkBadge(id: unknown): number {
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > MAX_PEOPLE) throw new DomainError("VALIDATION_ERROR", "Unknown badge.");
  return id;
}

/** Gives a badge to someone. An empty name frees the badge; the history keeps the old name. */
export async function setPerson(params: { id: number; name: string }) {
  const id = checkBadge(params.id);
  const name = String(params.name ?? "").trim().slice(0, 40);
  if (!name) await prisma.housePerson.deleteMany({ where: { id } });
  else await prisma.housePerson.upsert({ where: { id }, create: { id, name, lastSeenAt: new Date() }, update: { name, lastSeenAt: new Date(), location: null } });
}

/** Someone starts, goes on or stops working. */
export async function setPresence(params: { id: number; working: boolean }) {
  await prisma.housePerson.updateMany({ where: { id: checkBadge(params.id) }, data: { lastSeenAt: params.working ? new Date() : null } });
}

// ---------- Counting ----------

/** Counts are written one after another, so two devices cannot mix their results. */
const lockCounts = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stock-count'))`;

/**
 * What was counted replaces what was registered, also when the stock says there are fewer boxes: the
 * difference then shows on the Locations page. With `whole`, everything not in the list is gone.
 */
export async function countPlace(params: Worker & { location: string; items: [string, number][]; whole: boolean }) {
  if (!Array.isArray(params.items) || params.items.length > 2000) throw new DomainError("VALIDATION_ERROR", "Invalid count.");
  await prisma.$transaction(
    async (tx) => {
      await lockCounts(tx);
      const loc = await locationByName(tx, params.location);
      const [codes, units] = await Promise.all([barcodeMap(tx), cartons(tx)]);
      const who = await workerName(tx, params.person);
      const target = new Map<string, number>();
      for (const [raw, n] of params.items) {
        if (typeof raw !== "string") throw new DomainError("VALIDATION_ERROR", "Invalid count.");
        const barcode = unknownBarcode(raw);
        const known = barcode && codes[barcode];
        const item = known || raw;
        // Counted before the code was known: these are cartons, not sets.
        target.set(item, (target.get(item) ?? 0) + checkUnits(n, 0) * (known ? (units[barcode] ?? 1) : 1));
      }
      if (params.whole) {
        const [known, unknown] = await Promise.all([
          tx.stockPlacement.findMany({ where: { locationId: loc.id }, select: { productVariantId: true } }),
          tx.unknownBoxCount.findMany({ where: { locationId: loc.id }, select: { barcode: true } }),
        ]);
        for (const id of [...known.map((k) => k.productVariantId), ...unknown.map((u) => `e${u.barcode}`)]) {
          if (!target.has(id)) target.set(id, 0);
        }
      }
      // Always the same order, so it cannot block on a sale that touches the same items.
      for (const [item, quantity] of [...target].sort(([x], [y]) => (x < y ? -1 : 1))) {
        const previous = await setUnits(tx, item, loc.id, quantity);
        if (previous !== quantity) await logMove(tx, params, { type: "COUNT", item, from: loc.name, to: loc.name, quantity, previous, ...who });
      }
      if (params.whole) await tx.stockLocation.update({ where: { id: loc.id }, data: { countedAt: new Date(), countedBy: who.personName ?? null } });
      await sawAt(tx, who.personId, loc.name);
    },
    { timeout: 30_000 }
  );
}

/** Links a barcode to a set; boxes already counted under that barcode become boxes of that set. */
export async function identifyBarcode(params: Actor & { barcode: string; item: string; units?: number }) {
  const units = params.units ?? 1;
  if (!Number.isInteger(units) || units < 1 || units > 200) throw new DomainError("VALIDATION_ERROR", "Quantity must be a whole number.");
  const v = await prisma.productVariant.findUnique({ where: { id: params.item }, include: { product: true } });
  if (!v) throw new DomainError("NOT_FOUND", "Item not found.");
  await linkBarcode({ actorId: params.actorId, actorName: params.actorName, code: params.barcode, setNumber: v.product.setNumber, units });
  const problems: StockProblem[] = [];
  await prisma.$transaction(async (tx) => {
    await lockStockSources(tx);
    await lockCounts(tx);
    for (const c of await tx.unknownBoxCount.findMany({ where: { barcode: params.barcode } })) {
      const item = await lockItem(tx, v.id);
      await changePlacement(tx, item, c.locationId, c.quantity * units);
      await tx.unknownBoxCount.delete({ where: { id: c.id } });
    }
    if (units > 1) {
      await tx.placementMove.updateMany({ where: { item: `e${params.barcode}` }, data: { quantity: { multiply: units }, previous: { multiply: units } } });
    }
    // Boxes that arrived or were sold before the code was known now count for the set.
    for (const m of await tx.placementMove.findMany({ where: { item: `e${params.barcode}`, undoneAt: null, type: { in: ["ARRIVED", "SALE"] } } })) {
      if (!m.groupId) continue;
      const stockChange = await stockOfScan(tx, params, { ...m, item: v.id, groupId: m.groupId, problems });
      await tx.placementMove.update({ where: { id: m.id }, data: { stockChange } });
    }
    // History written before the code was known now shows the set too.
    await tx.placementMove.updateMany({ where: { item: `e${params.barcode}` }, data: { item: v.id } });
    await refreshMainLocation(tx, v.id);
  }, { timeout: 60_000, maxWait: 20_000 });
  afterStock(problems);
}

export type Recognised =
  | { status: "FOUND"; item: string; name: string }
  | { status: "UNKNOWN" }
  /** The catalogue cannot answer now. `today`: all lookups of today are used up. */
  | { status: "LATER"; today: boolean };

/** What an unknown barcode is, according to the catalogue. A set found there is linked, and added to the tool when it is new. */
export async function recogniseBarcode(params: Actor & { barcode: string }): Promise<Recognised> {
  const barcode = boxCode(params.barcode);
  const known = (await barcodeMap(prisma))[barcode];
  if (known) {
    const v = await prisma.productVariant.findUniqueOrThrow({ where: { id: known }, include: { product: true } });
    return { status: "FOUND", item: known, name: v.product.name };
  }
  let set;
  try {
    set = await setOfBarcode(barcode);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    console.error("[barcodes]", err.message);
    askLater(err.code);
    return { status: "LATER", today: err.code === "QUOTA_EXCEEDED" };
  }
  if (!set) return { status: "UNKNOWN" };
  const item = await createItem({ ...params, ...set });
  await identifyBarcode({ ...params, barcode, item });
  const v = await prisma.productVariant.findUniqueOrThrow({ where: { id: item }, include: { product: true } });
  return { status: "FOUND", item, name: v.product.name };
}

let askAgainAt = 0;

/** The minute job rests after a refusal. The daily limit starts again at midnight UTC, and then it asks at once. */
function askLater(code?: ApiErrorCode) {
  const now = Date.now();
  if (code === "QUOTA_EXCEEDED") askAgainAt = Math.min(now + 15 * 60_000, new Date(now).setUTCHours(24, 0, 10, 0));
  else askAgainAt = now + (code === "RATE_LIMITED" ? 50_000 : 5 * 60_000);
}

/** Boxes counted while their barcode could not be looked up. Called every minute by the server. */
export async function recogniseCounted(): Promise<void> {
  if (!apiKey() || Date.now() < askAgainAt) return;
  const open = (await prisma.unknownBoxCount.findMany({ distinct: ["barcode"], select: { barcode: true } })).map((u) => u.barcode).filter(isBoxBarcode);
  const asked = new Set((await prisma.catalogCache.findMany({ where: { key: { in: open.map((c) => `search:ean:${c}`) } }, select: { key: true } })).map((c) => c.key));
  for (const barcode of open.filter((c) => !asked.has(`search:ean:${c}`)).slice(0, 20)) {
    const r = await recogniseBarcode({ actorId: "SYSTEM", actorName: "Barcode lookup", barcode });
    if (r.status === "LATER") return;
  }
}

export async function unlinkBarcode(params: Actor & { barcode: string }) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.product.updateMany({ where: { ean: { in: [params.barcode, `0${params.barcode}`] } }, data: { ean: null } });
    const more = await tx.productBarcode.deleteMany({ where: { code: boxCode(params.barcode) } });
    if (count + more.count === 0) throw new DomainError("SHOP_BARCODE", "This barcode comes from Shopify. Change it there.");
    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "UNLINK_BARCODE",
        details: `Barcode ${params.barcode} is no longer linked to a set.`,
      },
    });
  });
}

export async function updatePlace(params: { location: string; cap: number; nota: string; ver: boolean }) {
  const loc = await locationByName(prisma, params.location);
  await prisma.stockLocation.update({
    where: { id: loc.id },
    data: { maxUnits: checkUnits(params.cap, 0), notes: String(params.nota ?? "").trim().slice(0, 200) || null, verified: params.ver === true },
  });
}

/** Starts a new stock count: every place has to be counted again. */
export async function startCount() {
  await prisma.housePlan.update({ where: { id: PLAN_ID }, data: { countStartedAt: new Date() } });
}

/** True when all we have is the set number, perhaps with "LEGO" or "Set" in front. */
const onlyNumber = (name: string, setNumber: string) =>
  name.toUpperCase().replace(/^(LEGO|SET)\b/, "").replace(/[\s#:]/g, "") === setNumber.toUpperCase();

/** The name in the catalogue, or null when it has none or cannot answer now. */
async function catalogueName(setNumber: string): Promise<{ name: string | null; later?: ApiErrorCode }> {
  const facts = await lookupSet(setNumber, { store: prismaFactsStore });
  const name = facts.name?.trim().slice(0, 120) || null;
  const why = facts.resolutionError ?? "";
  if (name || !why || why === "Not found on BrickEconomy") return { name };
  return { name, later: /daily quota/.test(why) ? "QUOTA_EXCEEDED" : /per-minute/.test(why) ? "RATE_LIMITED" : "HTTP" };
}

/** Lookups a day that stay free for people who scan. */
const KEEP_FOR_SCANS = 40;

/**
 * Sets that only have their number as the name get their real name: typed as a number in the house, or
 * "LEGO 11378" because the Google Sheet has no name. Counted sets go first, then what is in stock.
 * A set the catalogue does not know is asked again after a month. Called every minute by the server.
 */
export async function nameSets(): Promise<void> {
  if (!apiKey() || Date.now() < askAgainAt) return;
  const sets = await prisma.$queryRaw<{ id: string; setNumber: string; name: string; cached: boolean }[]>`
    SELECT p."id", p."setNumber", p."name", c."key" IS NOT NULL AND COALESCE(c."payload"->>'name', '') <> '' AS cached
    FROM "Product" p LEFT JOIN "CatalogCache" c ON c."key" = p."setNumber"
    WHERE p."name" IN (p."setNumber", 'LEGO ' || p."setNumber") AND p."setNumber" ~ '^[0-9]{4,7}$'
      AND (c."key" IS NULL OR COALESCE(c."payload"->>'name', '') NOT IN ('', p."setNumber") OR c."fetchedAt" < NOW() - INTERVAL '30 days')
    ORDER BY p."name" = p."setNumber" DESC,
      EXISTS (SELECT 1 FROM "StockPlacement" s JOIN "ProductVariant" v ON v."id" = s."productVariantId" WHERE v."productId" = p."id") DESC,
      EXISTS (SELECT 1 FROM "InventoryBalance" b JOIN "ProductVariant" v ON v."id" = b."productVariantId" WHERE v."productId" = p."id" AND b."quantity" > 0) DESC,
      p."createdAt" DESC LIMIT 5`;
  let free: number | null = null;
  for (const { id, setNumber, name: old, cached } of sets) {
    if (!cached && old !== setNumber) {
      try {
        free ??= (await fetchUsage()).remaining - KEEP_FOR_SCANS;
      } catch (err) {
        return askLater(err instanceof ApiError ? err.code : undefined);
      }
      if (free-- <= 0) continue;
    }
    const { name, later } = await catalogueName(setNumber);
    if (later) return askLater(later);
    if (!name || onlyNumber(name, setNumber)) continue;
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.product.updateMany({ where: { id, name: old }, data: { name } });
      if (!count) return;
      await tx.auditLog.create({
        data: { actorType: ActorType.SYSTEM, actorId: "SYSTEM", actorName: "Set names", action: "NAME_PRODUCT", details: `Set ${setNumber} is now called ${name}.` },
      });
    });
  }
}

/** A set the tool does not know yet. It has no stock until it is received or in the Google Sheet. */
export async function createItem(params: Actor & { name: string; setNumber: string }) {
  const setNumber = plainCode(String(params.setNumber ?? ""));
  let name = String(params.name ?? "").trim().slice(0, 120);
  if (!/^[0-9A-Z-]{1,20}$/.test(setNumber)) throw new DomainError("SET_NUMBER", "Enter the set number.");
  if (!name) throw new DomainError("VALIDATION_ERROR", "Enter a name.");
  if (onlyNumber(name, setNumber) && !(await prisma.product.findFirst({ where: { setNumber: { equals: setNumber, mode: "insensitive" } } })))
    name = (await catalogueName(setNumber)).name ?? name;
  return prisma.$transaction(async (tx) => {
    const known = await tx.product.findFirst({ where: { setNumber: { equals: setNumber, mode: "insensitive" } }, include: { variants: { where: { status: "ACTIVE" } } } });
    if (known?.variants.length) return preferred(known.variants.map((v) => ({ ...v, onHand: 0 }))).id;
    const product = known ?? (await tx.product.create({ data: { setNumber, name, theme: "General" } }));
    const v = await tx.productVariant.create({ data: { productId: product.id, sku: `LGO-${setNumber}-NEW` } });
    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "CREATE_PRODUCT",
        details: `Set ${setNumber} ${name} added from the 3D house.`,
      },
    });
    return v.id;
  });
}

/** Undoes a move, together with everything done in the same task. */
export async function undoMove(params: Actor & { id: string }) {
  await prisma.$transaction(
    async (tx) => {
      await lockStockSources(tx);
      await lockCounts(tx);
      const m = await tx.placementMove.findUnique({ where: { id: params.id } });
      if (!m || m.undoneAt || ["LEFT", "RESERVE", "CANCEL"].includes(m.type)) throw new DomainError("NOT_FOUND", "This cannot be undone.");
      const moves = m.groupId ? await tx.placementMove.findMany({ where: { groupId: m.groupId, undoneAt: null } }) : [m];
      await lockItems(tx, moves.map((x) => x.item));
      const place = async (name: string | null) => (name ? locationByName(tx, name) : null);
      // First everything goes back, then it leaves where it was: in a swap the same set moves both ways.
      for (const x of moves) {
        const a = await place(x.fromLocation);
        if (!a) continue;
        if (x.type === "COUNT") await setUnits(tx, x.item, a.id, Math.max(0, (await unitsAt(tx, x.item, a.id)) - x.quantity + (x.previous ?? 0)));
        else {
          await addUnits(tx, x.item, a, x.quantity - x.alreadyLeft);
          if (x.alreadyLeft) await returnLeftBoxes(tx, x.item, a.name, x.alreadyLeft);
        }
      }
      for (const x of moves) {
        const b = x.type === "COUNT" ? null : await place(x.toLocation);
        if (b) await addUnits(tx, x.item, b, -x.quantity);
      }
      const company = moves.some((x) => x.stockChange) ? await canonicalAccount(tx, "COMPANY", "Vervliet Enterprises") : null;
      for (const x of moves) {
        if (!company || !x.stockChange) continue;
        const have = await lockedQuantity(tx, x.item, company.id);
        const change = Math.max(-have, -x.stockChange);
        if (change === 0) continue;
        await moveCompanyStock(tx, {
          productVariantId: x.item,
          companyId: company.id,
          change,
          userId: params.actorId,
          actorName: params.actorName,
          reason: x.type === "ARRIVED" ? "Undone: scanned as arrived" : "Undone: scanned as sold directly",
          arrived: x.type === "ARRIVED",
        });
      }
      if (m.groupId) await reversePushes(tx, m.groupId);
      await tx.placementMove.updateMany({ where: { id: { in: moves.map((x) => x.id) } }, data: { undoneAt: new Date() } });
    },
    { timeout: 60_000, maxWait: 20_000 }
  );
  afterStock([]);
}
