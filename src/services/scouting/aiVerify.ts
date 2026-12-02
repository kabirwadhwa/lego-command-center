/**
 * Second opinion on a page-verified offer by an AI model (Claude), reading
 * the same page text a person would see. Runs only when ANTHROPIC_API_KEY is
 * set. The AI can only REJECT or CONFIRM an offer the structured data already
 * proved — it never introduces a price of its own.
 */

export interface AiCheck {
  status: "CONFIRMED" | "REJECTED" | "SKIPPED";
  reason: string;
  model: string | null;
}

export function aiEnabled(): boolean {
  return !!process.env.ANTHROPIC_API_KEY?.trim();
}

/** Visible text of a page, scripts/styles removed, collapsed. */
export function visibleText(html: string, max = 7000): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&euro;/g, "€")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export async function aiVerifyOffer(params: {
  setNumber: string;
  setName: string | null;
  url: string;
  pageTitle: string | null;
  pageText: string;
  claimedPrice: number;
  claimedAvailability: string;
}): Promise<AiCheck> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) return { status: "SKIPPED", reason: "AI check off (no ANTHROPIC_API_KEY)", model: null };
  const model = process.env.SCOUT_AI_MODEL?.trim() || "claude-haiku-4-5";
  const prompt = `You verify LEGO buying offers for a reseller. Answer ONLY with JSON.

Set wanted: LEGO ${params.setNumber}${params.setName ? ` "${params.setName}"` : ""}, new and sealed.
Page URL: ${params.url}
Page title: ${params.pageTitle ?? "(none)"}
Price the shop's structured data states: EUR ${params.claimedPrice.toFixed(2)}, availability ${params.claimedAvailability}.

Page text (truncated):
"""${params.pageText}"""

Check, using only the page text:
1. Is this page a product page selling exactly set ${params.setNumber} (not a different set, a minifigure, parts, instructions, a bundle, or a list of products)?
2. Is it offered new/sealed (not used, opened, incomplete or "box damaged" unless said to be sealed)?
3. Does the page text show EUR ${params.claimedPrice.toFixed(2)} (allow different formatting) as the price of this item?
4. Does the page say it can be ordered now?

Reply exactly: {"same_set":true|false,"new_sealed":true|false|null,"price_matches":true|false|null,"orderable":true|false|null,"reason":"<max 20 words>"}`;

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: 200, messages: [{ role: "user", content: prompt }] }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) return { status: "SKIPPED", reason: `AI check unavailable (HTTP ${res.status})`, model };
    const data = await res.json();
    const text: string = (data?.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    const problems: string[] = [];
    if (json.same_set === false) problems.push("not this set");
    if (json.new_sealed === false) problems.push("not new/sealed");
    if (json.price_matches === false) problems.push("price on page differs");
    if (json.orderable === false) problems.push("not orderable");
    return problems.length
      ? { status: "REJECTED", reason: `AI: ${problems.join(", ")} — ${String(json.reason ?? "").slice(0, 120)}`, model }
      : { status: "CONFIRMED", reason: `AI: ${String(json.reason ?? "confirmed").slice(0, 120)}`, model };
  } catch (err) {
    return { status: "SKIPPED", reason: `AI check failed (${err instanceof Error ? err.message.slice(0, 50) : "error"})`, model };
  }
}
