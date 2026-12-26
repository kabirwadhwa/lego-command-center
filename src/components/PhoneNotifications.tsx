"use client";

import { useEffect, useState } from "react";
import { removePushSubscriptionAction, savePushSubscriptionAction, sendTestPushAction } from "@/app/actions/pushActions";

type State = "loading" | "install" | "unsupported" | "blocked" | "off" | "on";

function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64Url.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function save(sub: PushSubscription) {
  const { endpoint, keys } = sub.toJSON();
  return savePushSubscriptionAction({ endpoint: endpoint ?? "", keys: { p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" } });
}

export default function PhoneNotifications({ publicKey }: { publicKey: string }) {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const detect = async (): Promise<State> => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        // iPhones only offer notifications to apps on the Home Screen.
        const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Mac") && navigator.maxTouchPoints > 1);
        return apple ? "install" : "unsupported";
      }
      const reg = await navigator.serviceWorker.register("/push-sw.js", { scope: "/", updateViaCache: "none" });
      if (Notification.permission === "denied") return "blocked";
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return "off";
      return (await save(sub)).success ? "on" : "off";
    };
    detect().then(setState, () => setState("unsupported"));
  }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch {
      setMessage("That did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const turnOn = () =>
    run(async () => {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const res = await save(sub);
      if (res.success) setState("on");
      else setMessage(res.error ?? "That did not work. Please try again.");
    });

  const turnOff = () =>
    run(async () => {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await removePushSubscriptionAction(sub.endpoint);
        await sub.unsubscribe();
      }
      setState("off");
    });

  const test = () =>
    run(async () => {
      const n = await sendTestPushAction();
      setMessage(n > 0 ? "Sent. It should appear in a few seconds." : "The test could not be delivered. Turn notifications off and on again.");
    });

  const text: Record<State, string> = {
    loading: "Checking this phone…",
    install: "First add this page to your Home Screen: tap Share, then Add to Home Screen. Open it from there and turn on notifications.",
    unsupported: "This browser cannot show notifications.",
    blocked: "Notifications are blocked for this app. Allow them in your phone's settings, then open this page again.",
    off: "Get a message with what changed after each Catawiki upload: orders to ship, deliveries and buyers who did not pay.",
    on: "Notifications are on for this phone.",
  };
  const button = "min-h-11 rounded-lg px-4 text-sm font-semibold disabled:opacity-50";

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-base font-semibold">Notifications</h2>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{text[state]}</p>
      {state === "off" && (
        <button onClick={turnOn} disabled={busy} className={`${button} mt-4 w-full bg-blue-600 text-white`}>
          {busy ? "Turning on…" : "Allow notifications"}
        </button>
      )}
      {state === "on" && (
        <div className="mt-4 flex gap-2">
          <button onClick={test} disabled={busy} className={`${button} flex-1 bg-blue-600 text-white`}>
            Send a test
          </button>
          <button onClick={turnOff} disabled={busy} className={`${button} border border-slate-300 dark:border-slate-700`}>
            Turn off
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
