import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadBillingGrid } from "@/server/billings";
import { ReportError } from "../_parts/states";
import { BillingGrid } from "./BillingGrid";
import { modulesForSlug } from "@/server/invoicing/context";

export const metadata: Metadata = { title: "Billing" };

export const instant = false;

/** Amounts billed per project and month: owner and admin. */
export default async function BillingPage({ params }: PageProps<"/w/[slug]/reports/billing">) {
  const { slug } = await params;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "admin")) notFound();
  const result = await loadBillingGrid(slug);
  if (!result.ok) return <ReportError title="Billing" message={result.error} />;
  const modules = await modulesForSlug(slug);
  return <BillingGrid slug={slug} grid={result.grid} invoicesOn={modules.invoices} />;
}
