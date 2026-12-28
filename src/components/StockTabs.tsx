"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShoppingCart, ScanBarcode, Package, MapPin, Gavel } from "lucide-react";

const TABS = [
  { href: "/purchases", label: "1. Purchases", hint: "Ordered / bought", icon: ShoppingCart },
  { href: "/receiving", label: "2. Receiving", hint: "Arrived → into stock", icon: ScanBarcode },
  { href: "/inventory", label: "3. Inventory", hint: "Stock on hand", icon: Package },
  { href: "/locations", label: "4. Locations", hint: "Where every box is", icon: MapPin },
  { href: "/inventory/catawiki", label: "Catawiki selection", hint: "Picked for auction", icon: Gavel },
];

/** Shared navigation for the Purchases → Receiving → Inventory → Locations stock flow. */
export default function StockTabs({ pendingCount, catawikiCount }: { pendingCount?: number; catawikiCount?: number }) {
  const pathname = usePathname();
  return (
    <div className="flex flex-wrap gap-2 text-xs font-semibold">
      {TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-all ${
              active
                ? "bg-slate-950 text-white border-slate-950 dark:bg-slate-100 dark:text-slate-900"
                : "bg-white text-slate-600 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800"
            }`}
          >
            <t.icon className="w-3.5 h-3.5" />
            <span>{t.label}</span>
            <span className="hidden md:inline text-[10px] font-medium opacity-60">{t.hint}</span>
            {t.href === "/receiving" && !!pendingCount && (
              <span className="ml-1 px-1.5 rounded-full bg-amber-500 text-white text-[10px]">{pendingCount}</span>
            )}
            {t.href === "/inventory/catawiki" && !!catawikiCount && (
              <span className="ml-1 px-1.5 rounded-full bg-blue-600 text-white text-[10px]">{catawikiCount}</span>
            )}
          </Link>
        );
      })}
    </div>
  );
}
