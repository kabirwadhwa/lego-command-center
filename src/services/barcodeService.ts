/**
 * Which set a scanned barcode is. Known codes come from Shopify, from earlier scans and from the
 * catalogue. An unknown LEGO box barcode is looked up once in the BrickEconomy catalogue and then
 * remembered. The catalogue allows 100 questions a day, so quiet hours are used to learn the
 * barcodes of the sets in stock before anyone scans them.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { plainCode } from "@/lib/scanCode";
import { ApiError, SearchHit, apiKey, baseSetNumber, fetchSetFacts, fetchUsage, searchSets } from "@/services/pricing/setFacts/brickEconomyClient";
import { prismaFactsStore } from "@/services/pricing/setFacts/catalogCache";

type Db = Prisma.TransactionClient | typeof prisma;

const WEEK_MS = 7 * 24 * 3600_000;

/** What is printed under the bars: without scanner prefixes, GS1 wrapping (01/02 + 14 digits) and leading zeros. */
export function boxCode(raw: string): string {
  let code = plainCode(raw).replace(/^\][A-Z]\d/, "");
  const gs1 = code.length >= 16 ? /^0[12](\d{14})/.exec(code) : null;
  if (gs1) code = gs1[1];
  return code.replace(/^0(?=\d{13}$)/, "").replace(/^0(?=\d{12}$)/, "");
}

/** A manufacturer's barcode (EAN-13 or UPC-A) with a correct check digit. */
export function isBoxBarcode(code: string): boolean {
  if (!/^\d{12,13}$/.test(code)) return false;
  const digits = [...code].map(Number).reverse();
  return digits.reduce((sum, d, i) => sum + d * (i % 2 ? 3 : 1), 0) % 10 === 0;
}

const sameCode = (code: string) => (/^\d{12}$/.test(code) ? [code, `0${code}`] : [code]);

/** Product a code was linked to, by a scan or by the catalogue. */
export async function productOfBarcode(db: Db, code: string) {
  return (
    (await db.product.findFirst({ where: { ean: { in: sameCode(code) } } })) ??
    (await db.productBarcode.findUnique({ where: { code: boxCode(code) }, include: { product: true } }))?.product ??
    null
  );
}

/**
 * Remembers a code. The first one is the product's EAN; a box can have more (another country, another
 * print). `units`: a brown carton holds several sets, so its code is never the EAN of one.
 */
export async function addBarcode(db: Db, product: { id: string; ean: string | null }, code: string, source: "SCAN" | "CATALOGUE", units = 1) {
  if (!product.ean && units === 1) await db.product.update({ where: { id: product.id }, data: { ean: code } });
  else if (!product.ean || !sameCode(code).includes(product.ean)) {
    await db.productBarcode.upsert({ where: { code: boxCode(code) }, create: { code: boxCode(code), productId: product.id, source, units }, update: { productId: product.id, source, units } });
  }
}

/** Sets behind a barcode or words. Costs one catalogue question, so the answer is kept for a week. */
export async function searchCatalogue(q: { query?: string; barcode?: string }): Promise<SearchHit[]> {
  const key = `search:${q.barcode ? `ean:${q.barcode}` : (q.query ?? "").toLowerCase()}`;
  const hit = await prisma.catalogCache.findUnique({ where: { key } });
  if (hit && Date.now() - hit.fetchedAt.getTime() < WEEK_MS) return hit.payload as unknown as SearchHit[];
  let sets: SearchHit[];
  try {
    sets = await searchSets({ ...q, limit: 30 });
  } catch (err) {
    if (!(err instanceof ApiError && err.code === "NOT_FOUND")) throw err;
    sets = [];
  }
  const data = { type: "SEARCH", payload: sets as unknown as Prisma.InputJsonValue, fetchedAt: new Date() };
  await prisma.catalogCache.upsert({ where: { key }, create: { key, ...data }, update: data });
  return sets;
}

