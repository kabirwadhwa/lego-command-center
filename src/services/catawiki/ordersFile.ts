/**
 * Reads Catawiki's seller export (Orders page > Export data).
 * Runs in the browser, so buyer names, addresses, emails and phone numbers
 * never leave the computer: only the columns listed here are used.
 */

export type CatawikiStatus =
  | "WAITING_PAYMENT" // sold, buyer has not paid yet
  | "UNPAID" // cancelled because the buyer never paid
  | "CANCELLED"
  | "READY_TO_SHIP"
  | "SHIPPED"
  | "DELIVERED"
  | "PICKED_UP"
  | "OTHER"; // a paid order with a status we do not know yet

export interface CatawikiRow {
  objectNumber: string;
  title: string;
  auction: string | null;
  auctionEnd: string;
  orderNumber: string | null;
  orderDate: string | null;
  status: CatawikiStatus;
  cancellationReason: string | null;
  country: string | null;
  bid: number;
  shipping: number;
  commission: number | null;
  payout: number | null;
  payoutPlanned: string | null;
  payoutDate: string | null;
  paidOut: boolean;
}

export type FileCell = string | number | boolean | Date | null | undefined;

/** Catawiki names the columns in the account's language: English, Dutch. */
const COLUMNS = {
  title: ["Object name", "Objectnaam"],
  objectNumber: ["Object number", "Objectnummer"],
  auction: ["Auction", "Veiling"],
  auctionEnd: ["Auction end date", "Einddatum veiling"],
  status: ["Order status", "Bestelstatus"],
  reason: ["Cancellation reason", "Reden annulering"],
  orderDate: ["Order date", "Besteldatum"],
  orderNumber: ["Order", "Bestelling"],
  country: ["ISO Country code", "ISO-landcode"],
  bid: ["Highest bid", "Hoogste bod"],
  shipping: ["Shipping costs", "Verzendkosten"],
  paymentStatus: ["Payment status", "Betalingsstatus"],
  payout: ["Payment", "Uitbetaling"],
  payoutPlanned: ["Payment planned", "Betaling gepland"],
  payoutDate: ["Payment date", "Betaaldatum"],
  commission: ["Commission (incl. VAT)", "Commissie (incl. btw)"],
} as const;

const STATUSES: Record<string, CatawikiStatus> = {
  "ready to ship": "READY_TO_SHIP",
  shipped: "SHIPPED",
  delivered: "DELIVERED",
  "picked up": "PICKED_UP",
  cancelled: "CANCELLED",
  "klaar om te verzenden": "READY_TO_SHIP",
  "klaar voor verzending": "READY_TO_SHIP",
  verzonden: "SHIPPED",
  bezorgd: "DELIVERED",
  afgehaald: "PICKED_UP",
  geannuleerd: "CANCELLED",
};

const text = (v: FileCell) => (v === null || v === undefined ? "" : String(v).trim());

