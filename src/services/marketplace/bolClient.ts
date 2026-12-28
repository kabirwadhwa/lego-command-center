/**
 * bol Retailer API client (v10 orders & shipments, v11 offers). The only thing
 * it changes on bol is the stock of an offer.
 * https://api.bol.com/retailer/public/Retailer-API/
 *
 * Customer names and addresses are part of bol's answers. The types below
 * leave them out on purpose: the tool does not store or show them.
 */

const TOKEN_URL = "https://login.bol.com/token";
const API_BASE = "https://api.bol.com/retailer";
const MEDIA_TYPE = "application/vnd.retailer.v10+json";
const OFFER_MEDIA_TYPE = "application/vnd.retailer.v11+json"; // v10 offers stop on 1 February 2027
const MIN_GAP_MS = 300; // bol allows 4 calls per second
const PAGE_SIZE = 50;
const MAX_PAGES = 40;
const MAX_OFFER_PAGES = 100;

export interface BolReducedOrder {
  orderId: string;
  orderPlacedDateTime?: string;
}

export interface BolOrderItem {
  orderItemId: string;
  cancellationRequest?: boolean;
  fulfilment?: { method?: string; latestDeliveryDate?: string; exactDeliveryDate?: string };
  offer?: { offerId?: string; reference?: string };
  product?: { ean?: string; title?: string };
  quantity: number;
  quantityShipped?: number;
  quantityCancelled?: number;
  unitPrice?: number; // including VAT
  totalPrice?: number; // what the customer paid for this line, including VAT
  commission?: number; // for the whole line
}

export interface BolOrder {
  orderId: string;
  orderPlacedDateTime: string;
  orderItems: BolOrderItem[];
}

export interface BolReducedShipment {
  shipmentId: string;
  shipmentDateTime?: string;
}

export interface BolShipment {
  shipmentId: string;
  order?: { orderId?: string };
  shipmentItems?: { product?: { title?: string } }[];
  transport?: { transportEvents?: { eventCode: string; eventDateTime?: string }[] };
}

export interface BolOffer {
  offerId: string;
  ean: string;
  reference?: string;
  condition?: { category?: string };
  fulfilment?: { method?: string };
  /** `amount` is what we said we have; `correctedStock` is that without open and handled orders. */
  stock?: { amount: number; correctedStock?: number; managedByRetailer?: boolean };
}

export class BolApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "BolApiError";
  }
}

/** Units of a line that were not cancelled. */
export const keptQty = (i: BolOrderItem) => Math.max(0, i.quantity - (i.quantityCancelled ?? 0));

export function orderTotals(order: BolOrder): { gross: number; fees: number | null; cancelled: boolean } {
  const cancelled = order.orderItems.length > 0 && order.orderItems.every((i) => keptQty(i) === 0);
  let gross = 0;
  let fees: number | null = 0;
  for (const i of order.orderItems) {
    // A fully cancelled order keeps its original value; its status says it did not count.
    const share = cancelled ? 1 : i.quantity > 0 ? keptQty(i) / i.quantity : 0;
    gross += (i.totalPrice ?? (i.unitPrice ?? 0) * i.quantity) * share;
    if (cancelled) continue;
    if (i.commission === undefined || i.commission === null) fees = null; // never invent a fee
    else if (fees !== null) fees += i.commission * share;
  }
  return { gross, fees, cancelled };
}

