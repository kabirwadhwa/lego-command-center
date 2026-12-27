import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { EventStatus, MarketplaceType } from "@prisma/client";
import { processShopifyEvent, signatureMatches, webhookSecrets } from "@/services/marketplace/shopifyLive";

/** Shopify calls this when an order, product or stock level changes. It must answer within 5 seconds. */
export async function POST(request: Request) {
  const webhookId = request.headers.get("x-shopify-webhook-id");
  const topic = request.headers.get("x-shopify-topic");
  if (!webhookId || !topic) return new NextResponse("Missing Shopify headers", { status: 400 });

  const rawBody = await request.text();
  if (!signatureMatches(rawBody, request.headers.get("x-shopify-hmac-sha256"), await webhookSecrets())) {
    return new NextResponse("Unauthorized: Invalid signature", { status: 401 });
  }

  let ids: Record<string, unknown>;
  try {
    const body = JSON.parse(rawBody);
    // Only the ids are kept: whatever else Shopify sends could hold customer details.
    ids = { id: body.id, admin_graphql_api_id: body.admin_graphql_api_id, inventory_item_id: body.inventory_item_id };
  } catch {
    return new NextResponse("Invalid JSON", { status: 400 });
  }

  const event = await prisma.marketplaceEvent.createMany({
    data: [
      {
        id: crypto.randomUUID(),
        marketplaceId: MarketplaceType.SHOPIFY,
        externalEventId: webhookId,
        eventType: topic,
        externalOrderId: topic.startsWith("orders/") && ids.id ? String(ids.id) : null,
        processingStatus: EventStatus.PENDING,
        payload: JSON.stringify(ids),
      },
    ],
    skipDuplicates: true,
  });
  if (event.count === 0) return NextResponse.json({ success: true, duplicated: true });

  const stored = await prisma.marketplaceEvent.findUniqueOrThrow({
    where: { marketplaceId_externalEventId: { marketplaceId: MarketplaceType.SHOPIFY, externalEventId: webhookId } },
    select: { id: true },
  });
  // Answer first; reading Shopify can take longer than it waits.
  void processShopifyEvent(stored.id);
  return NextResponse.json({ success: true, eventId: stored.id });
}