/** Excel day number -> ISO time. The file's times are UTC. */
function date(v: FileCell): string | null {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number" && v > 0) return new Date(Math.round((v - 25569) * 86400) * 1000).toISOString();
  const s = text(v);
  if (!s) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function amount(v: FileCell): number | null {
  if (typeof v === "number") return v;
  const s = text(v);
  const n = s ? Number(s.replace(",", ".")) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** "Orders_1798313510_f69da2c.xlsx" or "Bestellingen_..." -> when it was exported. */
export function exportTime(fileName: string): string | null {
  const m = /_(\d{10})_/.exec(fileName);
  return m ? new Date(Number(m[1]) * 1000).toISOString() : null;
}

export function parseOrdersFile(grid: FileCell[][]): { rows: CatawikiRow[]; unknownStatuses: string[]; skipped: number } {
  const header = (grid[0] ?? []).map((c) => text(c).toLowerCase());
  const at = {} as Record<keyof typeof COLUMNS, number>;
  const missing: string[] = [];
  const lang = header.includes(COLUMNS.objectNumber[1].toLowerCase()) ? 1 : 0;
  for (const [key, names] of Object.entries(COLUMNS) as [keyof typeof COLUMNS, readonly [string, string]][]) {
    at[key] = header.indexOf(names[lang].toLowerCase());
    if (at[key] < 0) missing.push(names[lang]);
  }
  if (missing.length === Object.keys(COLUMNS).length) throw new Error("This is not a Catawiki export. Use the file from Catawiki's Orders page, with Catawiki set to English or Dutch.");
  if (missing.length) throw new Error(`Catawiki changed this file: the column${missing.length > 1 ? "s" : ""} ${missing.join(", ")} can't be found.`);

  const rows: CatawikiRow[] = [];
  const seen = new Set<string>();
  const unknown = new Set<string>();
  let skipped = 0;
  for (const line of grid.slice(1)) {
    if (!line?.some((c) => text(c) !== "")) continue;
    const get = (k: keyof typeof COLUMNS) => line[at[k]];
    const objectNumber = text(get("objectNumber"));
    const auctionEnd = date(get("auctionEnd"));
    const bid = amount(get("bid"));
    if (!/^\d+$/.test(objectNumber) || !auctionEnd || bid === null) {
      skipped++;
      continue;
    }
    if (seen.has(objectNumber)) throw new Error("This looks like the Payments export. Use the file from Catawiki's Orders page: it has every order.");
    seen.add(objectNumber);

    const rawStatus = text(get("status"));
    const reason = text(get("reason")) || null;
    const orderNumber = text(get("orderNumber")) || null;
    let status: CatawikiStatus;
    if (rawStatus) {
      status = STATUSES[rawStatus.toLowerCase()] ?? "OTHER";
      if (status === "OTHER") unknown.add(rawStatus);
    } else if (reason) status = /payment request expired/i.test(reason) ? "UNPAID" : "CANCELLED";
    else status = orderNumber ? "OTHER" : "WAITING_PAYMENT";

    rows.push({
      objectNumber,
      title: text(get("title")),
      auction: text(get("auction")) || null,
      auctionEnd,
      orderNumber,
      orderDate: date(get("orderDate")),
      status,
      cancellationReason: reason,
      country: text(get("country")) || null,
      bid,
      shipping: amount(get("shipping")) ?? 0,
      commission: amount(get("commission")),
      payout: amount(get("payout")),
      payoutPlanned: date(get("payoutPlanned")),
      payoutDate: date(get("payoutDate")),
      paidOut: text(get("paymentStatus")).toLowerCase() === (lang ? "betaald" : "paid"),
    });
  }
  if (rows.length === 0) throw new Error("There are no orders in this file.");
  return { rows, unknownStatuses: [...unknown], skipped };
}

/* ------------------------------------------------------------------ */
/* Titles                                                              */
/* ------------------------------------------------------------------ */

export interface TitleSets {
  sets: string[];
  /** How many of the set were in the lot ("2x 31205"); 1 for bundles. */
  units: number;
  condition: "NEW" | "USED" | null;
}

const isYear = (n: string) => /^(19|20)\d\d$/.test(n);

/**
 * Set numbers in an object title. Most titles read "LEGO Set - 10312 - Icons - ...".
 * Otherwise 5 to 7 digit numbers count, and 4 digit ones only when the
 * catalogue knows them: "BMW M 1000 RR" is not set 1000.
 */
export function readTitle(title: string, inCatalogue: (setNumber: string) => boolean): TitleSets {
  const condition = /\bused?d?\b|\d\s*%\s*complete/i.test(title) ? "USED" : /\bMISB\b|\bsealed\b|\bnew\b(?! york)/i.test(title) ? "NEW" : null;
  const lead = /^\s*lego\s+set\s*[-–]\s*(\d{4,7})\s*[-–]/i.exec(title)?.[1];
  let sets: string[] = [];
  if (lead && !isYear(lead)) sets = [lead];
  else {
    for (const m of title.matchAll(/(?<!\d)\d{4,7}(?!\d)/g)) {
      const n = m[0];
      if (sets.includes(n) || (n.length === 4 && (isYear(n) || !inCatalogue(n)))) continue;
      sets.push(n);
    }
  }
  let units = 1;
  if (sets.length === 1) {
    const m = new RegExp(`(?:\\b(\\d{1,2})\\s*x\\s*(?:lego\\s+set\\s+)?${sets[0]}(?!\\d))|(?:${sets[0]}[^\\d]{0,3}\\bx\\s*(\\d{1,2})\\b)`, "i").exec(title);
    units = Math.max(1, Number(m?.[1] ?? m?.[2] ?? 1));
  }
  return { sets, units, condition };
}

/** "60404, 60386" typed by a person. */
export function parseManualSets(input: string): string[] {
  return [...new Set(input.split(/[\s,;+&]+/).map((s) => s.trim().replace(/-1$/, "")).filter(Boolean))];
}

/** The products an object is about: none unless every set in it is known. */
export function matchSets<P>(o: { title: string; manualSets: string | null }, bySet: Map<string, P>): { title: TitleSets; units: number; found: P[] } {
  const title = readTitle(o.title, (s) => bySet.has(s));
  const sets = o.manualSets ? parseManualSets(o.manualSets) : title.sets;
  const found = sets.map((s) => bySet.get(s)).filter((p) => p !== undefined);
  return { title, units: sets.length === 1 ? title.units : 1, found: sets.length > 0 && found.length === sets.length ? found : [] };
}

export const isSold = (s: string) => !["WAITING_PAYMENT", "UNPAID", "CANCELLED"].includes(s);
