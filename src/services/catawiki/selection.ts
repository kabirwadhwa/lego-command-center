import prisma from "@/lib/prisma";
import { DomainError } from "@/lib/domainError";

// The sets picked in the inventory to be auctioned on Catawiki. It is only a list: picking a set
// changes no stock. The stock goes down when the sale comes in with the Orders file.

async function stockOf(productVariantId: string): Promise<number> {
  const sum = await prisma.inventoryBalance.aggregate({ where: { productVariantId }, _sum: { quantity: true } });
  return sum._sum.quantity ?? 0;
}

export async function selectForCatawiki(p: { productVariantId: string; selected: boolean; actorName: string }): Promise<void> {
  const { productVariantId } = p;
  if (!p.selected) {
    await prisma.catawikiSelection.deleteMany({ where: { productVariantId } });
    return;
  }
  if ((await stockOf(productVariantId)) < 1) throw new DomainError("OUT_OF_STOCK", "This set is not in stock.");
  await prisma.catawikiSelection.upsert({ where: { productVariantId }, create: { productVariantId, addedBy: p.actorName }, update: {} });
}

export async function setCatawikiQuantity(productVariantId: string, quantity: number): Promise<void> {
  if (!Number.isInteger(quantity) || quantity < 1) throw new DomainError("INVALID_QUANTITY", "Type a whole number of 1 or more.");
  const stock = await stockOf(productVariantId);
  if (quantity > stock) throw new DomainError("NOT_ENOUGH_STOCK", `Only ${stock} in stock.`);
  const { count } = await prisma.catawikiSelection.updateMany({ where: { productVariantId }, data: { quantity } });
  if (!count) throw new DomainError("NOT_SELECTED", "This set is no longer in the selection. Reload the page.");
}

export async function catawikiSelection() {
  const rows = await prisma.catawikiSelection.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      productVariant: {
        include: {
          product: { select: { setNumber: true, name: true, theme: true } },
          balances: { select: { quantity: true } },
          placements: { select: { quantity: true, location: { select: { name: true } } }, orderBy: { quantity: "desc" } },
        },
      },
    },
  });
  return rows.map(({ productVariant: v, ...r }) => ({
    productVariantId: r.productVariantId,
    quantity: r.quantity,
    addedBy: r.addedBy,
    addedAt: r.createdAt.toISOString(),
    setNumber: v.product.setNumber,
    name: v.product.name,
    theme: v.product.theme,
    condition: v.condition.replaceAll("_", " ").toLowerCase(),
    stock: v.balances.reduce((n, b) => n + b.quantity, 0),
    places: v.placements.length ? v.placements.map((x) => `${x.location.name} ×${x.quantity}`) : v.storageLocation ? [v.storageLocation] : [],
  }));
}

export type CatawikiPick = Awaited<ReturnType<typeof catawikiSelection>>[number];
