import { formatDateTime } from "@/lib/dates";
import { stockPausedSince } from "@/services/marketplace/shopifyStock";

/** Shown wherever people expect stock to follow orders or the Google Sheet by itself. */
export default async function StockPaused() {
  const since = await stockPausedSince();
  if (!since) return null;
  return (
    <section className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
      <h2 className="text-base font-semibold">Stock is changed by hand</h2>
      <p className="mt-1 max-w-3xl">
        Since {formatDateTime(since)}, bol, Shopify, Catawiki and the Google Sheet no longer change the stock by themselves. Take each sold set off by hand, once. Orders from bol and
        Shopify are still read and you still get notifications.
      </p>
    </section>
  );
}
