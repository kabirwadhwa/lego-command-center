import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import type { FactsStore } from "./setFactsService";
import type { SetFacts } from "./types";

/** DB-backed FactsStore (table CatalogCache). */
export const prismaFactsStore: FactsStore = {
  async get(key) {
    const row = await prisma.catalogCache.findUnique({ where: { key } });
    if (!row) return null;
    return { facts: row.payload as unknown as SetFacts, fetchedAt: row.fetchedAt };
  },
  async set(key, facts) {
    const data = {
      type: facts.type ?? "UNKNOWN",
      payload: facts as unknown as Prisma.InputJsonValue,
      notFound: facts.resolutionError === "Not found on BrickEconomy",
      fetchedAt: new Date(),
    };
    await prisma.catalogCache.upsert({ where: { key }, create: { key, ...data }, update: data });
  },
};
