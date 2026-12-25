import { prisma, pool } from "@/lib/prisma";
import { InventoryService } from "@/services/inventoryService";
import {
  receivePurchaseItem,
  receiveByBarcode,
  linkBarcodeAndReceive,
  createLocation,
  deleteLocation,
  setVariantLocation,
} from "@/services/receivingService";
import { ProductCondition } from "@prisma/client";

const actor = { actorId: "SYSTEM", actorName: "Receiving Test" };
const SET = "88881";
const SKU = "LGO-88881-RCV-TEST";
const EAN = "5702099988810";

describe("Purchases -> Receiving -> Inventory flow", () => {
  let variantId: string;
  let productId: string;
  let companyId: string;
  let personalId: string;

  async function clean() {
    const items = await prisma.purchaseItem.findMany({ where: { productVariantId: variantId } });
    const purchaseIds = [...new Set(items.map((i) => i.purchaseId))];
    await prisma.purchaseItem.deleteMany({ where: { productVariantId: variantId } });
    await prisma.purchase.deleteMany({ where: { id: { in: purchaseIds } } });
    await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: variantId } });
    await prisma.inventoryBalance.deleteMany({ where: { productVariantId: variantId } });
    await prisma.productVariant.update({ where: { id: variantId }, data: { storageLocation: null } });
    await prisma.product.update({ where: { id: productId }, data: { ean: null } });
    await prisma.stockPlacement.deleteMany({ where: { productVariantId: variantId } });
    await prisma.stockLocation.deleteMany({ where: { name: { startsWith: "TEST-LOC" } } });
  }

  const bal = async (accountId: string) =>
    (await prisma.inventoryBalance.findUnique({
      where: { productVariantId_inventoryAccountId: { productVariantId: variantId, inventoryAccountId: accountId } },
    }))?.quantity ?? 0;

  const pendingPurchase = (accountId: string, quantity: number, unitCost = 40) =>
    InventoryService.recordPurchase({
      ...actor,
      supplier: "Test Supplier",
      purchaseDate: new Date(),
      receiveNow: false,
      items: [{ productVariantId: variantId, inventoryAccountId: accountId, quantity, unitCost }],
    });

  beforeAll(async () => {
    const product = await prisma.product.upsert({
      where: { setNumber: SET },
      update: {},
      create: { setNumber: SET, name: "Receiving test set", theme: "Test" },
    });
    productId = product.id;
    const variant = await prisma.productVariant.upsert({
      where: { sku: SKU },
      update: {},
      create: { productId, sku: SKU, condition: ProductCondition.NEW_SEALED },
    });
    variantId = variant.id;
    companyId = (await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "COMPANY" } })).id;
    personalId = (await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "PERSONAL" } })).id;
  });

  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  test("pending purchase does not touch stock", async () => {
    const p = await pendingPurchase(companyId, 3);
    expect(p.status).toBe("PENDING");
    expect(await bal(companyId)).toBe(0);
  });

  test("partial then full receipt updates stock, cost and status", async () => {
    const p = await pendingPurchase(companyId, 3, 40);
    const line = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: p.id } });

    await receivePurchaseItem({ ...actor, purchaseItemId: line.id, quantity: 2, location: "TEST-LOC-A" });
    expect(await bal(companyId)).toBe(2);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PARTIALLY_RECEIVED");
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).storageLocation).toBe("TEST-LOC-A");
    expect(await prisma.stockLocation.findUnique({ where: { name: "TEST-LOC-A" } })).not.toBeNull();

    await receivePurchaseItem({ ...actor, purchaseItemId: line.id });
    expect(await bal(companyId)).toBe(3);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("RECEIVED");
    const b = await prisma.inventoryBalance.findFirstOrThrow({ where: { productVariantId: variantId, inventoryAccountId: companyId } });
    expect(Number(b.averageCost)).toBeCloseTo(40);

    await expect(receivePurchaseItem({ ...actor, purchaseItemId: line.id, quantity: 1 })).rejects.toThrow(/left to receive/);
  });

  test("personal purchases land in personal stock only", async () => {
    const p = await pendingPurchase(personalId, 2);
    const line = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: p.id } });
    await receivePurchaseItem({ ...actor, purchaseItemId: line.id });
    expect(await bal(personalId)).toBe(2);
    expect(await bal(companyId)).toBe(0);
  });

  test("barcode scan receives one unit; unknown code can be linked", async () => {
    await pendingPurchase(companyId, 2);

    expect((await receiveByBarcode({ ...actor, code: EAN })).status).toBe("UNKNOWN_CODE");

    const line = await prisma.purchaseItem.findFirstOrThrow({ where: { productVariantId: variantId } });
    await linkBarcodeAndReceive({ ...actor, code: EAN, purchaseItemId: line.id });
    expect(await bal(companyId)).toBe(1);

    const scan = await receiveByBarcode({ ...actor, code: ` ${EAN}\n` });
    expect(scan.status).toBe("RECEIVED");
    expect(await bal(companyId)).toBe(2);

    expect((await receiveByBarcode({ ...actor, code: SKU.toLowerCase() })).status).toBe("NO_PENDING");
  });

  test("received-now purchases keep the old behaviour", async () => {
    await InventoryService.recordPurchase({
      ...actor,
      supplier: "Direct",
      purchaseDate: new Date(),
      items: [{ productVariantId: variantId, inventoryAccountId: companyId, quantity: 4, unitCost: 10 }],
    });
    expect(await bal(companyId)).toBe(4);
    const line = await prisma.purchaseItem.findFirstOrThrow({ where: { productVariantId: variantId } });
    expect(line.receivedQuantity).toBe(4);
  });

  test("locations: create, assign, refuse delete while in use", async () => {
    const loc = await createLocation("TEST-LOC-B");
    await setVariantLocation({ ...actor, productVariantId: variantId, location: "TEST-LOC-B" });
    await expect(deleteLocation(loc.id)).rejects.toThrow(/still used/);
    await setVariantLocation({ ...actor, productVariantId: variantId, location: null });
    await deleteLocation(loc.id);
    expect(await prisma.stockLocation.findUnique({ where: { id: loc.id } })).toBeNull();
  });
});
