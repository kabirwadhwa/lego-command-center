"use server";

import { checkRole } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { BrowserSubscription, isPushEndpoint, PUSH_ROLES, sendPush } from "@/services/notifications/pushService";

export async function savePushSubscriptionAction(sub: BrowserSubscription): Promise<{ success: boolean; error?: string }> {
  const user = await checkRole(PUSH_ROLES);
  if (typeof sub?.endpoint !== "string" || !isPushEndpoint(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
    return { success: false, error: "This browser's notification service is not supported." };
  }
  const data = { userId: user.id, p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) };
  await prisma.pushSubscription.upsert({
    where: { endpoint: sub.endpoint },
    create: { endpoint: sub.endpoint, ...data },
    update: data,
  });
  return { success: true };
}

export async function removePushSubscriptionAction(endpoint: string): Promise<void> {
  const user = await checkRole(PUSH_ROLES);
  await prisma.pushSubscription.deleteMany({ where: { endpoint: String(endpoint), userId: user.id } });
}

export async function sendTestPushAction(): Promise<number> {
  const user = await checkRole(PUSH_ROLES);
  return sendPush({ title: "Test from LEGO Center", body: "Notifications work on this phone.", tag: "test" }, user.id);
}
