import Link from "next/link";
import { UserRole } from "@prisma/client";
import prisma from "@/lib/prisma";
import { checkRole } from "@/lib/auth";
import { bolEnvConfigured } from "@/services/marketplace/bolClient";
import BolSyncButton from "@/components/BolSyncButton";
import ChannelStock from "@/components/ChannelStock";

export const dynamic = "force-dynamic";

const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
const time = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });

export default async function BolPage() {
  await checkRole([UserRole.ADMIN, UserRole.FAMILY_SELLER]);
  const mine = { marketplaceId: "BOL" as const, NOT: { externalOrderId: { startsWith: "SHEET:" } } };
  const [state, total, orders] = await Promise.all([
    prisma.integrationSync.findUnique({ where: { id: "bol" } }),
    prisma.sale.count({ where: mine }),
    prisma.sale.findMany({
      where: mine,
      orderBy: { saleDate: "desc" },
      take: 50,
      include: { items: { include: { productVariant: { select: { product: { select: { setNumber: true, name: true } } } } } } },
    }),
  ]);
  const card = "rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900";
  const muted = "text-sm text-slate-600 dark:text-slate-400";
  const failed = state?.lastStatus && state.lastStatus !== "OK";

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">bol</h1>
          <p className={`mt-1 ${muted}`}>
            {!bolEnvConfigured()
              ? "Not connected: BOL_CLIENT_ID and BOL_CLIENT_SECRET are missing in Railway."
              : state?.lastSyncAt
                ? `Orders are read every 30 minutes, or when you click the button. Last read ${time.format(state.lastSyncAt)}.`
                : "Connected. The first read takes a few minutes."}
          </p>
        </div>
        <Link href="/analytics?channel=BOL" className="text-sm font-semibold text-blue-600 dark:text-blue-400">
          Sales performance
        </Link>
      </header>

      {failed && (
        <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
          The last read failed. {state.lastStatus!.replace(/^ERROR: /, "")}
        </p>
      )}
      {bolEnvConfigured() && <BolSyncButton />}

      <ChannelStock />

      <section className={card}>
        <h2 className="text-base font-semibold">Orders ({total})</h2>
        {orders.length === 0 && <p className={`mt-2 ${muted}`}>No orders yet. bol only gives the last three months.</p>}
        <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
          {orders.map((o) => (
            <li key={o.id} className="flex justify-between gap-4 py-2 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">
                  {o.items.map((i) => `${i.quantity > 1 ? `${i.quantity}x ` : ""}${i.productVariant.product.setNumber} ${i.productVariant.product.name}`).join(", ") || "Not matched to a set"}
                </span>
                <span className="text-slate-600 dark:text-slate-400">{o.notes}</span>
              </span>
              <span className="shrink-0 text-right tabular-nums">
                {eur.format(Number(o.grossRevenue))}
                <span className="block text-slate-600 dark:text-slate-400">{time.format(o.saleDate)}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
