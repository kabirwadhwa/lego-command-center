import { NextResponse } from "next/server";
import { InventoryService } from "@/services/inventoryService";
import { ActorType } from "@prisma/client";
import { getAppMode } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  return new NextResponse("Not Found", { status: 404 });
}

export async function POST(request: Request) {
  // Production security rule: Disable test/debug endpoints completely in production
  if (getAppMode() === "production" || process.env.ENABLE_TEST_ROUTES !== "true") {
    return new NextResponse("Not Found", { status: 404 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get("token");

    if (!process.env.TEST_ROUTE_SECRET || token !== process.env.TEST_ROUTE_SECRET) {
      return new NextResponse("Unauthorized", { status: 401 });
    }

    const body = await request.json();
    const { action, params } = body;

    let result;
    if (action === "recordPurchase") {
      result = await InventoryService.recordPurchase({
        actorId: "44444444-4444-4444-4444-444444444444", // Kristof Admin
        actorName: "Kristof Vervliet",
        supplier: params.supplier || "Smoke Test Supplier",
        purchaseDate: new Date(params.purchaseDate || Date.now()),
        items: params.items,
        notes: params.notes || "Live Smoke Test",
      });
    } else if (action === "transferStock") {
      result = await InventoryService.transferStock({
        actorId: "44444444-4444-4444-4444-444444444444",
        actorName: "Kristof Vervliet",
        productVariantId: params.productVariantId,
        sourceAccountId: params.sourceAccountId,
        destinationAccountId: params.destinationAccountId,
        quantity: params.quantity,
        notes: params.notes || "Live Smoke Test",
      });
    } else if (action === "recordSale") {
      result = await InventoryService.recordSale({
        actorType: ActorType.USER,
        actorId: "44444444-4444-4444-4444-444444444444",
        actorName: "Kristof Vervliet",
        saleDate: new Date(),
        items: params.items,
        grossRevenue: params.grossRevenue,
        notes: params.notes || "Live Smoke Test",
      });
    } else if (action === "adjustStock") {
      result = await InventoryService.adjustStock({
        actorId: "44444444-4444-4444-4444-444444444444",
        actorName: "Kristof Vervliet",
        productVariantId: params.productVariantId,
        inventoryAccountId: params.inventoryAccountId,
        type: params.type,
        quantityChange: params.quantityChange,
        unitCost: params.unitCost,
        notes: params.notes || "Live Smoke Test Adjustment",
      });
    } else {
      return new NextResponse(`Unknown action: ${action}`, { status: 400 });
    }

    return NextResponse.json({ success: true, result });
  } catch (error: unknown) {
    console.error("Test Run API error:", error);
    const msg = error instanceof Error ? error.message : "Internal Error";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
