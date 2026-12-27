"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const EVERY_MS = 15_000;

/** Reloads the page's data when stock or orders changed, while the tab is visible. */
export default function LiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    let version: number | null = null;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        if (!res.ok) return;
        const next = (await res.json()).version as number;
        if (version !== null && next !== version) router.refresh();
        version = next;
      } catch {
        // Offline for a moment: the next check catches up.
      }
    };
    check();
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [router]);
  return null;
}
