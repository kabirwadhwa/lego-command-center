/**
 * Radar alerts. In-app is always on (the "To review" queue). External channels
 * switch on when their environment variables are set (phones when registered):
 *   Phone     every phone registered on the /phone page
 *   Slack     SLACK_WEBHOOK_URL
 *   Telegram  TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *   Email     RESEND_API_KEY + ALERT_EMAIL_TO (+ optional ALERT_EMAIL_FROM)
 * A failing channel never stops the scan; its error is returned.
 */

import prisma from "@/lib/prisma";
import { PUSH_ROLES, sendPush } from "@/services/notifications/pushService";

export interface AlertOffer {
  setNumber: string;
  name: string | null;
  seller: string | null;
  country: string | null;
  source: string;
  askPrice: number;
  referencePrice: number | null;
  discountPct: number | null;
  expectedProfit: number | null;
  verdict: string;
  confidence: string;
  url: string | null;
  why: "NEW" | "PRICE_DROP";
  previousPrice?: number | null;
}

export async function channelsConfigured(): Promise<string[]> {
  const c: string[] = [];
  const phones = await prisma.pushSubscription.count({ where: { user: { status: "ACTIVE", role: { in: PUSH_ROLES } } } });
  if (phones > 0) c.push(phones === 1 ? "Phone" : `Phone (${phones})`);
  if (process.env.SLACK_WEBHOOK_URL?.trim()) c.push("Slack");
  if (process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()) c.push("Telegram");
  if (process.env.RESEND_API_KEY?.trim() && process.env.ALERT_EMAIL_TO?.trim()) c.push("Email");
  return c;
}

const eur = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `€${n.toFixed(2)}`);

export function formatOffer(o: AlertOffer): string {
  const why = o.why === "PRICE_DROP" && o.previousPrice ? `price drop from ${eur(o.previousPrice)}` : "new";
  return [
    `${o.verdict} · ${o.setNumber}${o.name ? ` ${o.name}` : ""}`,
    `${eur(o.askPrice)} at ${o.seller ?? "?"}${o.country ? ` (${o.country})` : ""} via ${o.source === "BRICKLINK" ? "BrickLink" : o.source === "ADS" ? "private ad" : "web"} — ${why}`,
    `ref ${eur(o.referencePrice)} · ${o.discountPct !== null ? `${o.discountPct.toFixed(1)}% under` : "—"} · profit/unit ${eur(o.expectedProfit)} · ${o.confidence} confidence`,
    o.url ?? "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatMessage(title: string, offers: AlertOffer[], appUrl?: string | null): string {
  const body = offers.map(formatOffer).join("\n\n");
  const link = appUrl ? `\n\nReview: ${appUrl.replace(/\/$/, "")}/scouting` : "";
  return `${title}\n\n${body}${link}\n\nNothing is bought automatically — approve or reject in Scouting.`;
}

/** Splits a long message between offers, so no channel cuts an offer in half. */
export function chunkMessage(text: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const part of text.split("\n\n").map((p) => p.slice(0, max))) {
    if (cur && cur.length + 2 + part.length > max) {
      out.push(cur);
      cur = part;
    } else cur = cur ? `${cur}\n\n${part}` : part;
  }
  return cur ? [...out, cur] : out;
}

/** What fits on a phone's lock screen. */
export function pushText(title: string, offers: AlertOffer[]): { title: string; body: string } {
  const line = (o: AlertOffer) => `${o.setNumber}${o.name ? ` ${o.name}` : ""}: ${eur(o.askPrice)} at ${o.seller ?? "?"}${o.expectedProfit !== null ? `, profit ${eur(o.expectedProfit)}` : ""}`;
  const more = offers.length > 3 ? `\n+${offers.length - 3} more` : "";
  return { title, body: offers.slice(0, 3).map(line).join("\n") + more };
}

export async function sendAlert(
  title: string,
  offers: AlertOffer[],
  fetcher: typeof fetch = fetch
): Promise<{ sent: string[]; errors: string[] }> {
  const sent: string[] = [];
  const errors: string[] = [];
  if (offers.length === 0) return { sent, errors };
  const appUrl = process.env.APP_URL || process.env.NEXTAUTH_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null);
  const text = formatMessage(title, offers, appUrl);
  if ((await sendPush({ ...pushText(title, offers), tag: "scouting", url: "/scouting" })) > 0) sent.push("Phone");
  const post = async (name: string, url: string, body: unknown, headers: Record<string, string> = {}): Promise<boolean> => {
    try {
      const res = await fetcher(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok && !sent.includes(name)) sent.push(name);
      if (!res.ok) errors.push(`${name}: HTTP ${res.status}`);
      return res.ok;
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  const slack = process.env.SLACK_WEBHOOK_URL?.trim();
  if (slack) await post("Slack", slack, { text });

  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChat = process.env.TELEGRAM_CHAT_ID?.trim();
  if (tgToken && tgChat) {
    for (const part of chunkMessage(text, 4000))
      if (!(await post("Telegram", `https://api.telegram.org/bot${tgToken}/sendMessage`, { chat_id: tgChat, text: part, disable_web_page_preview: true }))) break;
  }

  const resend = process.env.RESEND_API_KEY?.trim();
  const to = process.env.ALERT_EMAIL_TO?.trim();
  if (resend && to)
    await post(
      "Email",
      "https://api.resend.com/emails",
      {
        from: process.env.ALERT_EMAIL_FROM?.trim() || "LEGO Radar <onboarding@resend.dev>",
        to: to.split(/[,;\s]+/).filter(Boolean),
        subject: title,
        text,
      },
      { Authorization: `Bearer ${resend}` }
    );
  return { sent, errors };
}
