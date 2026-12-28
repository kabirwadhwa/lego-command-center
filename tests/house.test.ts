import { prisma, pool } from "@/lib/prisma";
import { InventoryService } from "@/services/inventoryService";
import { InventoryTransactionType } from "@prisma/client";
import {
  countPlace, createItem, getHouseCatalog, getHouseState, identifyBarcode, importHousePlan, moveBoxes, parseHousePlan, startCount, undoMove, updatePlace,
} from "@/services/houseService";

const actor = { actorId: "SYSTEM", actorName: "House Test" };
const SET = "88871";
const EAN = "5702099988711";
const A = "9-HOUSE-T01";
const B = "9-HOUSE-T02";
const loc = (id: string) => ({ id, f: 0, room: "Test room", tipo: "Rack", est: "Fixed", desc: "Test rack", nota: "", r: [0, 0, 1, 1], ver: 0 });
const floor = { w: [[0, 0, 5, 0, 0.2, "", 1]] };
const plan = { cuerpo: [0, 0, 5, 5], garaje: [-5, 0, 0, 5], pl: [floor, floor, floor], esc: [[1, 0, 0, 1, 1]], loc: [loc(A), loc(B)] };

describe("3D house", () => {
  let item: string;
  let companyId: string;

  async function clean() {
    const variants = await prisma.productVariant.findMany({ where: { product: { setNumber: SET } } });
    const ids = variants.map((v) => v.id);
    await prisma.placementMove.deleteMany({ where: { actorId: { in: ["SYSTEM"] } } });
    await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.inventoryBalance.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: ids } } });
    await prisma.product.deleteMany({ where: { setNumber: SET } });
    await prisma.unknownBoxCount.deleteMany({ where: { location: { name: { in: [A, B] } } } });
    await prisma.stockLocation.deleteMany({ where: { name: { in: [A, B] } } });
    await prisma.housePlan.deleteMany();
  }
  const adjust = (quantityChange: number) =>
    InventoryService.adjustStock({
      ...actor, productVariantId: item, inventoryAccountId: companyId, type: InventoryTransactionType.MANUAL_ADJUSTMENT, quantityChange,
    });
  const placed = async () =>
    Object.fromEntries((await getHouseState()).stock.filter(([l]) => l === A || l === B).map(([l, p, n]) => [`${l} ${p === item ? "set" : p}`, n]));
  const count = (location: string, items: [string, number][], whole = true) => countPlace({ ...actor, location, items, whole });

  beforeEach(async () => {
    await clean();
    companyId = (await prisma.inventoryAccount.findFirstOrThrow({ where: { type: "COMPANY" } })).id;
    expect(await importHousePlan({ ...actor, plan })).toEqual({ locations: 2, created: 2 });
    item = await createItem({ ...actor, name: "House test set", setNumber: SET });
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
    await pool.end();
  });

  test("the plan is checked, and importing it again adds nothing", async () => {
    expect(() => parseHousePlan({ ...plan, loc: [loc(A), loc(A)] })).toThrow(/twice/);
    expect(() => parseHousePlan({ ...plan, loc: [loc("<b>x</b>")] })).toThrow(/not a house plan/);
    expect(() => parseHousePlan(null)).toThrow(/not a house plan/);
    expect(await importHousePlan({ ...actor, plan })).toEqual({ locations: 2, created: 0 });
    const catalog = await getHouseCatalog();
    expect(catalog.plan).toMatchObject({ loc: [{ id: A }, { id: B }] });
    expect(catalog.products.find((p) => p.id === item)).toMatchObject({ set: SET, t: "House test set" });
    expect(await createItem({ ...actor, name: "Again", setNumber: SET })).toBe(item);
  });

  test("store, move, take out and undo change places, never stock", async () => {
    await expect(moveBoxes({ ...actor, item, from: null, to: A, quantity: 1 })).rejects.toMatchObject({ code: "NO_UNPLACED_STOCK" });
    await adjust(3);
    await moveBoxes({ ...actor, item, from: null, to: A, quantity: 3 });
    await moveBoxes({ ...actor, item, from: A, to: B, quantity: 1 });
    await moveBoxes({ ...actor, item, from: A, to: null, quantity: 1 });
    expect(await placed()).toEqual({ [`${A} set`]: 1, [`${B} set`]: 1 });
    const { moves, onHand } = await getHouseState();
    expect(onHand[item]).toBe(3);
    expect(moves.slice(0, 3).map((m) => m.tp)).toEqual(["TAKE_OUT", "MOVE", "STORE"]);
    await undoMove({ ...actor, id: moves[0].id });
    await undoMove({ ...actor, id: moves[1].id });
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    await expect(undoMove({ ...actor, id: moves[1].id })).rejects.toThrow(/cannot be undone/);
  });

  test("a count replaces the place and can be sent twice; other places stay", async () => {
    await adjust(5);
    await count(B, [[item, 1]]);
    await count(A, [[item, 1], [item, 2]]);
    await count(A, [[item, 3]]);
    expect(await placed()).toEqual({ [`${A} set`]: 3, [`${B} set`]: 1 });
    await count(A, []);
    expect(await placed()).toEqual({ [`${B} set`]: 1 });
    const s = await getHouseState();
    expect(s.places[A].inv).toBeGreaterThan(s.countStartedAt);
    await startCount();
    expect((await getHouseState()).countStartedAt).toBeGreaterThan(s.places[A].inv);
    await undoMove({ ...actor, id: s.moves.find((m) => m.tp === "COUNT" && m.a === A)!.id });
    expect(await placed()).toEqual({ [`${A} set`]: 3, [`${B} set`]: 1 });
  });

  test("more boxes than stock: the count is kept, and one sale takes one box", async () => {
    await adjust(3);
    await count(A, [[item, 5]]);
    expect((await getHouseState()).onHand[item]).toBe(3);
    await adjust(-1);
    expect(await placed()).toEqual({ [`${A} set`]: 4 });
    expect((await getHouseState()).moves[0]).toMatchObject({ tp: "LEFT", a: A, n: 1 });
    await adjust(-2); // stock says zero
    expect(await placed()).toEqual({});
  });

  test("unknown barcodes are counted first and identified later", async () => {
    await adjust(4);
    const box = `e${EAN}`;
    await count(A, [[box, 2], [item, 1]]);
    await moveBoxes({ ...actor, item: box, from: A, to: B, quantity: 1 });
    expect(await placed()).toEqual({ [`${A} ${box}`]: 1, [`${A} set`]: 1, [`${B} ${box}`]: 1 });
    await identifyBarcode({ ...actor, barcode: EAN, item });
    expect(await placed()).toEqual({ [`${A} set`]: 2, [`${B} set`]: 1 });
    expect((await getHouseState()).codes[EAN]).toBe(item);
    await count(B, [[box, 2]]); // a device that did not know the code yet
    expect(await placed()).toEqual({ [`${A} set`]: 2, [`${B} set`]: 2 });
  });

  test("two devices counting the same places do not block each other", async () => {
    await adjust(4);
    await Promise.all([count(A, [[item, 2]]), count(B, [[item, 1]]), count(A, [[item, 2]]), count(B, [[item, 1]])]);
    expect(await placed()).toEqual({ [`${A} set`]: 2, [`${B} set`]: 1 });
  });

  test("place settings", async () => {
    await updatePlace({ location: A, cap: 20, nota: " top shelf ", ver: true });
    expect((await getHouseState()).places[A]).toMatchObject({ cap: 20, nota: "top shelf", ver: true });
    await expect(updatePlace({ location: "NOPE", cap: 1, nota: "", ver: false })).rejects.toThrow(/not found/);
    await expect(updatePlace({ location: A, cap: -1, nota: "", ver: false })).rejects.toThrow(/whole number/);
  });
});
