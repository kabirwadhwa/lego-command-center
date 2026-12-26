import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import PhoneNotifications from "@/components/PhoneNotifications";
import { getPushPublicKey, PUSH_ROLES } from "@/services/notifications/pushService";

export const dynamic = "force-dynamic";

/** Small-screen start page of the installed app: notifications and the latest orders. */
export default async function PhonePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/phone");
  if (!PUSH_ROLES.includes(user.role)) redirect("/");

  const [publicKey, sales] = await Promise.all([
    getPushPublicKey(),
    prisma.sale.findMany({
      where: { marketplaceId: { not: null } },
      orderBy: { saleDate: "desc" },
      take: 20,
      select: {
        id: true,
        marketplaceId: true,
        saleDate: true,
        status: true,
        grossRevenue: true,
        notes: true,
        items: { select: { quantity: true, productVariant: { select: { product: { select: { name: true, setNumber: true } } } } } },
      },
    }),
  ]);
  const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });
  const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });

  return (
    <main className="mx-auto w-full max-w-md flex-1 space-y-6 px-4 pb-10 pt-[max(1.5rem,env(safe-area-inset-top))] text-slate-900 dark:text-slate-50">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-bold">LEGO Center</h1>
        <Link href="/" className="py-2 text-sm font-medium text-blue-600 dark:text-blue-400">
          Full tool
        </Link>
      </header>

      <PhoneNotifications publicKey={publicKey} />

      <section>
        <h2 className="mb-2 text-base font-semibold">Latest orders</h2>
        {sales.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-400">No orders yet.</p>
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {sales.map((s) => {
              const first = s.items[0];
              const missing = s.notes?.split("not in catalogue: ")[1];
              const name = first ? `${first.productVariant.product.setNumber} ${first.productVariant.product.name}` : (missing ?? "Order");
              return (
                <li key={s.id} className="flex items-start justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{name}</p>
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      {s.marketplaceId === "BOL" ? "bol" : `${s.marketplaceId![0]}${s.marketplaceId!.slice(1).toLowerCase()}`} · {when.format(s.saleDate)}
                      {s.items.length > 1 ? ` · ${s.items.length} products` : ""}
                      {s.status === "CANCELLED" ? " · cancelled" : ""}
                    </p>
                  </div>
                  <p className="text-sm font-semibold tabular-nums">{eur.format(Number(s.grossRevenue))}</p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
