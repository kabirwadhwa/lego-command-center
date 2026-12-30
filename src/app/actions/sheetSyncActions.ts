"use server";

import { revalidatePath } from "next/cache";
import { UserRole } from "@prisma/client";
import { checkRole } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Grid } from "@/services/sheetSync/parse";
import { importSheetSales, runSheetSync, recordSyncFailure } from "@/services/sheetSync/applySync";
import { SHEET_PAUSED, stockPausedSince } from "@/services/marketplace/shopifyStock";
import { extractSpreadsheetId, fetchSheetTabs } from "@/services/sheetSync/sources";

function refresh() {
  for (const p of ["/inventory", "/inventory/sheet-sync", "/purchases", "/receiving", "/sales", "/"]) revalidatePath(p);
}

export async function saveSheetSyncConfigAction(params: {
  spreadsheetId: string;
  lotsCsvUrl: string;
  salesCsvUrl: string;
  enrichmentCsvUrl: string;
  autoSyncMinutes: number;
  zeroMissing: boolean;
}) {
  await checkRole([UserRole.ADMIN]);
  const id = params.spreadsheetId.trim() ? extractSpreadsheetId(params.spreadsheetId) : null;
  if (params.spreadsheetId.trim() && !id) return { success: false as const, error: "That is not a Google Sheet link or ID." };
  const clean = (s: string) => s.trim() || null;
  const minutes = Math.max(0, Math.min(1440, Math.round(params.autoSyncMinutes || 0)));
  const data = {
    spreadsheetId: id,
    lotsCsvUrl: clean(params.lotsCsvUrl),
    salesCsvUrl: clean(params.salesCsvUrl),
    enrichmentCsvUrl: clean(params.enrichmentCsvUrl),
    autoSyncMinutes: minutes,
    zeroMissing: params.zeroMissing,
  };
  await prisma.sheetSync.upsert({ where: { id: "default" }, update: data, create: { id: "default", ...data } });
  revalidatePath("/inventory/sheet-sync");
  return { success: true as const };
}

export async function runSheetSyncAction() {
  const user = await checkRole([UserRole.ADMIN, UserRole.FAMILY_SELLER]);
  if (await stockPausedSince()) return { success: false as const, error: SHEET_PAUSED };
  try {
    const tabs = await fetchSheetTabs();
    const cfg = await prisma.sheetSync.findUnique({ where: { id: "default" } });
    const summary = await runSheetSync({ ...tabs, zeroMissing: cfg?.zeroMissing ?? true, actorId: user.id, actorName: user.name });
    refresh();
    return { success: true as const, summary };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Sync failed.";
    await recordSyncFailure(msg);
    return { success: false as const, error: msg };
  }
}

/** Import from an uploaded .xlsx export of the sheet (parsed in the browser, only the 3 tabs are sent). */
export async function importWorkbookRowsAction(params: { fileName: string; lots: Grid; sales: Grid | null; enrichment: Grid | null }) {
  const user = await checkRole([UserRole.ADMIN]);
  if (await stockPausedSince()) return { success: false as const, error: SHEET_PAUSED };
  try {
    if (!Array.isArray(params.lots) || params.lots.length < 2) throw new Error("The file has no LOTS tab.");
    const cfg = await prisma.sheetSync.findUnique({ where: { id: "default" } });
    const summary = await runSheetSync({
      lots: params.lots,
      sales: params.sales,
      enrichment: params.enrichment,
      source: `File upload: ${String(params.fileName).slice(0, 120)}`,
      zeroMissing: cfg?.zeroMissing ?? true,
      actorId: user.id,
      actorName: user.name,
    });
    refresh();
    return { success: true as const, summary };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Import failed.";
    await recordSyncFailure(msg);
    return { success: false as const, error: msg };
  }
}

/** A file with only the SALES tab. Lots and stock stay as they are. */
export async function importSheetSalesAction(params: { fileName: string; sales: Grid }) {
  const user = await checkRole([UserRole.ADMIN]);
  try {
    if (!Array.isArray(params.sales) || params.sales.length < 2) throw new Error("The file has no SALES tab.");
    const r = await importSheetSales({
      sales: params.sales,
      source: `File upload: ${String(params.fileName).slice(0, 120)}`,
      actorId: user.id,
      actorName: user.name,
    });
    refresh();
    return { success: true as const, sales: r.sales, lines: r.lines };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : "Import failed. Nothing was changed." };
  }
}
