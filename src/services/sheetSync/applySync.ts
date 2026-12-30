import { createHash, randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { ActorType, InventoryTransactionType, Prisma } from "@prisma/client";
import {
  Grid,
  LotLine,
  SaleLine,
  SyncIssue,
  channelToMarketplace,
  parseEnrichment,
  parseLots,
  parseSales,
} from "./parse";
import { settlePlacements } from "@/services/locationService";
import { rebuildCatawikiSales } from "@/services/catawiki/catawikiSales";
import { updateChannelStock } from "@/services/marketplace/channelStock";
import {
  SHEET_PAUSED,
  StockProblem,
  canonicalAccount,
  carryScanned,
  checkStockDiscrepancies,
  lockStockSources,
  markLiveChange,
  scaleCost,
  stockPausedSince,
} from "@/services/marketplace/shopifyStock";
import { linkSalesToSheet } from "@/services/marketplace/shopifyStoreSync";

export interface SyncSummary {
  source: string;
  startedAt: string;
  durationMs: number;
  lotLines: number;
  lots: number;
  products: number;
  productsCreated: number;
  onHandUnits: number;
  unitsByStatus: Record<string, number>;
  unitsByOwnership: Record<string, number>;
  pendingDeliveryUnits: number;
  remainingComputedLines: number;
  balancesChanged: number;
  unitsAdded: number;
  unitsRemoved: number;
  variantsZeroed: number;
  /** Sets where a newer Shopify change was kept. Missing in summaries from before December 2026. */
  shopifyKept?: number;
  protectedVariants: number;
  locationsSet: number;
  placeholderListingsRemoved: number;
  salesImported: number;
  saleLinesImported: number;
  issueCount: number;
  issues: SyncIssue[];
}

export const sheetSku = (setKey: string) => `LGO-${setKey}-NEW_SEALED`;

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Same content, same fingerprint: lets the automatic sync skip a sheet nobody touched. */
export function sheetHash(input: { lots: Grid; sales?: Grid | null; enrichment?: Grid | null }): string {
  return createHash("sha256").update(JSON.stringify([input.lots, input.sales ?? null, input.enrichment ?? null])).digest("hex");
}

/** Rebuilds the sheet's sales history. Never touches stock: the sheet's lots already net out sales. */
async function replaceSheetSales(
  tx: Prisma.TransactionClient,
  lines: SaleLine[],
  ctx: { lotOwner: Map<string, string>; variantId: (setKey: string) => string; accountFor: (l: { ownership: string }) => string; issues: SyncIssue[] }
): Promise<{ sales: number; lines: number }> {
  const old = await tx.sale.findMany({ where: { externalOrderId: { startsWith: "SHEET:" } }, select: { id: true } });
  const oldIds = old.map((s) => s.id);
  for (const part of chunk(oldIds, 1000)) {
    await tx.saleItem.deleteMany({ where: { saleId: { in: part } } });
    await tx.sale.deleteMany({ where: { id: { in: part } } });
  }
  const groups = new Map<string, SaleLine[]>();
  for (const s of lines) {
    if (!s.setKey) {
      ctx.issues.push({ tab: "SALES", row: s.row, ref: s.saleId, message: "No set number: sale line skipped." });
      continue;
    }
    // One SaleID can hold a whole quarter of marketplace orders: the order number keeps them apart.
    const k = [s.saleId, s.saleDate?.toISOString().slice(0, 10) ?? "nodate", s.channel ?? "", ...(s.orderRef ? [s.orderRef] : [])].join("|");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(s);
  }
  const sales: Prisma.SaleCreateManyInput[] = [];
  const saleItems: Prisma.SaleItemCreateManyInput[] = [];
  for (const [k, ls] of groups) {
    const id = randomUUID();
    const gross = ls.reduce((a, s) => a + s.qty * s.unitPrice, 0);
    const fees = ls.reduce((a, s) => a + s.fees, 0);
    const ship = ls.reduce((a, s) => a + s.shippingCost, 0);
    const net = ls.every((s) => s.netRevenue !== null) ? ls.reduce((a, s) => a + (s.netRevenue ?? 0), 0) : gross - fees - ship;
    sales.push({
      id,
      marketplaceId: channelToMarketplace(ls[0].channel),
      externalOrderId: `SHEET:${k}`,
      saleDate: ls[0].saleDate ?? new Date(),
      status: "COMPLETED",
      grossRevenue: new Prisma.Decimal(gross.toFixed(2)),
      marketplaceFees: new Prisma.Decimal(fees.toFixed(2)),
      shippingCost: new Prisma.Decimal(ship.toFixed(2)),
      netRevenue: new Prisma.Decimal(net.toFixed(2)),
      notes: [`Sheet sale ${ls[0].saleId}`, ls[0].channel, ls[0].orderRef, ls[0].buyer ?? ls[0].notes].filter(Boolean).join(" · "),
    });
    for (const s of ls) {
      const own = (s.lotId && ctx.lotOwner.get(s.lotId)) || "COMPANY";
      saleItems.push({
        saleId: id,
        productVariantId: ctx.variantId(s.setKey!),
        inventoryAccountId: ctx.accountFor({ ownership: own }),
        quantity: s.qty,
        unitSalePrice: new Prisma.Decimal(s.unitPrice.toFixed(2)),
        unitCostAtSale: s.unitCost !== null ? new Prisma.Decimal(s.unitCost.toFixed(2)) : null,
        lineRevenue: new Prisma.Decimal((s.qty * s.unitPrice).toFixed(2)),
      });
    }
  }
  for (const part of chunk(sales, 500)) await tx.sale.createMany({ data: part });
  for (const part of chunk(saleItems, 500)) await tx.saleItem.createMany({ data: part });
  return { sales: sales.length, lines: saleItems.length };
}

/** After the sheet's sales changed: match the channels' own orders to them and settle stock. */
async function relinkChannels(): Promise<void> {
  await rebuildCatawikiSales().catch((err) => console.error("[catawiki] relink after sheet sync failed:", err));
  for (const channel of ["SHOPIFY", "BOL"] as const) {
    await linkSalesToSheet(channel).catch((err) => console.error(`[${channel}] relink after sheet sync failed:`, err));
  }
  await updateChannelStock().catch((err) => console.error("[channel stock] after sheet sync failed:", err));
}

/** A file with only the SALES tab: refreshes the sales history and leaves lots and stock as they are. */
export async function importSheetSales(input: { sales: Grid; source: string; actorId: string; actorName: string }): Promise<{ sales: number; lines: number; issues: SyncIssue[] }> {
  const { lines, issues } = parseSales(input.sales);
  if (lines.length === 0) throw new Error("SALES tab has no usable lines. Nothing was changed.");
  const done = await prisma.$transaction(
    async (tx) => {
      await lockStockSources(tx);
      const company = await canonicalAccount(tx, "COMPANY", "Vervliet Enterprises");
      const personal = await canonicalAccount(tx, "PERSONAL", "Private");
      const keys = [...new Set(lines.map((l) => l.setKey).filter((k): k is string => !!k))];
      const variants = await tx.productVariant.findMany({ where: { sku: { in: keys.map(sheetSku) } }, select: { id: true, sku: true } });
      const bySku = new Map(variants.map((v) => [v.sku, v.id]));
      const unknown = keys.filter((k) => !bySku.has(sheetSku(k)));
      if (unknown.length) throw new Error(`Not in the inventory yet: ${unknown.slice(0, 10).join(", ")}. Import the whole sheet first. Nothing was changed.`);
      const lots = await tx.purchase.findMany({
        where: { source: "SHEET", externalRef: { not: null } },
        select: { externalRef: true, items: { select: { inventoryAccountId: true }, orderBy: { externalRef: "asc" } } },
      });
      const result = await replaceSheetSales(tx, lines, {
        lotOwner: new Map(lots.map((l) => [l.externalRef!, l.items.at(-1)?.inventoryAccountId === personal.id ? "PRIVATE" : "COMPANY"])),
        variantId: (k) => bySku.get(sheetSku(k))!,
        accountFor: (l) => (l.ownership === "PRIVATE" ? personal.id : company.id),
        issues,
      });
      await tx.auditLog.create({
        data: {
          actorType: ActorType.SYSTEM,
          actorId: input.actorId,
          actorName: input.actorName,
          action: "SHEET_SALES_IMPORT",
          details: `Sheet sales only (${input.source}): ${result.sales} sales, ${result.lines} lines. Lots and stock not changed.`,
        },
      });
      return result;
    },
    { timeout: 120_000, maxWait: 20_000 }
  );
  await relinkChannels();
  await markLiveChange();
  return { ...done, issues };
}

/**
 * One-way mirror Google Sheet → tool. Stock per set follows the sheet (LOTS tab), except where Shopify
 * changed after the sheet's number last moved: that change is kept (see shopifyStock.ts).
 * Safe to run repeatedly.
 */
export async function runSheetSync(input: {
  lots: Grid;
  sales?: Grid | null;
  enrichment?: Grid | null;
  source: string;
  zeroMissing: boolean;
  actorId: string;
  actorName: string;
}): Promise<SyncSummary> {
  const started = Date.now();
  const { lines, issues } = parseLots(input.lots);
  if (lines.length === 0) throw new Error("LOTS tab has no usable lines. Nothing was changed.");
  const salesParsed = input.sales ? parseSales(input.sales) : { lines: [], issues: [] };
  issues.push(...salesParsed.issues);
  const enrichment = new Map(parseEnrichment(input.enrichment ?? []).map((e) => [e.setKey, e]));

  const conflicts: StockProblem[] = [];
  const summary = await prisma.$transaction(
    async (tx) => {
      await lockStockSources(tx);
      if (await stockPausedSince(tx)) throw new Error(SHEET_PAUSED);
      const company = await canonicalAccount(tx, "COMPANY", "Vervliet Enterprises");
      const personal = await canonicalAccount(tx, "PERSONAL", "Private");
      const accountFor = (l: { ownership: string }) => (l.ownership === "PRIVATE" ? personal.id : company.id);

      // ---- 1. Products ----
      const setInfo = new Map<string, { name: string | null; isCatalog: boolean }>();
      for (const l of lines) {
        const cur = setInfo.get(l.setKey);
        if (!cur) setInfo.set(l.setKey, { name: l.setName, isCatalog: l.isCatalogSet });
        else if (!cur.name && l.setName) cur.name = l.setName;
      }
      for (const s of salesParsed.lines) if (s.setKey && !setInfo.has(s.setKey)) setInfo.set(s.setKey, { name: null, isCatalog: true });
      const keys = [...setInfo.keys()];

      const existing = new Map<string, { id: string; name: string; theme: string }>();
      for (const part of chunk(keys, 1000)) {
        for (const p of await tx.product.findMany({ where: { setNumber: { in: part } }, select: { id: true, setNumber: true, name: true, theme: true } })) {
          existing.set(p.setNumber, p);
        }
      }
      const toCreate = keys
        .filter((k) => !existing.has(k))
        .map((k) => {
          const info = setInfo.get(k)!;
          const e = enrichment.get(k);
          return {
            id: randomUUID(),
            setNumber: k,
            name: info.name ?? e?.name ?? `LEGO ${k}`,
            theme: e?.theme ?? (info.isCatalog ? "Unknown" : "Bulk / Other"),
            productType: info.isCatalog ? "LEGO_SET" : "INTERNAL_SKU",
            status: "ACTIVE",
          };
        });
      for (const part of chunk(toCreate, 500)) await tx.product.createMany({ data: part, skipDuplicates: true });
      for (const p of toCreate) existing.set(p.setNumber, { id: p.id, name: p.name, theme: p.theme });

      // name / theme refresh (sheet name wins, Brickset theme wins)
      const productUpdates: { id: string; name: string; theme: string }[] = [];
      for (const k of keys) {
        const p = existing.get(k)!;
        const e = enrichment.get(k);
        const name = setInfo.get(k)!.name ?? e?.name ?? p.name;
        // The first import script stamped every product "Icons"; without Brickset data that is unknown, not Icons.
        const theme = e?.theme ?? (p.theme === "Icons" ? "Unknown" : p.theme);
        if (name !== p.name || theme !== p.theme) productUpdates.push({ id: p.id, name, theme });
      }
      for (const part of chunk(productUpdates, 500)) {
        await tx.$executeRaw`
          UPDATE "Product" AS p SET "name" = v.name, "theme" = v.theme, "updatedAt" = NOW()
          FROM (VALUES ${Prisma.join(part.map((u) => Prisma.sql`(${u.id}, ${u.name}, ${u.theme})`))}) AS v(id, name, theme)
          WHERE p."id" = v.id`;
      }

      // ---- 2. Variants (one canonical NEW_SEALED SKU per set) ----
      const skus = keys.map(sheetSku);
      const variantBySku = new Map<string, { id: string; storageLocation: string | null }>();
      for (const part of chunk(skus, 1000)) {
        for (const v of await tx.productVariant.findMany({ where: { sku: { in: part } }, select: { id: true, sku: true, storageLocation: true } })) {
          variantBySku.set(v.sku, v);
        }
      }
      const newVariants = keys
        .filter((k) => !variantBySku.has(sheetSku(k)))
        .map((k) => ({ id: randomUUID(), productId: existing.get(k)!.id, sku: sheetSku(k), condition: "NEW_SEALED" as const, status: "ACTIVE" as const }));
      for (const part of chunk(newVariants, 500)) await tx.productVariant.createMany({ data: part, skipDuplicates: true });
      for (const v of newVariants) variantBySku.set(v.sku, { id: v.id, storageLocation: null });
      const variantId = (setKey: string) => variantBySku.get(sheetSku(setKey))!.id;

      // ---- 3. Locations (only when all on-hand lines of a set agree on one location) ----
      const locs = new Map<string, Set<string>>();
      for (const l of lines) {
        if (!l.location || l.qtyRemaining <= 0) continue;
        if (!locs.has(l.setKey)) locs.set(l.setKey, new Set());
        locs.get(l.setKey)!.add(l.location);
      }
      // Items whose boxes were scanned to a location in the tool keep that location.
      const scanned = new Set(
        (await tx.stockPlacement.findMany({ select: { productVariantId: true }, distinct: ["productVariantId"] })).map((p) => p.productVariantId)
      );
      const locUpdates: { id: string; loc: string }[] = [];
      for (const [k, set] of locs) {
        if (set.size !== 1) {
          issues.push({ tab: "LOTS", row: 0, ref: k, message: `Set ${k} has stock in several locations (${[...set].join(", ")}): location not changed.` });
          continue;
        }
        const loc = [...set][0];
        const v = variantBySku.get(sheetSku(k))!;
        if (v.storageLocation !== loc && !scanned.has(v.id)) locUpdates.push({ id: v.id, loc });
      }
      for (const part of chunk(locUpdates, 500)) {
        await tx.$executeRaw`
          UPDATE "ProductVariant" AS pv SET "storageLocation" = v.loc, "updatedAt" = NOW()
          FROM (VALUES ${Prisma.join(part.map((u) => Prisma.sql`(${u.id}, ${u.loc})`))}) AS v(id, loc)
          WHERE pv."id" = v.id`;
      }
      const allLocNames = [...new Set([...locs.values()].flatMap((s) => [...s]))];
      if (allLocNames.length) await tx.stockLocation.createMany({ data: allLocNames.map((name) => ({ name })), skipDuplicates: true });

      // The sheet's previous numbers, before its lots are rebuilt: shows which sets the sheet changed.
      const before = await tx.purchaseItem.groupBy({
        by: ["productVariantId"],
        where: { purchase: { source: "SHEET" }, inventoryAccountId: company.id, qtyRemaining: { gt: 0 } },
        _sum: { qtyRemaining: true },
      });
      const sheetBefore = new Map(before.map((b) => [b.productVariantId, b._sum.qtyRemaining ?? 0]));
      const arrived = new Map<string, number>(); // units received since the last sync
      for (const b of await tx.purchaseItem.groupBy({
        by: ["productVariantId"],
        where: { purchase: { source: "SHEET" }, inventoryAccountId: company.id },
        _sum: { receivedQuantity: true },
      })) arrived.set(b.productVariantId, -(b._sum.receivedQuantity ?? 0));
      for (const l of lines) {
        if (l.ownership === "PRIVATE" || l.status === "DELIVERY" || l.status === "SOLD") continue;
        arrived.set(variantId(l.setKey), (arrived.get(variantId(l.setKey)) ?? 0) + l.qtyPurchased);
      }

      // ---- 4. Purchases = lots (rebuilt from the sheet every run) ----
      await tx.purchaseItem.deleteMany({ where: { purchase: { source: "SHEET" } } });
      await tx.purchase.deleteMany({ where: { source: "SHEET" } });
      // Remove the old one-off seed import ("Intake Lot: ...") that the sheet now replaces
      await tx.purchaseItem.deleteMany({ where: { purchase: { source: null, externalRef: null, notes: { startsWith: "Intake Lot: " } } } });
      await tx.purchase.deleteMany({ where: { source: null, externalRef: null, notes: { startsWith: "Intake Lot: " } } });

      const byLot = new Map<string, LotLine[]>();
      for (const l of lines) {
        if (!byLot.has(l.lotId)) byLot.set(l.lotId, []);
        byLot.get(l.lotId)!.push(l);
      }
      const purchases: Prisma.PurchaseCreateManyInput[] = [];
      const items: Prisma.PurchaseItemCreateManyInput[] = [];
      for (const [lotId, ls] of byLot) {
        const id = randomUUID();
        const dates = ls.map((l) => l.purchaseDate).filter((d): d is Date => !!d);
        const pending = ls.filter((l) => l.status === "DELIVERY").length;
        purchases.push({
          id,
          supplier: ls.find((l) => l.supplier)?.supplier ?? "Unknown",
          purchaseDate: dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : new Date(),
          status: pending === 0 ? "RECEIVED" : pending === ls.length ? "PENDING" : "PARTIALLY_RECEIVED",
          totalCost: new Prisma.Decimal(ls.reduce((s, l) => s + l.qtyPurchased * (l.unitCost ?? 0), 0).toFixed(2)),
          notes: `Google Sheet lot ${lotId}`,
          externalRef: lotId,
          source: "SHEET",
        });
        for (const l of ls) {
          items.push({
            purchaseId: id,
            productVariantId: variantId(l.setKey),
            inventoryAccountId: accountFor(l),
            quantity: l.qtyPurchased,
            unitCost: new Prisma.Decimal((l.unitCost ?? 0).toFixed(2)),
            receivedQuantity: l.status === "DELIVERY" ? 0 : l.qtyPurchased,
            externalRef: l.key,
            availabilityStatus: l.status,
            capitalRole: l.capitalRole,
            vatRegime: l.vatRegime,
            location: l.location,
            invoiceRef: l.invoiceRef,
            notes: l.notes,
            qtySold: l.qtySold,
            qtyRemaining: l.qtyRemaining,
          });
        }
      }
      for (const part of chunk(purchases, 500)) await tx.purchase.createMany({ data: part });
      for (const part of chunk(items, 500)) await tx.purchaseItem.createMany({ data: part });

      // ---- 5. Stock balances (target = sheet on-hand per set & account) ----
      const target = new Map<string, { v: string; a: string; qty: number; kq: number; kt: number }>();
      for (const l of lines) {
        if (l.qtyRemaining <= 0) continue;
        const v = variantId(l.setKey);
        const a = accountFor(l);
        const key = `${v}|${a}`;
        const t = target.get(key) ?? { v, a, qty: 0, kq: 0, kt: 0 };
        t.qty += l.qtyRemaining;
        if (l.unitCost && l.unitCost > 0) {
          t.kq += l.qtyRemaining;
          t.kt += l.qtyRemaining * l.unitCost;
        }
        target.set(key, t);
      }

      // Stock that was created in the tool itself (new purchase / receiving flow) is never zeroed.
      const protectedRows = await tx.purchaseItem.findMany({
        where: { purchase: { source: null }, receivedQuantity: { gt: 0 } },
        select: { productVariantId: true },
        distinct: ["productVariantId"],
      });
      const protectedSet = new Set(protectedRows.map((p) => p.productVariantId));

      // Shopify changes the sheet does not show yet stay on top of the sheet's number.
      let shopifyKept = 0;
      const inSheet = new Set(keys.map(variantId));
      for (const p of await tx.shopifyStockPending.findMany()) {
        const v = p.productVariantId;
        const key = `${v}|${company.id}`;
        const t = target.get(key);
        // This sync leaves the stock of these sets alone.
        if (!t && (protectedSet.has(v) || !(inSheet.has(v) || input.zeroMissing))) continue;
        const next = t?.qty ?? 0;
        const prev = sheetBefore.get(v) ?? 0;
        const { carry, arrived: waiting, conflict } = before.length
          ? carryScanned(prev, next, Math.max(0, arrived.get(v) ?? 0), p)
          : { carry: 0, arrived: 0, conflict: false };
        if (conflict) {
          conflicts.push({
            productVariantId: v,
            text: `The Google Sheet went from ${prev} to ${next} after sales or changes of ${p.units > 0 ? "+" : ""}${p.units}. The tool follows the sheet (${next}): check that they are in it.`,
          });
        }
        if (carry === 0 && waiting === 0) await tx.shopifyStockPending.delete({ where: { productVariantId: v } });
        else {
          if (carry !== p.units || waiting !== p.arrived) {
            await tx.shopifyStockPending.update({ where: { productVariantId: v }, data: { units: carry, arrived: waiting } });
          }
          const qty = Math.max(0, next + carry);
          target.set(key, { v, a: company.id, qty, ...scaleCost(next, t?.kq ?? 0, t?.kt ?? 0, qty) });
          shopifyKept++;
        }
      }

      const balances = await tx.inventoryBalance.findMany();
      const seen = new Set<string>();
      const upserts: { v: string; a: string; qty: number; kq: number; kt: number }[] = [];
      const ledger: Prisma.InventoryTransactionCreateManyInput[] = [];
      let added = 0;
      let removed = 0;
      const zeroed = new Set<string>();

      const push = (v: string, a: string, cur: number, t: { qty: number; kq: number; kt: number }, curKq: number, curKt: number) => {
        const sameCost = curKq === t.kq && Math.abs(curKt - t.kt) < 0.005;
        if (cur === t.qty && sameCost) return;
        upserts.push({ v, a, ...t });
        const delta = t.qty - cur;
        if (delta !== 0) {
          if (delta > 0) added += delta;
          else removed -= delta;
          ledger.push({
            productVariantId: v,
            inventoryAccountId: a,
            type: InventoryTransactionType.IMPORT,
            quantity: delta,
            unitCost: t.kq > 0 ? new Prisma.Decimal((t.kt / t.kq).toFixed(2)) : null,
            actorType: ActorType.SYSTEM,
            actorId: input.actorId,
            actorName: input.actorName,
            notes: `Google Sheet sync (${input.source}): ${cur} → ${t.qty}`,
          });
        }
      };

      for (const b of balances) {
        const key = `${b.productVariantId}|${b.inventoryAccountId}`;
        seen.add(key);
        const t = target.get(key);
        if (t) {
          push(b.productVariantId, b.inventoryAccountId, b.quantity, t, b.knownCostQuantity, Number(b.knownCostTotal));
        } else if (
          b.quantity !== 0 &&
          !protectedSet.has(b.productVariantId) &&
          (inSheet.has(b.productVariantId) || input.zeroMissing)
        ) {
          // No stock for this set/account in the sheet (sold out, moved owner, or not in the sheet at all) → 0
          push(b.productVariantId, b.inventoryAccountId, b.quantity, { qty: 0, kq: 0, kt: 0 }, b.knownCostQuantity, Number(b.knownCostTotal));
          if (!inSheet.has(b.productVariantId)) zeroed.add(b.productVariantId);
        }
      }
      for (const [key, t] of target) if (!seen.has(key)) push(t.v, t.a, 0, t, 0, 0);

      for (const part of chunk(upserts, 400)) {
        await tx.$executeRaw`
          INSERT INTO "InventoryBalance" ("id", "productVariantId", "inventoryAccountId", "quantity", "knownCostQuantity", "knownCostTotal", "averageCost", "lastUpdated")
          VALUES ${Prisma.join(
            part.map(
              (u) =>
                Prisma.sql`(${randomUUID()}, ${u.v}, ${u.a}, ${u.qty}, ${u.kq}, ${new Prisma.Decimal(u.kt.toFixed(2))}, ${u.kq > 0 ? new Prisma.Decimal((u.kt / u.kq).toFixed(2)) : null}, NOW())`
            )
          )}
          ON CONFLICT ("productVariantId", "inventoryAccountId") DO UPDATE SET
            "quantity" = EXCLUDED."quantity",
            "knownCostQuantity" = EXCLUDED."knownCostQuantity",
            "knownCostTotal" = EXCLUDED."knownCostTotal",
            "averageCost" = EXCLUDED."averageCost",
            "lastUpdated" = NOW()`;
      }
      for (const part of chunk(ledger, 500)) await tx.inventoryTransaction.createMany({ data: part });
      await settlePlacements(
        tx,
        upserts.map((u) => u.v),
        ledger.reduce((m, l) => m.set(l.productVariantId, (m.get(l.productVariantId) ?? 0) + l.quantity), new Map<string, number>())
      );

      // ---- 5b. Remove placeholder Shopify listings invented by the first import script (price = cost x 1.35).
      // Real listings will come from the Shopify connection.
      const fakeListingsCount = await tx.$executeRaw`
        DELETE FROM "MarketplaceListing" WHERE "marketplace" = 'SHOPIFY' AND "externalListingId" ~ '^shopify-[0-9]+$'`;

      // ---- 6. Sales history (does NOT touch stock: the sheet's lots already net out sales) ----
      let salesImported = 0;
      let saleLinesImported = 0;
      if (input.sales) {
        const done = await replaceSheetSales(tx, salesParsed.lines, {
          lotOwner: new Map(lines.map((l) => [l.lotId, l.ownership])),
          variantId,
          accountFor,
          issues,
        });
        salesImported = done.sales;
        saleLinesImported = done.lines;
      }

      // ---- 7. Summary ----
      const unitsByStatus: Record<string, number> = {};
      const unitsByOwnership: Record<string, number> = {};
      for (const l of lines) {
        if (l.qtyRemaining > 0) {
          unitsByStatus[l.status] = (unitsByStatus[l.status] ?? 0) + l.qtyRemaining;
          unitsByOwnership[l.ownership] = (unitsByOwnership[l.ownership] ?? 0) + l.qtyRemaining;
        }
      }
      const result: SyncSummary = {
        source: input.source,
        startedAt: new Date(started).toISOString(),
        durationMs: 0,
        lotLines: lines.length,
        lots: byLot.size,
        products: keys.length,
        productsCreated: toCreate.length,
        onHandUnits: lines.reduce((a, l) => a + l.qtyRemaining, 0),
        unitsByStatus,
        unitsByOwnership,
        pendingDeliveryUnits: lines.filter((l) => l.status === "DELIVERY").reduce((a, l) => a + l.qtyPurchased, 0),
        remainingComputedLines: lines.filter((l) => l.remainingComputed).length,
        balancesChanged: upserts.length,
        unitsAdded: added,
        unitsRemoved: removed,
        variantsZeroed: zeroed.size,
        shopifyKept,
        protectedVariants: protectedSet.size,
        locationsSet: locUpdates.length,
        placeholderListingsRemoved: fakeListingsCount,
        salesImported,
        saleLinesImported,
        issueCount: issues.length,
        issues: issues.slice(0, 500),
      };

      await tx.auditLog.create({
        data: {
          actorType: ActorType.SYSTEM,
          actorId: input.actorId,
          actorName: input.actorName,
          action: "SHEET_SYNC",
          details: `Google Sheet sync (${input.source}): ${lines.length} lot lines, ${result.onHandUnits} units on hand, ${upserts.length} balances changed (+${added}/-${removed}), ${salesImported} sales, ${issues.length} issues.`,
        },
      });
      return result;
    },
    { timeout: 300_000, maxWait: 20_000 }
  );

  await relinkChannels();

  summary.durationMs = Date.now() - started;
  await prisma.sheetSync.upsert({
    where: { id: "default" },
    update: { lastSyncAt: new Date(), lastStatus: "OK", lastSummaryJson: JSON.stringify(summary), lastHash: sheetHash(input) },
    create: { id: "default", lastSyncAt: new Date(), lastStatus: "OK", lastSummaryJson: JSON.stringify(summary), lastHash: sheetHash(input) },
  });
  await markLiveChange();
  await checkStockDiscrepancies(conflicts).catch((err) => console.error("[stock check]", err));
  return summary;
}

export async function recordSyncFailure(message: string) {
  await prisma.sheetSync.upsert({
    where: { id: "default" },
    update: { lastSyncAt: new Date(), lastStatus: `ERROR: ${message}`.slice(0, 500) },
    create: { id: "default", lastSyncAt: new Date(), lastStatus: `ERROR: ${message}`.slice(0, 500) },
  });
}
