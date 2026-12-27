/** Paid requests used per UTC day, by the Radar, the rules and manual searches together. */

import prisma from "@/lib/prisma";

export const today = (d = new Date()) => d.toISOString().slice(0, 10);

export async function getUsage(day = today()) {
  return prisma.radarUsage.upsert({ where: { day }, create: { day }, update: {} });
}

export async function addUsage(delta: Partial<Record<"braveQueries" | "unlockerLoads" | "factsCalls" | "setsScanned" | "alerts", number>>) {
  const used = Object.entries(delta).filter(([, v]) => v);
  if (used.length === 0) return;
  const day = today();
  await prisma.radarUsage.upsert({ where: { day }, create: { day, ...delta }, update: Object.fromEntries(used.map(([k, v]) => [k, { increment: v }])) });
}
