/**
 * Data behind the 3D house (public/stock3d). It shows and changes the tool's own placements:
 * which box is where. Stock totals never change here; they come from the Google Sheet and the shops.
 */
import { ActorType, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DomainError } from "@/lib/domainError";
import { plainCode } from "@/lib/scanCode";
import {
  Actor,
  changePlacement,
  linkBarcode,
  lockItem,
  logMove,
  moveStock,
  putAway,
  refreshMainLocation,
  takeOut,
} from "@/services/locationService";

type Tx = Prisma.TransactionClient;

const PLAN_ID = "default";
const MOVES_SHOWN = 200;
const MAX_UNITS = 99_999;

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
export async function getHouseCatalog() {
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
        d: s ? (s.quantity > 0 ? 1 : 0) : null,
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
  const [products, shop] = await Promise.all([
    db.product.findMany({
      where: { ean: { not: null } },
      select: { ean: true, variants: { where: { status: "ACTIVE" }, select: { id: true, sku: true, condition: true, balances: { select: { quantity: true } } } } },
    }),
    db.shopifyStoreVariant.findMany({
      where: { barcode: { not: null }, productVariantId: { not: null } },
      select: { barcode: true, productVariantId: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const map: Record<string, string> = {};
  const add = (raw: string, id: string) => {
    const code = plainCode(raw);
    if (!code) return;
    map[code] = id;
    if (/^0\d{12}$/.test(code)) map[code.slice(1)] = id; // The same code read as UPC-A
  };
  for (const s of shop) add(s.barcode!, s.productVariantId!);
  for (const p of products) {
    const v = preferred(p.variants.map((x) => ({ ...x, onHand: x.balances.reduce((n, b) => n + b.quantity, 0) })));
    if (v) add(p.ean!, v.id);
  }
  return map;
}

/** Everything that changes while people work. */
export async function getHouseState() {
  const [placements, unknown, locations, balances, moves, plan, codes] = await Promise.all([
    prisma.stockPlacement.findMany({ select: { productVariantId: true, quantity: true, location: { select: { name: true } } } }),
    prisma.unknownBoxCount.findMany({ include: { location: { select: { name: true } } } }),
    prisma.stockLocation.findMany({ select: { name: true, notes: true, maxUnits: true, verified: true, countedAt: true } }),
    prisma.inventoryBalance.groupBy({ by: ["productVariantId"], _sum: { quantity: true } }),
    prisma.placementMove.findMany({ orderBy: { createdAt: "desc" }, take: MOVES_SHOWN }),
    prisma.housePlan.findUnique({ where: { id: PLAN_ID }, select: { countStartedAt: true } }),
    barcodeMap(prisma),
  ]);
  return {
    stock: [
      ...placements.map((p) => [p.location.name, p.productVariantId, p.quantity] as const),
      ...unknown.map((u) => [u.location.name, `e${u.barcode}`, u.quantity] as const),
    ],
    onHand: Object.fromEntries(balances.filter((b) => (b._sum.quantity ?? 0) > 0).map((b) => [b.productVariantId, b._sum.quantity])),
    places: Object.fromEntries(
      locations.map((l) => [l.name, { cap: l.maxUnits, nota: l.notes ?? "", ver: l.verified, inv: l.countedAt?.getTime() ?? 0 }])
    ),
    codes,
    countStartedAt: plan?.countStartedAt?.getTime() ?? 0,
    moves: moves.map((m) => ({
      id: m.id,
      tp: m.type,
      p: m.item,
      a: m.fromLocation ?? "",
      b: m.toLocation ?? "",
      n: m.quantity,
      an: m.previous,
      u: m.actorId,
      un: m.actorName,
      at: m.createdAt.getTime(),
      x: m.undoneAt !== null,
    })),
  };
}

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

/** Store (only `to`), take out (only `from`) or move (both). */
export async function moveBoxes(params: Actor & { item: string; from: string | null; to: string | null; quantity: number }) {
  const { item, from, to, actorId, actorName } = params;
  const quantity = checkUnits(params.quantity, 1);
  const a = from ? await locationByName(prisma, from) : null;
  const b = to ? await locationByName(prisma, to) : null;
  if (!a && !b) throw new DomainError("VALIDATION_ERROR", "Choose a location.");

  if (!unknownBarcode(item)) {
    const base = { actorId, actorName, productVariantId: item, quantity };
    if (a && b) await moveStock({ ...base, fromLocationId: a.id, toLocationId: b.id });
    else if (b) await putAway({ ...base, locationId: b.id });
    else await takeOut({ ...base, locationId: a!.id });
    return;
  }
  if (a && b && a.id === b.id) throw new DomainError("VALIDATION_ERROR", "It is already at that location.");
  await prisma.$transaction(async (tx) => {
    await lockCounts(tx);
    const units = async (locationId: string) =>
      (await tx.unknownBoxCount.findUnique({ where: { barcode_locationId: { barcode: unknownBarcode(item)!, locationId } } }))?.quantity ?? 0;
    if (a) {
      const left = (await units(a.id)) - quantity;
      if (left < 0) throw new DomainError("NONE_LEFT", `Not enough boxes at ${a.name}.`);
      await setUnits(tx, item, a.id, left);
    }
    if (b) await setUnits(tx, item, b.id, (await units(b.id)) + quantity);
    await logMove(tx, params, { type: a && b ? "MOVE" : b ? "STORE" : "TAKE_OUT", item, from: a?.name, to: b?.name, quantity });
  });
}

/** Counts are written one after another, so two devices cannot mix their results. */
const lockCounts = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stock-count'))`;

/**
 * What was counted replaces what was registered, also when the stock says there are fewer boxes: the
 * difference then shows on the Locations page. With `whole`, everything not in the list is gone.
 */
export async function countPlace(params: Actor & { location: string; items: [string, number][]; whole: boolean }) {
  if (!Array.isArray(params.items) || params.items.length > 2000) throw new DomainError("VALIDATION_ERROR", "Invalid count.");
  await prisma.$transaction(
    async (tx) => {
      await lockCounts(tx);
      const loc = await locationByName(tx, params.location);
      const codes = await barcodeMap(tx);
      const target = new Map<string, number>();
      for (const [raw, n] of params.items) {
        if (typeof raw !== "string") throw new DomainError("VALIDATION_ERROR", "Invalid count.");
        const barcode = unknownBarcode(raw);
        const item = (barcode && codes[barcode]) || raw;
        target.set(item, (target.get(item) ?? 0) + checkUnits(n, 0));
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
        if (previous !== quantity) await logMove(tx, params, { type: "COUNT", item, from: loc.name, to: loc.name, quantity, previous });
      }
      if (params.whole) await tx.stockLocation.update({ where: { id: loc.id }, data: { countedAt: new Date() } });
    },
    { timeout: 30_000 }
  );
}

/** Links a barcode to a set; boxes already counted under that barcode become boxes of that set. */
export async function identifyBarcode(params: Actor & { barcode: string; item: string }) {
  const v = await prisma.productVariant.findUnique({ where: { id: params.item }, include: { product: true } });
  if (!v) throw new DomainError("NOT_FOUND", "Item not found.");
  await linkBarcode({ actorId: params.actorId, actorName: params.actorName, code: params.barcode, setNumber: v.product.setNumber });
  await prisma.$transaction(async (tx) => {
    await lockCounts(tx);
    for (const c of await tx.unknownBoxCount.findMany({ where: { barcode: params.barcode } })) {
      const item = await lockItem(tx, v.id);
      await changePlacement(tx, item, c.locationId, c.quantity);
      await tx.unknownBoxCount.delete({ where: { id: c.id } });
    }
    // History written before the code was known now shows the set too.
    await tx.placementMove.updateMany({ where: { item: `e${params.barcode}` }, data: { item: v.id } });
    await refreshMainLocation(tx, v.id);
  });
}

export async function unlinkBarcode(params: Actor & { barcode: string }) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.product.updateMany({ where: { ean: { in: [params.barcode, `0${params.barcode}`] } }, data: { ean: null } });
    if (count === 0) throw new DomainError("SHOP_BARCODE", "This barcode comes from Shopify. Change it there.");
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

/** A set the tool does not know yet. It has no stock until it is received or in the Google Sheet. */
export async function createItem(params: Actor & { name: string; setNumber: string }) {
  const setNumber = plainCode(String(params.setNumber ?? ""));
  const name = String(params.name ?? "").trim().slice(0, 120);
  if (!/^[0-9A-Z-]{1,20}$/.test(setNumber)) throw new DomainError("SET_NUMBER", "Enter the set number.");
  if (!name) throw new DomainError("VALIDATION_ERROR", "Enter a name.");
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

export async function undoMove(params: Actor & { id: string }) {
  await prisma.$transaction(async (tx) => {
    await lockCounts(tx);
    const m = await tx.placementMove.findUnique({ where: { id: params.id } });
    if (!m || m.undoneAt || m.type === "LEFT") throw new DomainError("NOT_FOUND", "This cannot be undone.");
    const units = async (name: string) => {
      const loc = await locationByName(tx, name);
      const barcode = unknownBarcode(m.item);
      const n = barcode
        ? (await tx.unknownBoxCount.findUnique({ where: { barcode_locationId: { barcode, locationId: loc.id } } }))?.quantity
        : (await lockItem(tx, m.item)).places.find((p) => p.locationId === loc.id)?.quantity;
      return { loc, n: n ?? 0 };
    };
    if (m.type === "COUNT") {
      const { loc, n } = await units(m.fromLocation!);
      await setUnits(tx, m.item, loc.id, Math.max(0, n - m.quantity + (m.previous ?? 0)));
    } else {
      if (m.toLocation) {
        const { loc, n } = await units(m.toLocation);
        if (n < m.quantity) throw new DomainError("NONE_LEFT", `Not enough boxes at ${loc.name}.`);
        await setUnits(tx, m.item, loc.id, n - m.quantity);
      }
      if (m.fromLocation) {
        const { loc, n } = await units(m.fromLocation);
        await setUnits(tx, m.item, loc.id, n + m.quantity);
      }
    }
    await tx.placementMove.update({ where: { id: m.id }, data: { undoneAt: new Date() } });
  });
}