/** The one set the catalogue has for a box barcode, or null when it has none or several. */
export async function setOfBarcode(code: string): Promise<{ setNumber: string; name: string } | null> {
  if (!isBoxBarcode(code) || !apiKey()) return null;
  const sets = await searchCatalogue({ barcode: code });
  const numbers = new Set(sets.map((s) => baseSetNumber(s.setNumber)));
  if (numbers.size !== 1) return null;
  const setNumber = [...numbers][0];
  return { setNumber, name: sets.find((s) => s.name)?.name ?? `LEGO ${setNumber}` };
}

/** Quiet hours (UTC): the day's leftover questions expire at midnight UTC. */
const LEARN_FROM_HOUR = 21;
/** Left for people who scan: each new box costs one or two questions. */
const KEEP_QUESTIONS = 40;
const SCANNING_MS = 3 * 3600_000;

/** Someone counted or scanned a new box lately, so the day's questions are theirs. */
async function peopleAreScanning(now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - SCANNING_MS);
  return (
    !!(await prisma.placementMove.findFirst({ where: { createdAt: { gte: since }, type: { in: ["COUNT", "ARRIVED"] } }, select: { id: true } })) ||
    !!(await prisma.catalogCache.findFirst({ where: { key: { startsWith: "search:ean:" }, fetchedAt: { gte: since } }, select: { key: true } }))
  );
}

/** Codes the catalogue already told us about, for sets that have no barcode yet. Costs nothing. */
export async function learnFromCache(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "Product" p SET "ean" = c."payload"->>'ean', "updatedAt" = NOW()
    FROM "CatalogCache" c
    WHERE c."key" = p."setNumber" AND p."ean" IS NULL
      AND c."payload"->>'ean' ~ '^[0-9]{12,13}$'
      AND NOT EXISTS (SELECT 1 FROM "Product" o WHERE o."ean" = c."payload"->>'ean')
      AND NOT EXISTS (SELECT 1 FROM "ProductBarcode" b WHERE b."code" = c."payload"->>'ean')
      AND 1 = (SELECT COUNT(*) FROM "Product" q JOIN "CatalogCache" d ON d."key" = q."setNumber" WHERE d."payload"->>'ean' = c."payload"->>'ean')`;
}

/** One stocked set whose barcode is still unknown and that the catalogue was not asked about lately. */
async function nextToLearn(): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ setNumber: string }[]>`
    SELECT p."setNumber" FROM "Product" p
    JOIN "ProductVariant" v ON v."productId" = p."id"
    JOIN "InventoryBalance" b ON b."productVariantId" = v."id" AND b."quantity" > 0
    LEFT JOIN "CatalogCache" c ON c."key" = p."setNumber"
    WHERE p."ean" IS NULL AND p."setNumber" ~ '^[0-9]{4,7}$'
      AND (c."key" IS NULL OR c."fetchedAt" < NOW() - INTERVAL '30 days')
    GROUP BY p."setNumber" ORDER BY SUM(b."quantity") DESC, p."setNumber" LIMIT 1`;
  return rows[0]?.setNumber ?? null;
}

let cacheRead = 0;
let stopUntil = 0;

/** Every minute from the server: in quiet hours it asks for the barcode of one stocked set. */
export async function barcodeTick(now = new Date()): Promise<void> {
  if (now.getTime() - cacheRead > 3600_000) {
    cacheRead = now.getTime();
    await learnFromCache();
  }
  if (!apiKey() || now.getUTCHours() < LEARN_FROM_HOUR || now.getTime() < stopUntil) return;
  if (await peopleAreScanning(now)) return;
  try {
    const setNumber = await nextToLearn();
    if (!setNumber || (await fetchUsage()).remaining <= KEEP_QUESTIONS) {
      stopUntil = now.getTime() + 3600_000;
      return;
    }
    await prismaFactsStore.set(setNumber, await fetchSetFacts(setNumber));
    await learnFromCache();
  } catch (err) {
    stopUntil = now.getTime() + 15 * 60_000;
    console.error("[barcodes]", err instanceof Error ? err.message : err);
  }
}
