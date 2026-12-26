/**
 * Phone notifications (Web Push). A phone is registered from the /phone page.
 * The signing keys are created once and kept in the database, so there is
 * nothing to configure.
 */

import webpush from "web-push";
import { UserRole } from "@prisma/client";
import prisma from "@/lib/prisma";

export interface PushMessage {
  title: string;
  body: string;
  /** A newer message with the same tag replaces the older one on the phone. */
  tag?: string;
  url?: string;
}

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Order values are shown in the messages, so viewers do not get them. */
export const PUSH_ROLES: UserRole[] = [UserRole.ADMIN, UserRole.FAMILY_SELLER];

const PUSH_HOSTS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

/** Only real browser push services: the server posts to this address. */
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

async function vapidKeys() {
  const existing = await prisma.pushKeys.findUnique({ where: { id: "vapid" } });
  if (existing) return existing;
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  await prisma.pushKeys.createMany({ data: [{ id: "vapid", publicKey, privateKey }], skipDuplicates: true });
  return prisma.pushKeys.findUniqueOrThrow({ where: { id: "vapid" } });
}

export async function getPushPublicKey(): Promise<string> {
  return (await vapidKeys()).publicKey;
}

function subject(): string {
  const url = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "";
  if (url.startsWith("https://")) return url;
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return "mailto:alerts@example.com";
}

/** Sends to every registered phone (or one user's). Returns how many got it; never throws. */
export async function sendPush(message: PushMessage, userId?: string): Promise<number> {
  try {
    const subs = await prisma.pushSubscription.findMany({
      where: { ...(userId ? { userId } : {}), user: { status: "ACTIVE", role: { in: PUSH_ROLES } } },
    });
    if (subs.length === 0) return 0;
    const keys = await vapidKeys();
    const payload = JSON.stringify({ url: "/phone", ...message });
    const results = await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            vapidDetails: { subject: subject(), publicKey: keys.publicKey, privateKey: keys.privateKey },
            TTL: 24 * 3600,
            urgency: "high",
            timeout: 15_000,
          });
          return true;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // The phone removed the app or withdrew permission.
          if (status === 404 || status === 410) await prisma.pushSubscription.deleteMany({ where: { id: s.id } });
          else console.error("[push] not delivered:", status ?? (err instanceof Error ? err.message : err));
          return false;
        }
      })
    );
    return results.filter(Boolean).length;
  } catch (err) {
    console.error("[push]", err);
    return 0;
  }
}
