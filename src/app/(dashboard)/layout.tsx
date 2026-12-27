import React, { Suspense } from "react";
import Sidebar from "@/components/Sidebar";
import TopBar from "@/components/TopBar";
import { getCurrentUser, getAppMode } from "@/lib/auth";
import { redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import TransferModal from "@/components/TransferModal";
import AdjustModal from "@/components/AdjustModal";
import SellModal from "@/components/SellModal";
import LiveRefresh from "@/components/LiveRefresh";
import { Prisma, InventoryAccount } from "@prisma/client";

type VariantWithProduct = Prisma.ProductVariantGetPayload<{ include: { product: true } }>;

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Resolve authenticated user profile
  const user = await getCurrentUser();

  // If no active session user, redirect to login page
  if (!user) {
    redirect("/login");
  }

  // Query database configuration details for quick action modals
  let variants: VariantWithProduct[] = [];
  let accounts: InventoryAccount[] = [];

  try {
    variants = await prisma.productVariant.findMany({
      where: { status: "ACTIVE" },
      include: { product: true },
      orderBy: { sku: "asc" },
    });

    accounts = await prisma.inventoryAccount.findMany({
      where: { status: "ACTIVE" },
    });
  } catch (err) {
    console.warn("Database queries failed in DashboardLayout, falling back to empty list:", err);
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 transition-colors duration-200">
      <LiveRefresh />
      {/* Sidebar Navigation */}
      <Sidebar userRole={user.role} />

      {/* Top Header Section */}
      <Suspense fallback={<div className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900" />}>
        <TopBar currentUser={user} showRoleSwitcher={getAppMode() !== "production"} />
      </Suspense>

      {/* Main View Area */}
      <main className="pl-64 pt-16 min-h-screen">
        <div className="p-8 max-w-7xl mx-auto">
          {children}
        </div>
      </main>

      {/* Global Quick Action Modals */}
      <Suspense fallback={null}>
        <TransferModal variants={variants} accounts={accounts} />
        <AdjustModal variants={variants} accounts={accounts} />
        <SellModal variants={variants} accounts={accounts} />
      </Suspense>
    </div>
  );
}

