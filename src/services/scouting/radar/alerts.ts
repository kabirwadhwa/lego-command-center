/**
 * Radar alerts. In-app is always on (the "To review" queue). External channels
 * switch on when their environment variables are set:
 *   Slack     SLACK_WEBHOOK_URL
 *   Telegram  TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *   Email     RESEND_API_KEY + ALERT_EMAIL_TO (+ optional ALERT_EMAIL_FROM)
 * A failing channel never stops the scan; its error is returned.
 */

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

export function channelsConfigured(): string[] {
  const c: string[] = [];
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
    `${eur(o.askPrice)} at ${o.seller ?? "?"}${o.country ? ` (${o.country})` : ""} via ${o.source === "BRICKLINK" ? "BrickLink" : "web"} — ${why}`,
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
  const post = async (name: string, url: string, body: unknown, headers: Record<string, string> = {}) => {
    try {
      const res = await fetcher(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) sent.push(name);
      else errors.push(`${name}: HTTP ${res.status}`);
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const slack = process.env.SLACK_WEBHOOK_URL?.trim();
  if (slack) await post("Slack", slack, { text });

  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChat = process.env.TELEGRAM_CHAT_ID?.trim();
  if (tgToken && tgChat)
    await post("Telegram", `https://api.telegram.org/bot${tgToken}/sendMessage`, { chat_id: tgChat, text: text.slice(0, 4000), disable_web_page_preview: true });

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
