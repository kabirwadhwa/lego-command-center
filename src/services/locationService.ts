import { prisma } from "@/lib/prisma";
import { ActorType, Prisma } from "@prisma/client";
import { DomainError } from "@/lib/domainError";
import { addBarcode, boxCode, productOfBarcode } from "@/services/barcodeService";
import { normalizeScanCode, plainCode } from "@/lib/scanCode";

type Tx = Prisma.TransactionClient;

export interface Actor {
  actorId: string;
  actorName: string;
}

interface LocationRef {
  id: string;
  name: string;
}

export interface ScannedItem {
  id: string;
  sku: string;
  setNumber: string;
  name: string;
  condition: string;
  onHand: number;
  /** Units on hand without a location yet. */
  unplaced: number;
  places: { locationId: string; name: string; quantity: number }[];
}

export type ScanLookup =
  | { type: "LOCATION"; location: { id: string; name: string; description: string | null } }
  | { type: "ITEM"; items: ScannedItem[] }
  | { type: "UNKNOWN"; code: string };

const itemInclude = {
  product: true,
  balances: { select: { quantity: true } },
  placements: { include: { location: true }, orderBy: { quantity: "desc" as const } },
} satisfies Prisma.ProductVariantInclude;

type VariantWithStock = Prisma.ProductVariantGetPayload<{ include: typeof itemInclude }>;

export function toScannedItem(v: VariantWithStock): ScannedItem {
  const onHand = v.balances.reduce((n, b) => n + b.quantity, 0);
  const placed = v.placements.reduce((n, p) => n + p.quantity, 0);
  return {
    id: v.id,
    sku: v.sku,
    setNumber: v.product.setNumber,
    name: v.product.name,
    condition: v.condition,
    onHand,
    unplaced: Math.max(0, onHand - placed),
    places: v.placements.map((p) => ({ locationId: p.locationId, name: p.location.name, quantity: p.quantity })),
  };
}

/** Tells whether a scanned code is a location label or a product (EAN, SKU or set number). */
export async function lookupScan(raw: string): Promise<ScanLookup> {
  const code = normalizeScanCode(raw);
  if (!code) return { type: "UNKNOWN", code };

  const candidates = new Set([code, plainCode(raw)]);
  const locations = await prisma.stockLocation.findMany({ select: { id: true, name: true, description: true } });
  const location = locations.find((l) => candidates.has(plainCode(l.name)));
  if (location) return { type: "LOCATION", location };

  const variants = await prisma.productVariant.findMany({
    where: {
      status: "ACTIVE",
      OR: [
        { sku: { equals: code, mode: "insensitive" } },
        { product: { ean: code } },
        { product: { barcodes: { some: { code: boxCode(code) } } } },
        { product: { setNumber: { equals: code, mode: "insensitive" } } },
      ],
    },
    include: itemInclude,
    orderBy: { sku: "asc" },
  });
  if (variants.length === 0) return { type: "UNKNOWN", code };
  return { type: "ITEM", items: variants.map(toScannedItem) };
}

// ---------- Placement primitives (run inside a transaction) ----------

