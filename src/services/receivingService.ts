import { prisma } from "@/lib/prisma";
import { ActorType, InventoryBalance, InventoryTransactionType, Prisma } from "@prisma/client";
import { DomainError } from "@/services/inventoryService";
import { normalizeScanCode } from "@/lib/scanCode";
import { assignAllToLocation, placeReceivedUnits } from "@/services/locationService";

type Tx = Prisma.TransactionClient;

interface Actor {
  actorId: string;
  actorName: string;
}

export type ScanResult =
  | { status: "RECEIVED"; purchaseItemId: string; sku: string; productName: string; remaining: number; accountName: string }
  | { status: "NO_PENDING"; code: string; productName: string }
  | { status: "SHEET_MANAGED"; code: string; productName: string }
  | { status: "UNKNOWN_CODE"; code: string };

/**
 * Pending purchase lines (ordered but not yet fully received), oldest purchase first.
 */
export async function getPendingPurchaseItems() {
  const items = await prisma.purchaseItem.findMany({
    where: { purchase: { status: { in: ["PENDING", "PARTIALLY_RECEIVED"] } } },
    include: {
      purchase: true,
      inventoryAccount: true,
      productVariant: { include: { product: true } },
    },
    orderBy: [{ purchase: { purchaseDate: "asc" } }, { id: "asc" }],
  });
  return items.filter((i) => i.receivedQuantity < i.quantity);
}

/**
 * Moves `quantity` units of a purchase line into stock (Purchase -> Received/Inventory).
 * Same accounting rules as intake: row lock on the balance, unknown cost (0) never dilutes average cost,
 * immutable ledger entry, audit log. Company/personal account is the one chosen on the purchase line.
 */
