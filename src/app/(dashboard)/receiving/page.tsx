import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import StockTabs from "@/components/StockTabs";
import ReceivingClient from "@/components/ReceivingClient";
import { getPendingPurchaseItems, listLocations } from "@/services/receivingService";

export default async function ReceivingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const [pending, locations, recent] = await Promise.all([
    getPendingPurchaseItems(),
    listLocations(),
    prisma.purchaseItem.findMany({
      where: { receivedQuantity: { gt: 0 }, lastReceivedAt: { not: null } },
      include: { purchase: true, inventoryAccount: true, productVariant: { include: { product: true } } },
      orderBy: { lastReceivedAt: "desc" },
      take: 15,
    }),
  ]);

  const toRow = (i: (typeof pending)[number]) => ({
    id: i.id,
    supplier: i.purchase.supplier,
    purchaseDate: i.purchase.purchaseDate.toISOString(),
    setNumber: i.productVariant.product.setNumber,
    name: i.productVariant.product.name,
    sku: i.productVariant.sku,
    ean: i.productVariant.product.ean,
    account: i.inventoryAccount.name,
    accountType: i.inventoryAccount.type,
    quantity: i.quantity,
    received: i.receivedQuantity,
    location: i.productVariant.storageLocation,
    sheet: i.purchase.source === "SHEET",
  });

  return (
    <div className="space-y-6 font-sans">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Receiving</h1>
        <p className="text-slate-500 text-xs mt-1.5 font-medium">
          Goods that arrived: scan the barcode or mark the purchase line as received. Stock is added to the
          account (Company / Personal) chosen on the purchase.
        </p>
        <div className="mt-4">
          <StockTabs pendingCount={pending.length} />
        </div>
      </div>
      <ReceivingClient
        canEdit={user.role !== "VIEWER"}
        pending={pending.map(toRow)}
        recent={recent.map((r) => ({ ...toRow(r), lastReceivedAt: r.lastReceivedAt!.toISOString() }))}
        locations={locations.map((l) => l.name)}
      />
    </div>
  );
}
