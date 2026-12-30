import { prisma, pool } from "@/lib/prisma";
import { InventoryService } from "@/services/inventoryService";
import { InventoryTransactionType } from "@prisma/client";
import {
  cancelReservation, countPlace, createItem, doWork, getHouseCatalog, getHouseState, identifyBarcode, importHousePlan, parseHousePlan, reserveBoxes,
  nameSets, setPerson, setPresence, startCount, undoMove, updatePlace, type WorkLine, type WorkType,
} from "@/services/houseService";
import { clearSetFactsCache } from "@/services/pricing/setFacts/setFactsService";

const actor = { actorId: "SYSTEM", actorName: "House Test" };
const SET = "88871";
const EAN = "5702099988711";
const BADGE = 19;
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
    await prisma.shopifyStockPending.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.inventoryTransaction.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.inventoryBalance.deleteMany({ where: { productVariantId: { in: ids } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: ids } } });
    await prisma.product.deleteMany({ where: { setNumber: SET } });
    await prisma.unknownBoxCount.deleteMany({ where: { location: { name: { in: [A, B] } } } });
    await prisma.stockLocation.deleteMany({ where: { name: { in: [A, B] } } });
    await prisma.housePlan.deleteMany();
    await prisma.housePerson.deleteMany({ where: { id: BADGE } });
  }
  const adjust = (quantityChange: number) =>
    InventoryService.adjustStock({
      ...actor, productVariantId: item, inventoryAccountId: companyId, type: InventoryTransactionType.MANUAL_ADJUSTMENT, quantityChange,
    });
  const placed = async () =>
    Object.fromEntries((await getHouseState()).stock.filter(([l]) => l === A || l === B).map(([l, p, n]) => [`${l} ${p === item ? "set" : p}`, n]));
  let key = 0;
  const work = (type: WorkType, lines: Partial<WorkLine>[], more: object = {}) =>
    doWork({ ...actor, id: `test-key-${++key}-${Date.now()}`, type, lines: lines.map((l) => ({ item, from: null, to: null, quantity: 1, ...l })), ...more });
  const count = (location: string, items: [string, number][], whole = true) => countPlace({ ...actor, location, items, whole });

  beforeEach(async () => {
    await prisma.integrationSync.deleteMany({ where: { id: "stock-pause" } });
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
    await adjust(3);
    await work("STORE", [{ to: A, quantity: 3 }]);
    await work("MOVE", [{ from: A, to: B }]);
    await work("TAKE_OUT", [{ from: A }]);
    expect(await placed()).toEqual({ [`${A} set`]: 1, [`${B} set`]: 1 });
    const { moves, onHand } = await getHouseState();
    expect(onHand[item]).toBe(3);
    expect(moves.slice(0, 3).map((m) => m.tp)).toEqual(["TAKE_OUT", "MOVE", "STORE"]);
    await undoMove({ ...actor, id: moves[0].id });
    await undoMove({ ...actor, id: moves[1].id });
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    await expect(undoMove({ ...actor, id: moves[1].id })).rejects.toThrow(/cannot be undone/);
    await expect(work("MOVE", [{ from: A, to: B, quantity: 9 }])).rejects.toMatchObject({ code: "NONE_LEFT" });
    await expect(work("MOVE", [{ to: B }])).rejects.toThrow(/Choose a location/);
    await expect(work("STORE", [{ to: B, quantity: 0.5 }])).rejects.toThrow(/whole number/);
  });

  test("arrived boxes join the stock, or only get a place when the sheet has them already", async () => {
    await work("ARRIVED", [{ to: A, quantity: 2 }]);
    expect((await getHouseState()).onHand[item]).toBe(2);
    await adjust(1); // the Google Sheet knew about this one
    await work("ARRIVED", [{ to: A }], { inSheet: true });
    const s = await getHouseState();
    expect(s.onHand[item]).toBe(3);
    expect(s.moves[0].tp).toBe("STORE");
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    await undoMove({ ...actor, id: s.moves[1].id });
    expect((await getHouseState()).onHand[item]).toBe(1);
    expect(await placed()).toEqual({ [`${A} set`]: 1 });
  });

  test("a direct sale lowers the stock; an online order does that itself", async () => {
    await adjust(5);
    await work("STORE", [{ to: A, quantity: 4 }]);
    await expect(work("SALE", [{ from: A }])).rejects.toMatchObject({ code: "SALE_CHANNEL" });
    await work("SALE", [{ from: A, quantity: 2 }], { channel: "DIRECT" });
    expect((await getHouseState()).onHand[item]).toBe(3);
    await work("SALE", [{ from: A }], { channel: "CATAWIKI" });
    let s = await getHouseState();
    expect(s.onHand[item]).toBe(3);
    expect(await placed()).toEqual({ [`${A} set`]: 1 });
    await undoMove({ ...actor, id: s.moves.find((m) => m.via === "DIRECT")!.id });
    expect((await getHouseState()).onHand[item]).toBe(5);
    // Sold without naming a place while every box has one: it left that place, and nobody has to pick it
    await work("STORE", [{ to: A, quantity: 2 }]);
    await work("SALE", [{}], { channel: "DIRECT" });
    s = await getHouseState();
    expect(s.onHand[item]).toBe(4);
    expect(await placed()).toEqual({ [`${A} set`]: 4 });
    expect(s.toPick).toEqual([]);
  });

  test("boxes that arrived with an unknown barcode count once the set is known", async () => {
    await work("ARRIVED", [{ item: `e${EAN}`, to: A, quantity: 3 }]);
    expect((await getHouseState()).onHand[item]).toBeUndefined();
    await identifyBarcode({ ...actor, barcode: EAN, item });
    const s = await getHouseState();
    expect(s.onHand[item]).toBe(3);
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    await undoMove({ ...actor, id: s.moves[0].id });
    expect((await getHouseState()).onHand[item]).toBeUndefined();
  });

  test("a repeated request counts once", async () => {
    const id = `test-same-${Date.now()}`;
    await work("ARRIVED", [{ to: A, quantity: 2 }], { id });
    await work("ARRIVED", [{ to: A, quantity: 2 }], { id });
    expect(await placed()).toEqual({ [`${A} set`]: 2 });
  });

  test("a sale takes one box, whether the shop order or the scan comes first", async () => {
    await adjust(5);
    await work("STORE", [{ to: A, quantity: 5 }]);
    // Scan first, then the order reaches the stock
    await work("SALE", [{ from: A }], { channel: "SHOPIFY" });
    await adjust(-1);
    expect(await placed()).toEqual({ [`${A} set`]: 4 });
    expect((await getHouseState()).toPick).toEqual([]);
    // Order first: the box is off the place already and is only marked as picked
    await adjust(-1);
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    expect((await getHouseState()).toPick).toEqual([[A, item, 1]]);
    await work("SALE", [{ from: A }], { reference: "#1001", channel: "SHOPIFY" });
    const s = await getHouseState();
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    expect(s.toPick).toEqual([]);
    expect(s.onHand[item]).toBe(3);
    expect(s.moves[0]).toMatchObject({ tp: "SALE", ref: "#1001" });
    await undoMove({ ...actor, id: s.moves[0].id });
    expect(await placed()).toEqual({ [`${A} set`]: 3 });
    expect((await getHouseState()).toPick).toEqual([[A, item, 1]]);
  });

  test("swap two places, also when both hold the same set; undo puts everything back", async () => {
    const box = `e${EAN}`;
    await adjust(3);
    await count(A, [[item, 2], [box, 4]]);
    await count(B, [[item, 1]]);
    await work("SWAP", [{ from: A, to: B, quantity: 2 }, { item: box, from: A, to: B, quantity: 4 }, { from: B, to: A }]);
    expect(await placed()).toEqual({ [`${A} set`]: 1, [`${B} set`]: 2, [`${B} ${box}`]: 4 });
    const move = (await getHouseState()).moves.find((m) => m.tp === "SWAP")!;
    await undoMove({ ...actor, id: move.id });
    expect(await placed()).toEqual({ [`${A} set`]: 2, [`${A} ${box}`]: 4, [`${B} set`]: 1 });
    // One line that cannot be done: nothing is done
    await expect(work("SWAP", [{ from: A, to: B }, { from: B, to: A, quantity: 50 }])).rejects.toMatchObject({ code: "NONE_LEFT" });
    expect(await placed()).toEqual({ [`${A} set`]: 2, [`${A} ${box}`]: 4, [`${B} set`]: 1 });
  });

  test("reservations are handed over in parts or cancelled", async () => {
    await adjust(4);
    await work("STORE", [{ to: A, quantity: 4 }]);
    const mine = async () => (await getHouseState()).reservations.filter((r) => r.p === item);
    await expect(reserveBoxes({ ...actor, id: "test-res-0", items: [[item, 1]], reference: " " })).rejects.toThrow(/order number/);
    await reserveBoxes({ ...actor, id: `test-res-${Date.now()}`, items: [[item, 3]], reference: "#1002" });
    const [r] = await mine();
    expect(r).toMatchObject({ n: 3, ref: "#1002" });
    await work("SALE", [{ from: A, quantity: 2 }], { channel: "BOL", reservation: r.id, reference: r.ref });
    expect(await mine()).toMatchObject([{ n: 1 }]);
    await cancelReservation({ ...actor, id: r.id });
    await cancelReservation({ ...actor, id: r.id });
    expect(await mine()).toEqual([]);
    expect((await getHouseState()).onHand[item]).toBe(4);
  });

  test("the badge says who did it and where they are", async () => {
    await setPerson({ id: BADGE, name: "Tester" });
    await expect(setPerson({ id: 21, name: "Nobody" })).rejects.toThrow(/badge/);
    await adjust(1);
    await work("STORE", [{ to: A }], { person: BADGE });
    await countPlace({ ...actor, person: BADGE, location: B, items: [], whole: true });
    let s = await getHouseState();
    expect(s.moves[0]).toMatchObject({ q: BADGE, qn: "Tester" });
    expect(s.places[B].qn).toBe("Tester");
    expect(s.people[BADGE]).toMatchObject({ n: "Tester", l: B });
    await setPresence({ id: BADGE, working: false });
    expect((await getHouseState()).people[BADGE].at).toBe(0);
    await setPerson({ id: BADGE, name: "" });
    s = await getHouseState();
    expect(s.people[BADGE]).toBeUndefined();
    expect(s.moves[0].qn).toBe("Tester");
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
    await adjust(-2); // stock says zero, but two more boxes were counted
    expect(await placed()).toEqual({ [`${A} set`]: 2 });
    await count(B, [[item, 3]]);
    await adjust(1);
    await adjust(-1); // unknown which place it left: nothing counted is lost
    expect(await placed()).toEqual({ [`${A} set`]: 2, [`${B} set`]: 3 });
  });

  test("a brown carton counts as the sets inside it, also when scanned before its code was known", async () => {
    const box = `e${EAN}`;
    await work("ARRIVED", [{ item: box, to: B, quantity: 1 }]);
    await count(A, [[box, 2], [item, 1]]);
    await identifyBarcode({ ...actor, barcode: EAN, item, units: 3 });
    const s = await getHouseState();
    expect(await placed()).toEqual({ [`${A} set`]: 7, [`${B} set`]: 3 });
    expect([s.onHand[item], s.units[EAN], s.codes[EAN]]).toEqual([3, 3, item]);
    await count(B, [[box, 2]]); // a device that did not know the code yet
    expect((await placed())[`${B} set`]).toBe(6);
    await expect(identifyBarcode({ ...actor, barcode: EAN, item, units: 0 })).rejects.toThrow();
  });

  test("unknown barcodes are counted first and identified later", async () => {
    await adjust(4);
    const box = `e${EAN}`;
    await count(A, [[box, 2], [item, 1]]);
    await work("MOVE", [{ item: box, from: A, to: B }]);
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

  test("a set typed as only its number gets the name from the catalogue", async () => {
    const realFetch = global.fetch;
    const key = process.env.BRICKECONOMY_API_KEY;
    process.env.BRICKECONOMY_API_KEY = "test";
    const productName = async () => (await prisma.product.findUniqueOrThrow({ where: { setNumber: SET } })).name;
    const fresh = async () => {
      clearSetFactsCache();
      await clean();
      await prisma.catalogCache.deleteMany({ where: { key: SET } });
    };
    let calls = 0;
    let limit = false;
    let left = 100;
    global.fetch = (async (url: string) => {
      if (String(url).endsWith("/usage")) return new Response(JSON.stringify({ data: { quota: 100, used: 100 - left, remaining: left } }));
      if (!String(url).includes("brickeconomy.com")) throw new Error(`unexpected ${url}`);
      if (!String(url).includes(`/set/${SET}`)) return new Response(JSON.stringify({ error: "UnknownObject" }), { status: 404 });
      calls++;
      return limit
        ? new Response(JSON.stringify({ error: "QuotaExceededError" }), { status: 429 })
        : new Response(JSON.stringify({ data: { set_number: `${SET}-1`, name: "Catalogue name" } }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      for (const typed of [SET, `LEGO ${SET}`]) {
        await fresh();
        await createItem({ ...actor, name: typed, setNumber: SET });
        expect(await productName()).toBe("Catalogue name");
      }
      await fresh();
      calls = 0;
      await createItem({ ...actor, name: `${SET} My own name`, setNumber: SET });
      expect([await productName(), calls]).toEqual([`${SET} My own name`, 0]);

      // The daily limit is reached: the set is added with its number, and named later.
      await fresh();
      await importHousePlan({ ...actor, plan });
      limit = true;
      item = await createItem({ ...actor, name: SET, setNumber: SET });
      expect(await productName()).toBe(SET);
      await adjust(1);
      await count(A, [[item, 1]]);
      const before = await placed();
      expect(before).toEqual({ [`${A} set`]: 1 });
      limit = false;
      const names = (await getHouseState()).names;
      expect((await getHouseCatalog()).names).toBe(names);
      await nameSets();
      expect((await getHouseState()).names).not.toBe(names); // open pages read the new name by themselves
      expect(await productName()).toBe("Catalogue name");
      expect(await placed()).toEqual(before);

      // From the Google Sheet without a name: looked up too, but never with the lookups kept for scanning.
      clearSetFactsCache();
      await prisma.catalogCache.deleteMany({ where: { key: SET } });
      await prisma.product.update({ where: { setNumber: SET }, data: { name: `LEGO ${SET}` } });
      left = 40;
      await nameSets();
      expect(await productName()).toBe(`LEGO ${SET}`);
      left = 41;
      await nameSets();
      expect(await productName()).toBe("Catalogue name");
      expect(await placed()).toEqual(before);
    } finally {
      global.fetch = realFetch;
      if (key === undefined) delete process.env.BRICKECONOMY_API_KEY;
      else process.env.BRICKECONOMY_API_KEY = key;
      await prisma.catalogCache.deleteMany({ where: { key: SET } });
      await prisma.auditLog.deleteMany({ where: { action: "NAME_PRODUCT", details: { contains: SET } } });
    }
  });

  test("place settings", async () => {
    await updatePlace({ location: A, cap: 20, nota: " top shelf ", ver: true });
    expect((await getHouseState()).places[A]).toMatchObject({ cap: 20, nota: "top shelf", ver: true });
    await expect(updatePlace({ location: "NOPE", cap: 1, nota: "", ver: false })).rejects.toThrow(/not found/);
    await expect(updatePlace({ location: A, cap: -1, nota: "", ver: false })).rejects.toThrow(/whole number/);
  });
});
