import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import StockTabs from "@/components/StockTabs";
import LocationScanner from "@/components/LocationScanner";
import { LocationImport, LeftFromHere } from "@/components/LocationTools";
import { LocationManager } from "@/components/LocationControls";
import { getLocationOverview } from "@/services/locationService";

// Same colours as the floor plans: blue = fixed, yellow = temporary, red = exceptional overflow
const KIND_STYLE: Record<string, string> = {
  FIXED: "bg-blue-50 border-blue-300 text-blue-900 dark:bg-blue-950/30 dark:border-blue-900 dark:text-blue-300",
  TEMPORARY: "bg-amber-50 border-amber-300 text-amber-900 dark:bg-amber-950/20 dark:border-amber-900 dark:text-amber-300",
  EXCEPTIONAL: "bg-red-50 border-red-300 text-red-900 dark:bg-red-950/20 dark:border-red-900 dark:text-red-300",
};
const OTHER_STYLE = "bg-white border-slate-200 text-slate-700 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-300";
const UNPLACED_SHOWN = 50;

export default async function LocationsPage({ searchParams }: { searchParams: Promise<{ loc?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const canEdit = user.role !== "VIEWER";
  const { loc } = await searchParams;

  const { locations, unplaced, toCheck } = await getLocationOverview();
  const units = (l: (typeof locations)[number]) => l.placements.reduce((n, p) => n + p.quantity, 0);
  const selected = locations.find((l) => l.name === loc);
  const unplacedUnits = unplaced.reduce((n, i) => n + i.unplaced, 0);
  const placedUnits = locations.reduce((n, l) => n + units(l), 0);

  // Codes start with the floor number, so sorting by name keeps floors in order.
  const floors = new Map<string, Map<string, typeof locations>>();
  for (const l of locations) {
    const rooms = floors.get(l.floor ?? "Other") ?? new Map<string, typeof locations>();
    floors.set(l.floor ?? "Other", rooms);
    rooms.set(l.room ?? "", [...(rooms.get(l.room ?? "") ?? []), l]);
  }

  const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm";
  const title = "font-bold text-sm text-slate-900 dark:text-white";

  return (
    <div className="space-y-6 font-sans text-xs">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Locations</h1>
        <p className="text-slate-500 text-xs mt-1.5 font-medium">
          Which box is where. Scanning here changes the place of a box, never the stock total.
        </p>
        <div className="mt-4">
          <StockTabs />
        </div>
      </div>

      {/* Always at the same spot, so the result message stays visible after the page refreshes */}
      {canEdit && (
        <div className="space-y-2">
          {!locations.some((l) => l.room) && (
            <p className="font-semibold text-slate-600 dark:text-slate-300">
              Start here: upload the Excel file with the location codes. The barcode on each label must be the same code.
            </p>
          )}
          <LocationImport />
        </div>
      )}

      <LocationScanner canEdit={canEdit} />

      <div className="grid grid-cols-3 gap-3 font-semibold">
        {[
          ["Boxes with a place", placedUnits],
          ["Boxes without a place", unplacedUnits],
          ["Items to check", toCheck.length],
        ].map(([label, value]) => (
          <div key={label} className={`${card} p-3`}>
            <span className="text-[10px] uppercase tracking-widest text-slate-400">{label}</span>
            <span className="block text-lg font-black text-slate-900 dark:text-white">{value}</span>
          </div>
        ))}
      </div>

      {toCheck.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900/40 p-5 space-y-3">
          <p className="font-bold text-sm text-amber-900 dark:text-amber-300">More boxes in places than in stock</p>
          <p className="text-amber-900/80 dark:text-amber-300/80">
            Either a box left and it is not known from which place: choose the place that is now emptier. Or a count found more boxes than the stock says: then correct the stock.
          </p>
          {toCheck.map((i) => (
            <div key={i.id} className="flex flex-wrap items-center gap-3">
              <span className="font-bold text-slate-900 dark:text-white">
                {i.setNumber} · {i.name} <span className="font-medium text-slate-500">({i.onHand} in stock)</span>
              </span>
              {canEdit && <LeftFromHere productVariantId={i.id} excess={i.excess} places={i.places} />}
            </div>
          ))}
        </div>
      )}

      {selected && (
        <div className={`${card} overflow-hidden`}>
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex justify-between gap-4">
            <div>
              <span className={title}>{selected.name}</span>
              <span className="block text-slate-500">
                {[selected.floor, selected.room, selected.storageType, selected.description].filter(Boolean).join(" · ")}
              </span>
              {selected.notes && <span className="block text-slate-400">{selected.notes}</span>}
            </div>
            <Link href="/locations" className="font-bold text-blue-600 dark:text-blue-400">
              Close
            </Link>
          </div>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 font-semibold text-slate-700 dark:text-slate-300">
            {selected.placements.length === 0 && <li className="px-5 py-6 text-center text-slate-400">Nothing here yet.</li>}
            {selected.placements.map((p) => (
              <li key={p.id} className="px-5 py-2.5 flex justify-between gap-4">
                <Link href={`/inventory/${p.productVariantId}`} className="hover:underline">
                  {p.productVariant.product.setNumber} · {p.productVariant.product.name}
                  <span className="text-slate-400"> {p.productVariant.sku}</span>
                </Link>
                <span className="font-black">×{p.quantity}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {locations.length > 0 && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3 font-semibold text-slate-500">
            <span className={title}>All locations ({locations.length})</span>
            <span className={`px-2 py-0.5 rounded border ${KIND_STYLE.FIXED}`}>Fixed</span>
            <span className={`px-2 py-0.5 rounded border ${KIND_STYLE.TEMPORARY}`}>Temporary</span>
            <span className={`px-2 py-0.5 rounded border ${KIND_STYLE.EXCEPTIONAL}`}>Exceptional overflow</span>
          </div>
          {[...floors].map(([floor, rooms]) => (
            <div key={floor} className={`${card} p-5 space-y-4`}>
              <h2 className={title}>{floor}</h2>
              <div className="grid md:grid-cols-2 gap-x-8 gap-y-4">
                {[...rooms].map(([room, list]) => (
                  <div key={room} className="space-y-1.5">
                    {room && <h3 className="font-semibold text-slate-500">{room}</h3>}
                    <div className="flex flex-wrap gap-2">
                      {list.map((l) => (
                        <Link
                          key={l.id}
                          href={`/locations?loc=${encodeURIComponent(l.name)}`}
                          title={l.description ?? l.name}
                          className={`px-2.5 py-1.5 rounded-lg border font-bold hover:brightness-95 ${KIND_STYLE[l.kind ?? ""] ?? OTHER_STYLE} ${
                            selected?.id === l.id ? "ring-2 ring-blue-600" : ""
                          }`}
                        >
                          {l.name} <span className={units(l) ? "font-black" : "font-medium opacity-50"}>×{units(l)}</span>
                        </Link>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {unplaced.length > 0 && (
        <details className={`${card} p-5`}>
          <summary className={`${title} cursor-pointer`}>
            Still to put away: {unplacedUnits} boxes, {unplaced.length} items
          </summary>
          <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 font-semibold text-slate-700 dark:text-slate-300">
            {unplaced.slice(0, UNPLACED_SHOWN).map((i) => (
              <li key={i.id} className="py-2 flex justify-between gap-4">
                <Link href={`/inventory/${i.id}`} className="hover:underline">
                  {i.setNumber} · {i.name} <span className="text-slate-400">{i.sku}</span>
                </Link>
                <span className="shrink-0">
                  {i.unplaced} of {i.onHand}
                </span>
              </li>
            ))}
          </ul>
          {unplaced.length > UNPLACED_SHOWN && <p className="mt-3 text-slate-400">And {unplaced.length - UNPLACED_SHOWN} more items.</p>}
        </details>
      )}

      {canEdit && locations.length > 0 && (
        <details className={`${card} p-5`}>
          <summary className={`${title} cursor-pointer`}>Manage locations</summary>
          <div className="mt-4">
            <LocationManager
              canEdit
              locations={locations.map((l) => ({ id: l.id, name: l.name, notes: l.notes, units: units(l) }))}
            />
          </div>
        </details>
      )}
    </div>
  );
}
