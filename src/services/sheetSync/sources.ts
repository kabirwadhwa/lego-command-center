import { createSign } from "crypto";
import { prisma } from "@/lib/prisma";
import { Grid } from "./parse";

/**
 * Reading the live Google Sheet. Three ways, in order of preference:
 *  1. Service account (private sheet): GOOGLE_SERVICE_ACCOUNT_JSON env (raw JSON or base64); share the sheet
 *     with the service account e-mail as Viewer.
 *  2. API key (sheet shared "anyone with the link can view"): GOOGLE_SHEETS_API_KEY env.
 *  3. CSV links per tab (File → Share → Publish to web → tab → CSV, or a normal tab URL with gid=...).
 */

export function extractSpreadsheetId(input: string | null | undefined): string | null {
  const s = (input || "").trim();
  if (!s) return null;
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (m) return m[1];
  return /^[a-zA-Z0-9-_]{20,}$/.test(s) ? s : null;
}

function serviceAccount(): { client_email: string; private_key: string } | null {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const j = JSON.parse(text);
    if (j.client_email && j.private_key) return { client_email: j.client_email, private_key: j.private_key };
  } catch {
    /* fall through */
  }
  throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is set but is not a valid service-account key.");
}

export function serviceAccountEmail(): string | null {
  try {
    return serviceAccount()?.client_email ?? null;
  } catch {
    return null;
  }
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

async function accessToken(sa: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const jwt = `${header}.${claims}.${b64url(signer.sign(sa.private_key))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`Google auth failed (${res.status}): ${j.error_description || j.error || "unknown"}`);
  return j.access_token;
}

async function readTabViaApi(spreadsheetId: string, tab: string, auth: { token?: string; key?: string }, optional: boolean): Promise<Grid | null> {
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(tab)}`);
  url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
  url.searchParams.set("dateTimeRenderOption", "SERIAL_NUMBER");
  if (auth.key) url.searchParams.set("key", auth.key);
  const res = await fetch(url, { headers: auth.token ? { Authorization: `Bearer ${auth.token}` } : {} });
  if (res.status === 400 && optional) return null; // tab missing
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = j?.error?.message || res.statusText;
    if (res.status === 403) throw new Error(`No access to the sheet (${msg}). Share it with the service account or make it link-viewable.`);
    throw new Error(`Reading tab ${tab} failed (${res.status}): ${msg}`);
  }
  return (j.values ?? []) as Grid;
}

/** Turns a normal tab URL (…/edit#gid=123) into its CSV export URL; published/export URLs pass through. */
export function toCsvUrl(url: string): string {
  const u = url.trim();
  if (/output=csv|format=csv|tqx=out:csv/.test(u)) return u;
  const id = extractSpreadsheetId(u);
  const gid = u.match(/[#&?]gid=(\d+)/)?.[1];
  if (id && gid) return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
  return u;
}

export function parseCsv(text: string): Grid {
  const rows: Grid = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function readCsv(url: string): Promise<Grid> {
  const res = await fetch(toCsvUrl(url), { redirect: "follow" });
  const text = await res.text();
  if (!res.ok) throw new Error(`CSV download failed (${res.status}).`);
  if (/^\s*<(!doctype|html)/i.test(text)) throw new Error("The CSV link returned a web page (login?). Publish the tab to the web as CSV or use the service account.");
  return parseCsv(text);
}

export async function fetchSheetTabs(): Promise<{ lots: Grid; sales: Grid | null; enrichment: Grid | null; source: string }> {
  const cfg = await prisma.sheetSync.findUnique({ where: { id: "default" } });
  const id = extractSpreadsheetId(cfg?.spreadsheetId);
  const sa = serviceAccount();
  const key = process.env.GOOGLE_SHEETS_API_KEY;

  if (id && (sa || key)) {
    const auth = sa ? { token: await accessToken(sa) } : { key };
    const lots = await readTabViaApi(id, "LOTS", auth, false);
    const [sales, enrichment] = await Promise.all([readTabViaApi(id, "SALES", auth, true), readTabViaApi(id, "ENRICHMENT", auth, true)]);
    return { lots: lots!, sales, enrichment, source: sa ? "Google Sheets API (service account)" : "Google Sheets API (key)" };
  }
  if (cfg?.lotsCsvUrl) {
    const [lots, sales, enrichment] = await Promise.all([
      readCsv(cfg.lotsCsvUrl),
      cfg.salesCsvUrl ? readCsv(cfg.salesCsvUrl) : Promise.resolve(null),
      cfg.enrichmentCsvUrl ? readCsv(cfg.enrichmentCsvUrl) : Promise.resolve(null),
    ]);
    return { lots, sales, enrichment, source: "Google Sheet CSV links" };
  }
  if (id) throw new Error("Spreadsheet set, but no credentials: add GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SHEETS_API_KEY) in Railway, or use CSV links.");
  throw new Error("Google Sheet not connected yet. Fill in the connection settings first.");
}