export function bolEnvConfigured(): boolean {
  return !!process.env.BOL_CLIENT_ID?.trim() && !!process.env.BOL_CLIENT_SECRET?.trim();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BolClient {
  private token: { value: string; expiresAt: number } | null = null;
  private lastCallAt = 0;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly gapMs = MIN_GAP_MS
  ) {}

  /** Tokens last about 5 minutes and must be reused: bol blocks callers that ask too often. */
  async authenticate(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 20_000) return this.token.value;
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new BolApiError(
        res.status,
        res.status === 401 ? "bol refused the API keys (401). Check BOL_CLIENT_ID and BOL_CLIENT_SECRET." : `bol login failed: HTTP ${res.status}`
      );
    }
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 299) * 1000 };
    return body.access_token;
  }

  private get<T>(path: string, query: Record<string, string | number | undefined> = {}, mediaType = MEDIA_TYPE): Promise<T | null> {
    return this.call<T>("GET", path, query, mediaType);
  }

  private async call<T>(
    method: "GET" | "PATCH",
    path: string,
    query: Record<string, string | number | undefined>,
    mediaType: string,
    body?: unknown
  ): Promise<T | null> {
    const url = new URL(`${API_BASE}${path}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));

    for (let attempt = 1; ; attempt++) {
      const wait = this.lastCallAt + this.gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastCallAt = Date.now();
      const res = await fetch(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${await this.authenticate()}`,
          Accept: mediaType,
          ...(body === undefined ? {} : { "Content-Type": mediaType }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 204) return null;
      if (res.ok) return (await res.json()) as T;
      if (res.status === 404 && method === "GET") return null;
      if (res.status === 401) this.token = null;
      const retryable = res.status === 401 || res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= 3) throw new BolApiError(res.status, `bol ${path.split("/")[1]}: HTTP ${res.status}`);
      if (res.status !== 401) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : attempt * 1000, 60_000));
      }
    }
  }

  /** Orders bol- or self-shipped. Without a filter: open ones plus those handled in the last 48 hours. */
  async listOrders(filter: { changedWithinMinutes?: number; changedOn?: string } = {}): Promise<BolReducedOrder[]> {
    const out: BolReducedOrder[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await this.get<{ orders?: BolReducedOrder[] }>("/orders", {
        page,
        "fulfilment-method": "ALL",
        status: "ALL",
        "change-interval-minute": filter.changedWithinMinutes,
        "latest-change-date": filter.changedOn,
      });
      const orders = body?.orders ?? [];
      out.push(...orders);
      if (orders.length < PAGE_SIZE) break;
    }
    return out;
  }

  getOrder(orderId: string): Promise<BolOrder | null> {
    return this.get<BolOrder>(`/orders/${encodeURIComponent(orderId)}`);
  }

  /** Newest first. */
  async listShipments(page: number): Promise<BolReducedShipment[]> {
    const body = await this.get<{ shipments?: BolReducedShipment[] }>("/shipments", { page, "fulfilment-method": "FBR" });
    return body?.shipments ?? [];
  }

  getShipment(shipmentId: string): Promise<BolShipment | null> {
    return this.get<BolShipment>(`/shipments/${encodeURIComponent(shipmentId)}`);
  }

  /** All our own offers. */
  async listOffers(): Promise<BolOffer[]> {
    const out: BolOffer[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_OFFER_PAGES; page++) {
      const body = await this.get<{ offers?: BolOffer[]; page?: { nextCursor?: string | null } }>("/offers", { "page-size": 100, cursor }, OFFER_MEDIA_TYPE);
      out.push(...(body?.offers ?? []));
      cursor = body?.page?.nextCursor ?? undefined;
      if (!cursor) break;
    }
    return out;
  }

  getOffer(offerId: string): Promise<BolOffer | null> {
    return this.get<BolOffer>(`/offers/${encodeURIComponent(offerId)}`, {}, OFFER_MEDIA_TYPE);
  }

  /** Changes only the stock of the offer; price, texts and delivery stay as they are. */
  async setOfferStock(offerId: string, amount: number): Promise<void> {
    await this.call("PATCH", `/offers/${encodeURIComponent(offerId)}`, {}, OFFER_MEDIA_TYPE, { stock: { amount } });
  }
}

let envClient: BolClient | null = null;
/** One client for the whole server, so its token and its pace are shared. */
export function envBolClient(): BolClient {
  if (!bolEnvConfigured()) throw new Error("bol is not configured. Add BOL_CLIENT_ID and BOL_CLIENT_SECRET in Railway.");
  envClient ??= new BolClient(process.env.BOL_CLIENT_ID!.trim(), process.env.BOL_CLIENT_SECRET!.trim());
  return envClient;
}
