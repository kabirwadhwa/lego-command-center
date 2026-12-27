/**
 * What scouting remembers between scans, in the CatalogCache table:
 *   bricklink:<set>  BrickLink's id for the set and its 6-month sold prices, so
 *                    a repeat scan needs one BrickLink request instead of three
 *   pages:<set>      shop pages that sold the set, so prices can be re-read
 *                    without searching for the shops again
 */

import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import type { BrickLinkFacts, BrickLinkFactsCache, KnownPage } from "./sources";

const HOUR = 3600 * 1000;
const BRICKLINK_TTL = 72 * HOUR;
const MAX_PAGES = 25;

async function write(key: string, type: string, payload: unknown) {
  const data = { type, payload: payload as Prisma.InputJsonValue, fetchedAt: new Date() };
  await prisma.catalogCache.upsert({ where: { key }, create: { key, ...data }, update: data });
}

export const brickLinkFactsCache: BrickLinkFactsCache = {
  async get(setNumber) {
    const row = await prisma.catalogCache.findUnique({ where: { key: `bricklink:${setNumber}` } });
    if (!row || Date.now() - row.fetchedAt.getTime() > BRICKLINK_TTL) return null;
    return row.payload as unknown as BrickLinkFacts;
  },
  set: (setNumber, facts) => write(`bricklink:${setNumber}`, "BRICKLINK", facts),
};

export interface KnownPages {
  pages: KnownPage[];
  /** Last time shops were searched for (not only re-read). */
  discoveredAt: Date | null;
}

export async function getKnownPages(setNumber: string): Promise<KnownPages> {
  const row = await prisma.catalogCache.findUnique({ where: { key: `pages:${setNumber}` } });
  const p = row?.payload as { pages?: KnownPage[]; discoveredAt?: string } | undefined;
  return { pages: p?.pages ?? [], discoveredAt: p?.discoveredAt ? new Date(p.discoveredAt) : null };
}

/** Pages from this scan first; a page that failed this time is dropped and has to be found again. */
export async function saveKnownPages(setNumber: string, before: KnownPages, scan: { pages: KnownPage[]; dropped: string[]; discovered: boolean }) {
  const dropped = new Set(scan.dropped);
  const all = new Map<string, KnownPage>();
  for (const p of [...scan.pages, ...before.pages]) if (!dropped.has(p.url) && !all.has(p.url)) all.set(p.url, p);
  await write(`pages:${setNumber}`, "PAGES", {
    pages: [...all.values()].slice(0, MAX_PAGES),
    discoveredAt: (scan.discovered ? new Date() : before.discoveredAt)?.toISOString() ?? null,
  });
}
