import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import StockTabs from "@/components/StockTabs";
import StockPaused from "@/components/StockPaused";
import SheetSyncClient from "@/components/SheetSyncClient";
import { serviceAccountEmail } from "@/services/sheetSync/sources";
import type { SyncSummary } from "@/services/sheetSync/applySync";

export default async function SheetSyncPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role === "VIEWER") redirect("/inventory");

  const cfg = await prisma.sheetSync.findUnique({ where: { id: "default" } });
  let last: SyncSummary | null = null;
  try {
    last = cfg?.lastSummaryJson ? JSON.parse(cfg.lastSummaryJson) : null;
  } catch {
    last = null;
  }

  return (
    <div className="space-y-6 font-sans">
      <div>
        <Link href="/inventory" className="text-xs text-blue-600 hover:underline">
          ← Inventory
        </Link>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 mt-2">Google Sheet sync</h1>
        <p className="text-slate-500 text-xs mt-1.5 font-medium">
          Keeps the tool&apos;s stock in line with the &quot;Collection &amp; Inventory – Mastersheet&quot;. A set that changed on Shopify after the
          sheet&apos;s number last moved keeps the Shopify change.
        </p>
        <div className="mt-4">
          <StockTabs />
        </div>
      </div>
      <StockPaused />
      <SheetSyncClient
        canAdmin={user.role === "ADMIN"}
        serviceEmail={serviceAccountEmail()}
        hasApiKey={!!process.env.GOOGLE_SHEETS_API_KEY}
        last={last}
        lastStatus={cfg?.lastStatus ?? null}
        lastSyncAt={cfg?.lastSyncAt?.toISOString() ?? null}
        config={{
          spreadsheetId: cfg?.spreadsheetId ? `https://docs.google.com/spreadsheets/d/${cfg.spreadsheetId}/edit` : "",
          lotsCsvUrl: cfg?.lotsCsvUrl ?? "",
          salesCsvUrl: cfg?.salesCsvUrl ?? "",
          enrichmentCsvUrl: cfg?.enrichmentCsvUrl ?? "",
          autoSyncMinutes: cfg?.autoSyncMinutes ?? 0,
          zeroMissing: cfg?.zeroMissing ?? true,
        }}
      />
    </div>
  );
}
