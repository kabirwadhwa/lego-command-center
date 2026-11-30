/**
 * Parsing + normalisation of the Vervliet "Collection & Inventory - Mastersheet" (Google Sheet).
 * Source tabs: LOTS (one row per purchase lot line = source of truth for stock),
 * SALES (sales ledger, linked to lots), ENRICHMENT (Brickset catalogue data).
 *
 * Input is always a 2D array of cell values (from Google Sheets API, a CSV export or an .xlsx upload),
 * columns are located by HEADER NAME so column moves in the sheet don't break the sync.
 */

export type Cell = string | number | boolean | Date | null | undefined;
export type Grid = Cell[][];

export const ON_HAND_STATUSES = ["AVAILABLE", "BLOCKED", "DISPLAY", "HOLD", "LISTED_EXTERNAL", "UNSET"] as const;

export interface SyncIssue {
  tab: string;
  row: number; // 1-based sheet row
  ref?: string;
  message: string;
}

export interface LotLine {
  row: number;
  lotId: string;
  key: string; // stable line key: LotID|SetKey|n
  setKey: string; // product setNumber used in the tool
  isCatalogSet: boolean; // false for N/A, MOC, bulk bricks ...
  setName: string | null;
  qtyPurchased: number;
  qtySold: number;
  qtyRemaining: number; // on hand for this line (0 for DELIVERY/SOLD)
  purchaseDate: Date | null;
  supplier: string | null;
  unitCost: number | null; // null = unknown
  vatRegime: string | null;
  invoiceRef: string | null;
  capitalRole: string | null;
  location: string | null;
  status: string; // normalised AvailabilityStatus, "UNSET" when blank
  ownership: "COMPANY" | "PRIVATE";
  notes: string | null;
  remainingComputed: boolean; // QtyRemaining_LotLine empty in the sheet → computed as purchased - sold
}

export interface SaleLine {
  row: number;
  saleId: string;
  saleDate: Date | null;
  channel: string | null;
  orderRef: string | null;
  setKey: string | null;
  lotId: string | null;
  qty: number;
  unitPrice: number;
  fees: number;
  shippingCost: number;
  netRevenue: number | null;
  unitCost: number | null;
  buyer: string | null;
  notes: string | null;
}

export interface EnrichmentRow {
  setKey: string;
  name: string | null;
  theme: string | null;
  subtheme: string | null;
  year: number | null;
  retailPriceEur: number | null;
}

// ---------- primitive normalisers ----------

export function cellText(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}

const EMPTY = new Set(["", "-", "--", "n/a", "na", "n.a", "n.a.", "none", "null", "??", "?", "#n/a", "#ref!", "#value!"]);

/** Parses numbers written as 12, "12", "12,5", "1.234,50", "€ 12,50", "$205,00". Returns null when not a number. */
export function parseNumber(v: Cell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean" || v instanceof Date) return null;
  let s = cellText(v);
  if (EMPTY.has(s.toLowerCase())) return null;
  s = s.replace(/[€$£\s]/g, "").replace(/EUR|USD|GBP/gi, "");
  if (!/^-?[\d.,]+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma > -1) {
    const decimals = s.length - lastComma - 1;
    s = decimals <= 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Dates: JS Date, spreadsheet serial (days since 1899-12-30), ISO, dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy. */
export function parseDate(v: Cell): Date | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") {
    if (v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000));
    return null;
  }
  const s = cellText(v);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return utc(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return utc(+m[3], +m[2], +m[1]); // European day-first
  if (/^\d{5}(\.\d+)?$/.test(s)) return parseDate(Number(s));
  return null;
}

function utc(y: number, mo: number, d: number): Date | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return new Date(Date.UTC(y, mo - 1, d));
}

function textOrNull(v: Cell): string | null {
  const s = cellText(v);
  return s && !EMPTY.has(s.toLowerCase()) ? s : null;
}

function slug(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "ITEM";
}

/**
 * LEGO set / item number → product key. Numbers come in as 10356 or "10356" (sheets store them as numbers),
 * minifig / part ids as text (sw0158). Placeholders (N/A, MOC, blank, dates) are not catalogue items.
 */
export function normaliseSetNumber(v: Cell): string | null {
  if (v instanceof Date || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? String(v) : null;
  const s = cellText(v).replace(/\s+/g, "");
  if (!s || EMPTY.has(s.toLowerCase()) || /^moc$/i.test(s)) return null;
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, "");
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  return s;
}

// ---------- header mapping ----------

function headerIndex(grid: Grid, required: string[]): { row: number; idx: Record<string, number> } | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (let r = 0; r < Math.min(grid.length, 15); r++) {
    const cells = (grid[r] || []).map((c) => norm(cellText(c)));
    if (required.every((h) => cells.includes(norm(h)))) {
      const idx: Record<string, number> = {};
      cells.forEach((c, i) => {
        if (c && idx[c] === undefined) idx[c] = i;
      });
      return { row: r, idx };
    }
  }
  return null;
}

