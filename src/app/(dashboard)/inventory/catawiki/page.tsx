import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { catawikiSelection } from "@/services/catawiki/selection";
import StockTabs from "@/components/StockTabs";
import { CatawikiPicks } from "@/components/CatawikiSelection";

export const dynamic = "force-dynamic";

export default async function CatawikiSelectionPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const picks = await catawikiSelection();

  return (
    <div className="space-y-6 font-sans">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Catawiki selection</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          The sets you ticked in the inventory to send to a Catawiki auction. Selecting a set does not change its stock.
        </p>
      </div>
      <StockTabs catawikiCount={picks.length} />
      {picks.length ? (
        <CatawikiPicks picks={picks} canEdit={user.role !== "VIEWER"} />
      ) : (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm dark:border-slate-800 dark:bg-slate-900">
          Nothing selected yet. Tick the box under &quot;For Catawiki&quot; in the{" "}
          <Link href="/inventory" className="font-semibold text-blue-700 hover:underline dark:text-blue-400">
            inventory
          </Link>
          .
        </p>
      )}
    </div>
  );
}
