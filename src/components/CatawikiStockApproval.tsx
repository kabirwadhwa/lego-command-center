"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { approveCatawikiStockAction } from "@/app/actions/catawikiActions";

export default function CatawikiStockApproval({ units }: { units: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await approveCatawikiStockAction(units);
            if (r.success) router.refresh();
            else setError(r.error);
          })
        }
        className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
      >
        {pending ? "Taking them off…" : `Take ${units} units off stock`}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