/** Locks the item and returns its stock and placements. Every placement change starts here. */
export async function lockItem(tx: Tx, productVariantId: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "ProductVariant" WHERE "id" = ${productVariantId} FOR NO KEY UPDATE
  `;
  if (locked.length === 0) throw new DomainError("NOT_FOUND", "Item not found.");
  const v = await tx.productVariant.findUniqueOrThrow({ where: { id: productVariantId }, include: itemInclude });
  return toScannedItem(v);
}

export async function changePlacement(tx: Tx, item: ScannedItem, locationId: string, delta: number) {
  const current = item.places.find((p) => p.locationId === locationId)?.quantity ?? 0;
  const quantity = current + delta;
  const where = { productVariantId_locationId: { productVariantId: item.id, locationId } };
  if (quantity > 0) {
    await tx.stockPlacement.upsert({ where, update: { quantity }, create: { productVariantId: item.id, locationId, quantity } });
  } else if (current > 0) {
    await tx.stockPlacement.delete({ where });
  }
}

export type MoveType = "STORE" | "ARRIVED" | "TAKE_OUT" | "SALE" | "MOVE" | "SWAP" | "COUNT" | "RESERVE" | "CANCEL" | "LEFT";

/** History shown in the 3D house. */
export async function logMove(
  tx: Tx,
  actor: Actor,
  move: {
    type: MoveType;
    item: string;
    from?: string;
    to?: string;
    quantity: number;
    previous?: number;
    groupId?: string;
    reference?: string;
    alreadyLeft?: number;
    channel?: string;
    stockChange?: number;
    personId?: number;
    personName?: string;
  }
) {
  const { from, to, ...rest } = move;
  await tx.placementMove.create({
    data: { ...rest, fromLocation: from, toLocation: to, actorId: actor.actorId, actorName: actor.actorName },
  });
}

/** Keeps ProductVariant.storageLocation equal to the location holding the most units. */
export async function refreshMainLocation(tx: Tx, productVariantId: string) {
  const top = await tx.stockPlacement.findFirst({
    where: { productVariantId },
    include: { location: true },
    orderBy: [{ quantity: "desc" }, { location: { name: "asc" } }],
  });
  return tx.productVariant.update({ where: { id: productVariantId }, data: { storageLocation: top?.location.name ?? null } });
}

/**
 * After stock went down (sale, write-off, sheet sync): removes units from their location when it is
 * certain which one they left. With several locations it stays as is and shows up under "Needs a check".
 * `change` holds the stock change per item. No more units than that leave a place, so a count that
 * found more boxes than the stock says is not lost at the next sale.
 */
export async function settlePlacements(tx: Tx, productVariantIds: string[], change?: Map<string, number>) {
  const system = { actorId: "SYSTEM", actorName: "Stock update" };
  const rows = await tx.stockPlacement.findMany({
    where: { productVariantId: { in: [...new Set(productVariantIds)] } },
    select: { productVariantId: true },
    distinct: ["productVariantId"],
    orderBy: { productVariantId: "asc" },
  });
  for (const { productVariantId } of rows) {
    const gone = change ? -(change.get(productVariantId) ?? 0) : Infinity;
    if (gone <= 0) continue;
    const item = await lockItem(tx, productVariantId);
    const placed = item.places.reduce((n, p) => n + p.quantity, 0);
    if (placed <= item.onHand) continue;
    // Nothing left according to the stock. Boxes a person counted are really there, so those stay, except the ones sold now.
    const counted = placed > gone && (await tx.stockLocation.count({ where: { id: { in: item.places.map((p) => p.locationId) }, countedAt: { not: null } } })) > 0;
    if (item.onHand <= 0 && !counted) {
      await tx.stockPlacement.deleteMany({ where: { productVariantId } });
      for (const p of item.places) await logMove(tx, system, { type: "LEFT", item: productVariantId, from: p.name, quantity: p.quantity });
    } else if (item.places.length === 1) {
      const quantity = Math.min(placed - Math.max(0, item.onHand), gone);
      await changePlacement(tx, item, item.places[0].locationId, -quantity);
      await logMove(tx, system, { type: "LEFT", item: productVariantId, from: item.places[0].name, quantity });
    } else continue;
    await refreshMainLocation(tx, productVariantId);
  }
}

/** Puts freshly received units at a location (never more than what has no location yet). */
export async function placeReceivedUnits(tx: Tx, actor: Actor, productVariantId: string, location: LocationRef, quantity: number) {
  const item = await lockItem(tx, productVariantId);
  const units = Math.min(quantity, item.unplaced);
  await changePlacement(tx, item, location.id, units);
  if (units > 0) await logMove(tx, actor, { type: "STORE", item: productVariantId, to: location.name, quantity: units });
  await refreshMainLocation(tx, productVariantId);
}

/** All units on hand are at `location`; null clears the location. Without stock only the label is kept. */
export async function assignAllToLocation(tx: Tx, productVariantId: string, location: LocationRef | null) {
  const item = await lockItem(tx, productVariantId);
  await tx.stockPlacement.deleteMany({ where: { productVariantId } });
  if (location && item.onHand > 0) {
    await tx.stockPlacement.create({ data: { productVariantId, locationId: location.id, quantity: item.onHand } });
  }
  return tx.productVariant.update({ where: { id: productVariantId }, data: { storageLocation: location?.name ?? null } });
}

// ---------- Scan operations ----------

function checkQuantity(quantity: number) {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new DomainError("VALIDATION_ERROR", "Quantity must be a positive whole number.");
  }
}

async function getLocation(tx: Tx, id: string) {
  const loc = await tx.stockLocation.findUnique({ where: { id } });
  if (!loc) throw new DomainError("NOT_FOUND", "Location not found.");
  return loc;
}

const describePlaces = (item: ScannedItem) => item.places.map((p) => `${p.name} ×${p.quantity}`).join(", ");

async function finish(tx: Tx, actor: Actor, item: ScannedItem, action: string, details: string): Promise<ScannedItem> {
  await refreshMainLocation(tx, item.id);
  await tx.auditLog.create({
    data: { actorType: ActorType.USER, actorId: actor.actorId, actorName: actor.actorName, action, details },
  });
  const v = await tx.productVariant.findUniqueOrThrow({ where: { id: item.id }, include: itemInclude });
  return toScannedItem(v);
}

/** Boxes without a location go to a location. Stock totals do not change. */
export async function putAway(params: Actor & { productVariantId: string; locationId: string; quantity: number }) {
  checkQuantity(params.quantity);
  return prisma.$transaction(async (tx) => {
    const item = await lockItem(tx, params.productVariantId);
    const loc = await getLocation(tx, params.locationId);
    if (item.onHand <= 0) {
      throw new DomainError("NO_UNPLACED_STOCK", `${item.name} has 0 in stock. Receive it first, then put it away.`);
    }
    if (item.unplaced === 0) {
      throw new DomainError(
        "NO_UNPLACED_STOCK",
        `All ${item.onHand} of ${item.name} already have a place (${describePlaces(item)}). Use Move, or correct the stock if you have more.`
      );
    }
    if (params.quantity > item.unplaced) {
      throw new DomainError("NO_UNPLACED_STOCK", `Only ${item.unplaced} of ${item.name} still need a place.`);
    }
    await changePlacement(tx, item, loc.id, params.quantity);
    await logMove(tx, params, { type: "STORE", item: item.id, to: loc.name, quantity: params.quantity });
    return finish(tx, params, item, "PUT_AWAY", `Put ${params.quantity} x ${item.sku} at ${loc.name}.`);
  });
}

/** Boxes go from one location to another. Stock totals do not change. */
export async function moveStock(
  params: Actor & { productVariantId: string; fromLocationId: string; toLocationId: string; quantity: number }
) {
  checkQuantity(params.quantity);
  if (params.fromLocationId === params.toLocationId) {
    throw new DomainError("VALIDATION_ERROR", "It is already at that location.");
  }
  return prisma.$transaction(async (tx) => {
    const item = await lockItem(tx, params.productVariantId);
    const from = await getLocation(tx, params.fromLocationId);
    const to = await getLocation(tx, params.toLocationId);
    const available = item.places.find((p) => p.locationId === from.id)?.quantity ?? 0;
    if (params.quantity > available) {
      throw new DomainError("NONE_LEFT", `Only ${available} of ${item.name} at ${from.name}.`);
    }
    await changePlacement(tx, item, from.id, -params.quantity);
    await changePlacement(tx, item, to.id, params.quantity);
    await logMove(tx, params, { type: "MOVE", item: item.id, from: from.name, to: to.name, quantity: params.quantity });
    return finish(tx, params, item, "MOVE_LOCATION", `Moved ${params.quantity} x ${item.sku} from ${from.name} to ${to.name}.`);
  });
}

/** Boxes leave a location (picked for an order, or scanned there by mistake). Stock totals do not change. */
export async function takeOut(params: Actor & { productVariantId: string; locationId: string; quantity: number }) {
  checkQuantity(params.quantity);
  return prisma.$transaction(async (tx) => {
    const item = await lockItem(tx, params.productVariantId);
    const loc = await getLocation(tx, params.locationId);
    const available = item.places.find((p) => p.locationId === loc.id)?.quantity ?? 0;
    if (params.quantity > available) {
      throw new DomainError("NONE_LEFT", `Only ${available} of ${item.name} at ${loc.name}.`);
    }
    await changePlacement(tx, item, loc.id, -params.quantity);
    await logMove(tx, params, { type: "TAKE_OUT", item: item.id, from: loc.name, quantity: params.quantity });
    return finish(tx, params, item, "TAKE_OUT", `Took ${params.quantity} x ${item.sku} out of ${loc.name}.`);
  });
}

/** Unknown box barcode: remember it as the EAN of a set, so the next scan is recognised. */
export async function linkBarcode(params: Actor & { code: string; setNumber: string; units?: number }) {
  const code = normalizeScanCode(params.code);
  if (!/^[0-9A-Z-]{4,32}$/.test(code)) throw new DomainError("VALIDATION_ERROR", "That does not look like a valid barcode.");
  const setNumber = plainCode(params.setNumber);
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { setNumber: { equals: setNumber, mode: "insensitive" } } });
    if (!product) throw new DomainError("NOT_FOUND", `Set ${setNumber} is not in the inventory.`);
    const clash = await productOfBarcode(tx, code);
    if (clash && clash.id !== product.id) throw new DomainError("VALIDATION_ERROR", `Barcode ${code} already belongs to ${clash.setNumber} ${clash.name}.`);
    if (!clash) await addBarcode(tx, product, code, "SCAN", params.units);
    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "LINK_BARCODE",
        details: `Barcode ${code} linked to set ${product.setNumber}${params.units && params.units > 1 ? `, ${params.units} in a carton` : ""}.`,
      },
    });
    return { code, setNumber: product.setNumber, name: product.name };
  });
}

// ---------- Location master import ----------

const cell = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

export interface LocationMasterRow {
  name: string;
  floor: string | null;
  room: string | null;
  storageType: string | null;
  kind: string | null;
  description: string | null;
  notes: string | null;
}

/** Reads the location master sheet: the header row is the one holding "Location code". */
export function parseLocationMaster(grid: unknown[][]): { rows: LocationMasterRow[]; issues: string[] } {
  const headerIndex = grid.findIndex((r) => r?.some((c) => cell(c).toLowerCase() === "location code"));
  if (headerIndex < 0) throw new DomainError("VALIDATION_ERROR", 'No "Location code" column found. Upload the location master file.');
  const header = [...grid[headerIndex]].map((c) => cell(c).toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const cols = {
    code: col("location code"),
    floor: col("floor"),
    room: col("room"),
    type: col("storage type"),
    status: col("status"),
    barcode: col("barcode value"),
    description: col("description"),
    notes: col("notes"),
  };
  if (cols.floor < 0 || cols.room < 0) {
    throw new DomainError("VALIDATION_ERROR", 'The "Floor" and "Room" columns are missing. Upload the location master, not the scan book.');
  }

  const rows: LocationMasterRow[] = [];
  const issues: string[] = [];
  const seen = new Set<string>();
  grid.slice(headerIndex + 1).forEach((r, i) => {
    const get = (c: number) => (c >= 0 ? cell(r?.[c]) || null : null);
    const name = get(cols.code);
    if (!name) return;
    const line = headerIndex + i + 2;
    if (name.length > 60) return void issues.push(`Row ${line}: code is longer than 60 characters, skipped.`);
    if (seen.has(plainCode(name))) return void issues.push(`Row ${line}: ${name} is listed twice, second one skipped.`);
    const barcode = get(cols.barcode);
    if (barcode && plainCode(barcode) !== plainCode(name)) {
      issues.push(`Row ${line}: barcode ${barcode} differs from code ${name}. The label must hold the code.`);
    }
    seen.add(plainCode(name));
    rows.push({
      name,
      floor: get(cols.floor),
      room: get(cols.room),
      storageType: get(cols.type),
      kind: get(cols.status)?.toUpperCase() ?? null,
      description: get(cols.description),
      notes: get(cols.notes),
    });
  });
  if (rows.length === 0) throw new DomainError("VALIDATION_ERROR", "The file has no location codes.");
  return { rows, issues };
}

/** Adds new locations and refreshes known ones. Locations missing from the file are kept. */
export async function importLocationMaster(params: Actor & { grid: unknown[][] }) {
  const { rows, issues } = parseLocationMaster(params.grid);
  return prisma.$transaction(async (tx) => {
    const existing = new Map((await tx.stockLocation.findMany()).map((l) => [plainCode(l.name), l.id]));
    let created = 0;
    for (const row of rows) {
      const id = existing.get(plainCode(row.name));
      if (id) {
        await tx.stockLocation.update({ where: { id }, data: { ...row, name: undefined } });
      } else {
        await tx.stockLocation.create({ data: row });
        created++;
      }
    }
    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "IMPORT_LOCATIONS",
        details: `Location master imported: ${created} added, ${rows.length - created} updated.`,
      },
    });
    return { created, updated: rows.length - created, issues };
  }, { timeout: 30_000 });
}

// ---------- Overview ----------

export async function getLocationOverview() {
  const [locations, variants] = await Promise.all([
    prisma.stockLocation.findMany({
      include: { placements: { include: { productVariant: { include: { product: true } } }, orderBy: { quantity: "desc" } } },
      orderBy: { name: "asc" },
    }),
    prisma.productVariant.findMany({
      where: { OR: [{ balances: { some: { quantity: { gt: 0 } } } }, { placements: { some: {} } }] },
      include: itemInclude,
      orderBy: { product: { name: "asc" } },
    }),
  ]);
  const items = variants.map(toScannedItem);
  return {
    locations,
    unplaced: items.filter((i) => i.unplaced > 0),
    /** Shelves say more than stock says: something left, but it is not known from where. */
    toCheck: items
      .map((i) => ({ ...i, excess: i.places.reduce((n, p) => n + p.quantity, 0) - i.onHand }))
      .filter((i) => i.excess > 0),
  };
}
