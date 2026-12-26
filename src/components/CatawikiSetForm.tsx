"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setCatawikiSetsAction } from "@/app/actions/catawikiActions";

export default function CatawikiSetForm({ objectNumber }: { objectNumber: string }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setCatawikiSetsAction(objectNumber, value);
          setError(r.success ? null : (r.error ?? "That did not work."));
          if (r.success) router.refresh();
        });
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-label="Set number"
        placeholder="Set number"
        className="w-32 rounded-lg border border-slate-300 bg-transparent px-3 py-1.5 text-sm dark:border-slate-700"
      />
      <button disabled={pending || !value.trim()} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold disabled:opacity-50 dark:border-slate-700">
        {pending ? "Linking…" : "Link"}
      </button>
      {error && (
        <span role="alert" className="basis-full text-sm text-red-700 dark:text-red-400">
          {error}
        </span>
      )}
    </form>
  );
}
