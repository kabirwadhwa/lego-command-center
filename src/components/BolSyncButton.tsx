"use client";

import { useState, useTransition } from "react";
import { runBolSyncAction } from "@/app/actions/bolSyncActions";

export default function BolSyncButton() {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <div>
      <button
        onClick={() =>
          start(async () => {
            const r = await runBolSyncAction();
            setMessage(r.success ? r.message : r.error);
          })
        }
        disabled={pending}
        className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
      >
        {pending ? "Reading orders…" : "Read orders now"}
      </button>
      {message && (
        <p role="status" className="mt-2 text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
