import { prisma, pool } from "@/lib/prisma";
import { catawikiSelection, selectForCatawiki, setCatawikiQuantity } from "@/services/catawiki/selection";

const SET = "88872";
const actorName = "Selection Test";

describe("Catawiki selection", () => {
  let item: string;
  let balance: string;

  async function clean() {
    await prisma.inventoryBalance.deleteMany({ where: { productVariant: { product: { setNumber: SET } } } });
    await prisma.productVariant.deleteMany({ where: { product: { setNumber: SET } } });
    await prisma.product.deleteMany({ where: { setNumber: SET } });
  }
  const mine = async () => (await catawikiSelection()).filter((p) => p.productVariantId === item);
  const stock = async () => (await prisma.inventoryBalance.findUniqueOrThrow({ where: { id: balance } })).quantity;

  beforeEach(async () => {
    await clean();
    const account = await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "COMPANY" } });
    const product = await prisma.product.create({
      data: { setNumber: SET, name: "Auction set", theme: "Test", variants: { create: { sku: `${SET}-NEW` } } },
      include: { variants: true },
    });
    item = product.variants[0].id;
    balance = (await prisma.inventoryBalance.create({ data: { productVariantId: item, inventoryAccountId: account.id, quantity: 3, averageCost: 10 } })).id;
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  it("keeps a picked set until it is removed, and never changes stock", async () => {
    await selectForCatawiki({ productVariantId: item, selected: true, actorName });
    await setCatawikiQuantity(item, 2);
    await selectForCatawiki({ productVariantId: item, selected: true, actorName: "Someone else" });
    expect(await mine()).toEqual([expect.objectContaining({ setNumber: SET, quantity: 2, stock: 3, addedBy: actorName })]);
    await selectForCatawiki({ productVariantId: item, selected: false, actorName });
    expect(await mine()).toEqual([]);
    expect(await stock()).toBe(3);
  });

  it("refuses more than there is", async () => {
    await expect(setCatawikiQuantity(item, 1)).rejects.toThrow("no longer in the selection");
    await selectForCatawiki({ productVariantId: item, selected: true, actorName });
    await expect(setCatawikiQuantity(item, 4)).rejects.toThrow("Only 3 in stock");
    for (const n of [0, 1.5, NaN]) await expect(setCatawikiQuantity(item, n)).rejects.toThrow("whole number");
    await selectForCatawiki({ productVariantId: item, selected: false, actorName });
    await prisma.inventoryBalance.update({ where: { id: balance }, data: { quantity: 0 } });
    await expect(selectForCatawiki({ productVariantId: item, selected: true, actorName })).rejects.toThrow("not in stock");
  });
});
