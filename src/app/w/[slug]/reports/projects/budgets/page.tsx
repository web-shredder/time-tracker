import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadReportOptions } from "@/server/reports/options";
import { loadProjectsReport } from "@/server/reports/projects";
import { ReportError } from "../../_parts/states";
import { BudgetsTable } from "./BudgetsTable";

export const metadata: Metadata = { title: "Set budgets" };

export const instant = false;

/** The fee or cap, hours budget and dates of every active fixed-fee and hourly project, edited in place. */
export default async function SetBudgetsPage({ params }: PageProps<"/w/[slug]/reports/projects/budgets">) {
  const { slug } = await params;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const [result, options] = await Promise.all([loadProjectsReport(slug), loadReportOptions(slug)]);
  if (!result.ok) return <ReportError title="Set budgets" message={result.error} />;
  const logos = Object.fromEntries(options.clients.map((c) => [c.id, c.logoUrl]));
  const rows = [...result.report.rows].sort((a, b) => a.clientName.localeCompare(b.clientName) || a.projectName.localeCompare(b.projectName));
  return <BudgetsTable slug={slug} rows={rows} rates={result.rates} logos={logos} />;
}
