import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pageAccess } from "../../_manage/access";
import { readModules } from "@/server/invoicing/context";
import { ensureBillingSetup, listExpenseCategories, listItemCategories, loadBillingSettings } from "@/server/invoicing/settings";
import { BillingSettingsScreen } from "./BillingSettingsScreen";

export const metadata: Metadata = { title: "Invoice and estimate settings" };

// Reads the session, so the page renders per request.
export const instant = false;

/** Owners and admins, while Invoices, Estimates or Expenses is on. */
export default async function BillingSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { m, db } = await pageAccess(slug, "admin");
  const modules = await readModules(db, m.workspaceId);
  if (!modules.invoices && !modules.estimates && !modules.expenses) notFound();
  await ensureBillingSetup(db, m.workspaceId);
  const ctx = { db, workspaceId: m.workspaceId, memberId: m.memberId, role: m.role };
  const [settings, items, expenses] = await Promise.all([loadBillingSettings(ctx), listItemCategories(ctx), listExpenseCategories(ctx)]);
  return <BillingSettingsScreen slug={slug} modules={modules} settings={settings} itemCategories={items} expenseCategories={expenses} />;
}
