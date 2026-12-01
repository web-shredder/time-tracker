import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadRetainerTerms } from "@/server/retainer-terms";
import { ReportError } from "../../_parts/states";
import { RetainerTermsTable } from "./RetainerTermsTable";

export const metadata: Metadata = { title: "Retainer terms" };

export const instant = false;

/** Monthly hours, fee and start month of every active retainer, edited in place: owner, admin and manager. */
export default async function RetainerTermsPage({ params }: PageProps<"/w/[slug]/reports/retainers/terms">) {
  const { slug } = await params;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const result = await loadRetainerTerms(slug);
  if (!result.ok) return <ReportError title="Retainer terms" message={result.error} />;
  return <RetainerTermsTable slug={slug} table={result.table} />;
}