function getter(idx: Record<string, number>) {
  return (row: Cell[], header: string): Cell => {
    const i = idx[header.toLowerCase().replace(/[^a-z0-9]/g, "")];
    return i === undefined ? null : row[i];
  };
}

// ---------- LOTS ----------

const STATUS_ALIASES: Record<string, string> = { AVAILABLESTATUS: "UNSET", AVAILABILITYSTATUS: "UNSET" };

export function parseLots(grid: Grid): { lines: LotLine[]; issues: SyncIssue[] } {
  const issues: SyncIssue[] = [];
  const h = headerIndex(grid, ["LotID", "SetNumber", "QtyPurchased"]);
  if (!h) throw new Error('LOTS tab: header row with "LotID", "SetNumber" and "QtyPurchased" not found.');
  const g = getter(h.idx);
  const lines: LotLine[] = [];
  const seen = new Map<string, number>();

  for (let r = h.row + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    if (!row.some((c) => cellText(c) !== "")) continue;
    const sheetRow = r + 1;
    const lotIdRaw = textOrNull(g(row, "LotID"));
    const setNum = normaliseSetNumber(g(row, "SetNumber"));
    const name = textOrNull(g(row, "SetName"));
    const qty = parseNumber(g(row, "QtyPurchased"));
    const ref = lotIdRaw ?? `row ${sheetRow}`;

    if (!setNum && !name) {
      if (qty) issues.push({ tab: "LOTS", row: sheetRow, ref, message: "No set number and no name: line skipped." });
      continue;
    }
    if (qty === null || qty <= 0 || !Number.isInteger(qty)) {
      issues.push({ tab: "LOTS", row: sheetRow, ref, message: `QtyPurchased "${cellText(g(row, "QtyPurchased"))}" is not a positive whole number: line skipped.` });
      continue;
    }

    const lotId = lotIdRaw ?? `NOLOT-${setNum ?? slug(name!)}`;
    if (!lotIdRaw) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `Missing LotID: grouped under ${lotId}.` });

    const setKey = setNum ?? `ITEM-${lotId}-${slug(name!)}`;
    if (!setNum) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `No valid set number ("${cellText(g(row, "SetNumber"))}"): stored as non-catalogue item ${setKey}.` });

    const rawStatus = cellText(g(row, "AvailabilityStatus")).toUpperCase().replace(/\s+/g, "_");
    const status = STATUS_ALIASES[rawStatus.replace(/_/g, "")] ?? (rawStatus || "UNSET");
    const known = [...ON_HAND_STATUSES, "SOLD", "DELIVERY"] as string[];
    if (!known.includes(status)) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `Unknown status "${status}": treated as in stock.` });

    const ownRaw = cellText(g(row, "Ownership")).toUpperCase();
    const ownership: "COMPANY" | "PRIVATE" = ownRaw.startsWith("PRIV") ? "PRIVATE" : "COMPANY";
    if (!ownRaw) issues.push({ tab: "LOTS", row: sheetRow, ref, message: "Ownership blank: treated as COMPANY." });

    const costCell = g(row, "UnitCost");
    let unitCost = parseNumber(costCell);
    if (unitCost !== null && unitCost < 0) unitCost = null;
    if (unitCost === null && textOrNull(costCell) !== null) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `UnitCost "${cellText(costCell)}" not a number: cost unknown.` });
    if (/\$|£/.test(cellText(costCell))) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `UnitCost "${cellText(costCell)}" is not in EUR: imported as-is.` });

    let sold = parseNumber(g(row, "QtySold_LotLine")) ?? 0;
    if (!Number.isInteger(sold) || sold < 0) {
      issues.push({ tab: "LOTS", row: sheetRow, ref, message: `QtySold_LotLine "${cellText(g(row, "QtySold_LotLine"))}" invalid (formula error?): treated as 0.` });
      sold = 0;
    }
    const remainingCell = parseNumber(g(row, "QtyRemaining_LotLine"));
    const remainingComputed = remainingCell === null || !Number.isInteger(remainingCell) || remainingCell < 0;
    let remaining: number = remainingComputed ? Math.max(0, qty - sold) : (remainingCell as number);
    if (remaining > qty) {
      issues.push({ tab: "LOTS", row: sheetRow, ref, message: `QtyRemaining ${remaining} > QtyPurchased ${qty}: capped.` });
      remaining = qty;
    }

    let onHand = remaining;
    if (status === "DELIVERY") onHand = 0;
    if (status === "SOLD") {
      if (remaining > 0) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `Status SOLD but ${remaining} remaining (sale not logged in SALES?): treated as 0 on hand.` });
      onHand = 0;
    }

    const date = parseDate(g(row, "PurchaseDate"));
    if (!date && cellText(g(row, "PurchaseDate"))) issues.push({ tab: "LOTS", row: sheetRow, ref, message: `PurchaseDate "${cellText(g(row, "PurchaseDate"))}" not a date.` });

    const pair = `${lotId}|${setKey}`;
    const n = (seen.get(pair) ?? 0) + 1;
    seen.set(pair, n);

    lines.push({
      row: sheetRow,
      lotId,
      key: `${pair}|${n}`,
      setKey,
      isCatalogSet: !!setNum,
      setName: name,
      qtyPurchased: qty,
      qtySold: sold,
      qtyRemaining: onHand,
      purchaseDate: date,
      supplier: textOrNull(g(row, "Supplier")),
      unitCost,
      vatRegime: textOrNull(g(row, "VAT_Regime"))?.toUpperCase() ?? null,
      invoiceRef: textOrNull(g(row, "Invoice")),
      capitalRole: textOrNull(g(row, "CapitalRole"))?.toUpperCase() ?? null,
      location: textOrNull(g(row, "Location")),
      status,
      ownership,
      notes: textOrNull(g(row, "Notes")),
      remainingComputed,
    });
  }
  return { lines, issues };
}

