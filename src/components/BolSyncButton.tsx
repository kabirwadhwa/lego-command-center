"use client";

import { useState, useTransition } from "react";
import { runBolSyncAction } from "@/app/actions/bolSyncActions";

export default function BolSyncButton() {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <>
      <button
        onClick={() =>
          start(async () => {
            const r = await runBolSyncAction();
            setMessage(r.success ? r.message : r.error);
          })
        }
        disabled={pending}
        className="w-full py-2 px-4 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs rounded-lg transition-colors"
      >
        {pending ? "Reading orders…" : "Read orders now"}
      </button>
      {message && (
        <p role="status" className="text-xs text-slate-300">
          {message}
        </p>
      )}
    </>
  );
}