export async function receivePurchaseItem(
  params: Actor & { purchaseItemId: string; quantity?: number; location?: string | null },
  outerTx?: Tx
) {
  const run = async (tx: Tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "PurchaseItem" WHERE id = ${params.purchaseItemId} FOR UPDATE
    `;
    if (locked.length === 0) throw new DomainError("NOT_FOUND", "Purchase line not found.");

    const item = await tx.purchaseItem.findUniqueOrThrow({
      where: { id: params.purchaseItemId },
      include: { purchase: true, inventoryAccount: true, productVariant: { include: { product: true } } },
    });
    if (item.purchase.source === "SHEET") {
      throw new DomainError(
        "VALIDATION_ERROR",
        "This line is mirrored from the Google Sheet: set its status to AVAILABLE in the sheet (LOTS tab) and sync."
      );
    }
    if (item.purchase.status === "CANCELLED") {
      throw new DomainError("VALIDATION_ERROR", "This purchase was cancelled.");
    }

    const remaining = item.quantity - item.receivedQuantity;
    const qty = params.quantity ?? remaining;
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new DomainError("VALIDATION_ERROR", "Quantity to receive must be a positive whole number.");
    }
    if (qty > remaining) {
      throw new DomainError("VALIDATION_ERROR", `Only ${remaining} unit(s) left to receive on this line.`);
    }

    // 1. Balance (row-locked)
    const balances = await tx.$queryRaw<InventoryBalance[]>`
      SELECT * FROM "InventoryBalance"
      WHERE "productVariantId" = ${item.productVariantId} AND "inventoryAccountId" = ${item.inventoryAccountId}
      LIMIT 1 FOR UPDATE
    `;
    const bal = balances[0];
    const unitCost = Number(item.unitCost);
    const knownCost = unitCost > 0;
    const curKnownQty = bal?.knownCostQuantity ?? 0;
    const curKnownTotal = bal ? Number(bal.knownCostTotal) : 0;
    const newKnownQty = knownCost ? curKnownQty + qty : curKnownQty;
    const newKnownTotal = knownCost ? curKnownTotal + qty * unitCost : curKnownTotal;
    const avg = newKnownQty > 0 ? new Prisma.Decimal(newKnownTotal / newKnownQty) : null;

    if (bal) {
      await tx.inventoryBalance.update({
        where: { id: bal.id },
        data: {
          quantity: bal.quantity + qty,
          knownCostQuantity: newKnownQty,
          knownCostTotal: new Prisma.Decimal(newKnownTotal),
          averageCost: avg,
          lastUpdated: new Date(),
        },
      });
    } else {
      await tx.inventoryBalance.create({
        data: {
          productVariantId: item.productVariantId,
          inventoryAccountId: item.inventoryAccountId,
          quantity: qty,
          knownCostQuantity: newKnownQty,
          knownCostTotal: new Prisma.Decimal(newKnownTotal),
          averageCost: avg,
        },
      });
    }

    // 2. Ledger
    await tx.inventoryTransaction.create({
      data: {
        productVariantId: item.productVariantId,
        inventoryAccountId: item.inventoryAccountId,
        type: InventoryTransactionType.PURCHASE,
        quantity: qty,
        unitCost: knownCost ? item.unitCost : null,
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        notes: `Received from purchase (${item.purchase.supplier})`,
      },
    });

    // 3. Purchase line + header status
    const updated = await tx.purchaseItem.update({
      where: { id: item.id },
      data: { receivedQuantity: item.receivedQuantity + qty, lastReceivedAt: new Date() },
    });
    const siblings = await tx.purchaseItem.findMany({ where: { purchaseId: item.purchaseId } });
    const allDone = siblings.every((s) => s.receivedQuantity >= s.quantity);
    await tx.purchase.update({
      where: { id: item.purchaseId },
      data: { status: allDone ? "RECEIVED" : "PARTIALLY_RECEIVED" },
    });

    // 4. Optional location
    const location = params.location?.trim();
    if (location) {
      const loc = await tx.stockLocation.upsert({ where: { name: location }, update: {}, create: { name: location } });
      await placeReceivedUnits(tx, params, item.productVariantId, loc, qty);
    }

    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "RECEIVE_PURCHASE",
        details: `Received ${qty} x ${item.productVariant.sku} into ${item.inventoryAccount.name} from ${item.purchase.supplier}${location ? ` (location: ${location})` : ""}.`,
      },
    });

    return {
      purchaseItemId: item.id,
      sku: item.productVariant.sku,
      productName: item.productVariant.product.name,
      accountName: item.inventoryAccount.name,
      remaining: updated.quantity - updated.receivedQuantity,
    };
  };

  return outerTx ? run(outerTx) : prisma.$transaction(run);
}

/**
 * Barcode flow: a USB scanner types the code + Enter. Matches EAN, SKU or set number,
 * then receives ONE unit on the oldest open purchase line for that product.
 */
export async function receiveByBarcode(params: Actor & { code: string; location?: string | null }): Promise<ScanResult> {
  const code = normalizeScanCode(params.code);
  if (!code) return { status: "UNKNOWN_CODE", code };

  const variants = await prisma.productVariant.findMany({
    where: {
      OR: [
        { sku: { equals: code, mode: "insensitive" } },
        { product: { ean: code } },
        { product: { setNumber: { equals: code, mode: "insensitive" } } },
      ],
    },
    include: { product: true },
  });
  if (variants.length === 0) return { status: "UNKNOWN_CODE", code };

  const open = (await getPendingPurchaseItems()).filter((p) => variants.some((v) => v.id === p.productVariantId));
  const pending = open.find((p) => p.purchase.source !== "SHEET");
  if (!pending) {
    const status = open.length > 0 ? "SHEET_MANAGED" : "NO_PENDING";
    return { status, code, productName: variants[0].product.name };
  }

  const res = await receivePurchaseItem({ ...params, purchaseItemId: pending.id, quantity: 1 });
  return { status: "RECEIVED", ...res };
}

/**
 * Unknown barcode: store it as the product's EAN (so future scans match) and receive one unit.
 */
export async function linkBarcodeAndReceive(
  params: Actor & { code: string; purchaseItemId: string; location?: string | null }
) {
  const code = normalizeScanCode(params.code);
  if (!/^[0-9A-Z-]{4,32}$/.test(code)) throw new DomainError("VALIDATION_ERROR", "That does not look like a valid barcode.");

  return prisma.$transaction(async (tx) => {
    const item = await tx.purchaseItem.findUnique({
      where: { id: params.purchaseItemId },
      include: { productVariant: { include: { product: true } } },
    });
    if (!item) throw new DomainError("NOT_FOUND", "Purchase line not found.");
    const product = item.productVariant.product;
    const clash = await tx.product.findFirst({ where: { ean: code, NOT: { id: product.id } } });
    if (clash) throw new DomainError("VALIDATION_ERROR", `Barcode ${code} already belongs to ${clash.setNumber} ${clash.name}.`);
    if (product.ean && product.ean !== code) {
      throw new DomainError("VALIDATION_ERROR", `${product.setNumber} already has barcode ${product.ean}.`);
    }
    await tx.product.update({ where: { id: product.id }, data: { ean: code } });
    return receivePurchaseItem({ ...params, quantity: 1 }, tx);
  });
}

// ---------- Locations ----------

export async function listLocations() {
  return prisma.stockLocation.findMany({ orderBy: { name: "asc" } });
}

export async function createLocation(name: string, notes?: string) {
  const clean = (name || "").trim();
  if (!clean || clean.length > 60) throw new DomainError("VALIDATION_ERROR", "Location name must be 1-60 characters.");
  return prisma.stockLocation.upsert({ where: { name: clean }, update: { notes: notes?.trim() || undefined }, create: { name: clean, notes: notes?.trim() || null } });
}

export async function deleteLocation(id: string) {
  const loc = await prisma.stockLocation.findUnique({ where: { id } });
  if (!loc) return;
  const inUse = await prisma.productVariant.count({
    where: { OR: [{ storageLocation: loc.name }, { placements: { some: { locationId: loc.id } } }] },
  });
  if (inUse > 0) throw new DomainError("VALIDATION_ERROR", `"${loc.name}" is still used by ${inUse} item(s). Move them first.`);
  const unknown = await prisma.unknownBoxCount.count({ where: { locationId: id } });
  if (unknown > 0) throw new DomainError("VALIDATION_ERROR", `"${loc.name}" still holds counted boxes with an unknown barcode. Identify them first.`);
  await prisma.stockLocation.delete({ where: { id } });
}

/** Manual choice for a whole item: every unit on hand is at this location (or nowhere, when null). */
export async function setVariantLocation(params: Actor & { productVariantId: string; location: string | null }) {
  const location = params.location?.trim() || null;
  return prisma.$transaction(async (tx) => {
    const loc = location
      ? await tx.stockLocation.upsert({ where: { name: location }, update: {}, create: { name: location } })
      : null;
    const v = await assignAllToLocation(tx, params.productVariantId, loc);
    await tx.auditLog.create({
      data: {
        actorType: ActorType.USER,
        actorId: params.actorId,
        actorName: params.actorName,
        action: "SET_LOCATION",
        details: `Location of ${v.sku} set to ${location ?? "(none)"}.`,
      },
    });
    return v;
  });
}