// ---------- SALES ----------

export function parseSales(grid: Grid): { lines: SaleLine[]; issues: SyncIssue[] } {
  const issues: SyncIssue[] = [];
  const h = headerIndex(grid, ["SaleID", "SaleDate", "SetNumber", "QtySold"]);
  if (!h) throw new Error('SALES tab: header row with "SaleID", "SaleDate", "SetNumber", "QtySold" not found.');
  const g = getter(h.idx);
  const lines: SaleLine[] = [];
  for (let r = h.row + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    if (!row.some((c) => cellText(c) !== "")) continue;
    const sheetRow = r + 1;
    const saleId = textOrNull(g(row, "SaleID"));
    const qty = parseNumber(g(row, "QtySold"));
    const price = parseNumber(g(row, "UnitSalePrice"));
    if (!saleId || !qty || qty <= 0) {
      issues.push({ tab: "SALES", row: sheetRow, ref: saleId ?? undefined, message: "Missing SaleID or quantity: sale line skipped." });
      continue;
    }
    if (price === null) {
      issues.push({ tab: "SALES", row: sheetRow, ref: saleId, message: "UnitSalePrice empty: imported with price 0 (fill it in the sheet)." });
    }
    lines.push({
      row: sheetRow,
      saleId,
      saleDate: parseDate(g(row, "SaleDate")),
      channel: textOrNull(g(row, "Channel")),
      orderRef: textOrNull(g(row, "OrderRef")),
      setKey: normaliseSetNumber(g(row, "SetNumber")),
      lotId: textOrNull(g(row, "LotID")),
      qty: Math.round(qty),
      unitPrice: price ?? 0,
      fees: parseNumber(g(row, "Fees")) ?? 0,
      shippingCost: parseNumber(g(row, "ShippingCost")) ?? 0,
      netRevenue: parseNumber(g(row, "NetRevenue")),
      unitCost: parseNumber(g(row, "UnitCost")),
      buyer: textOrNull(g(row, "Buyer Name")),
      notes: textOrNull(g(row, "Notes")),
    });
  }
  return { lines, issues };
}

// ---------- ENRICHMENT ----------

export function parseEnrichment(grid: Grid): EnrichmentRow[] {
  const h = headerIndex(grid, ["SetNumber", "Theme"]);
  if (!h) return [];
  const g = getter(h.idx);
  const out: EnrichmentRow[] = [];
  for (let r = h.row + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    const setKey = normaliseSetNumber(g(row, "SetNumber"));
    if (!setKey) continue;
    out.push({
      setKey,
      name: textOrNull(g(row, "Name")),
      theme: textOrNull(g(row, "Theme")),
      subtheme: textOrNull(g(row, "Subtheme")),
      year: parseNumber(g(row, "Year")),
      retailPriceEur: parseNumber(g(row, "RetailPrice_EUR")),
    });
  }
  return out;
}

export function channelToMarketplace(channel: string | null): "SHOPIFY" | "BOL" | "CATAWIKI" | "BRICKLINK" | "EBAY" | null {
  const c = (channel || "").toLowerCase();
  if (c.includes("catawiki")) return "CATAWIKI";
  if (c.includes("shopify") || c.includes("brickworld") || c.includes("web")) return "SHOPIFY";
  if (c.includes("bol")) return "BOL";
  if (c.includes("bricklink")) return "BRICKLINK";
  if (c.includes("ebay")) return "EBAY";
  return null;
}
