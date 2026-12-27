/**
 * One Shopify job at a time. Jobs read Shopify and then store what they read; run side by
 * side, the slower one would put an older stock number back.
 * Kept on globalThis because Next.js loads this file separately for pages, routes and the scheduler.
 */
const g = globalThis as unknown as { __shopifyQueue?: Promise<unknown> };

export function withShopifyLock<T>(job: () => Promise<T>): Promise<T> {
  const run = (g.__shopifyQueue ?? Promise.resolve()).then(job, job);
  g.__shopifyQueue = run.catch(() => {});
  return run;
}
