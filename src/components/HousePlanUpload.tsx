"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";

export default function HousePlanUpload() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [isPending, start] = useTransition();

  const upload = (file: File) =>
    start(async () => {
      setError("");
      try {
        const plan = JSON.parse(await file.text());
        const res = await fetch("/api/stock3d", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ op: "plan", plan }),
        });
        if (res.ok) router.refresh();
        else setError((await res.json()).error);
      } catch {
        setError("That file could not be read. Upload the house plan as .json.");
      }
    });

  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer">
        <Upload className="w-3.5 h-3.5" /> {isPending ? "Uploading…" : "Upload house plan (.json)"}
        <input
          type="file"
          accept=".json,application/json"
          className="sr-only"
          disabled={isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) upload(file);
          }}
        />
      </label>
      {error && <span role="alert" className="font-semibold text-red-600">{error}</span>}
    </div>
  );
}
