import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import HousePlanUpload from "@/components/HousePlanUpload";
import { hasHousePlan } from "@/services/houseService";

export default async function HousePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  if (!(await hasHousePlan())) {
    return (
      <div className="space-y-4 text-xs">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">3D house</h1>
        <p className="text-slate-500 font-medium">
          Upload the house plan file once. It is kept in the tool only, visible to people who are signed in.
        </p>
        {user.role !== "VIEWER" && <HousePlanUpload />}
      </div>
    );
  }

  return (
    <div className="fixed left-64 right-0 top-16 bottom-0 bg-white">
      <iframe src="/stock3d/index.html" title="3D house" allow="camera; clipboard-write" className="w-full h-full border-0" />
    </div>
  );
}
