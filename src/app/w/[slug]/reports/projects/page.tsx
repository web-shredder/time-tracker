import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireMember } from "@/lib/session";
import { atLeast } from "@/server/act";
import { loadReportOptions } from "@/server/reports/options";
import { loadProjectsReport } from "@/server/reports/projects";
import { PROJECT_STATUS_ORDER, type ProjectStatus } from "@/domain/reports/projects";
import { ReportError } from "../_parts/states";
import { param } from "../_parts/format";
import { ProjectsReport } from "./ProjectsReport";

export const metadata: Metadata = { title: "Projects" };

export const instant = false;

/** Fixed-fee and hourly projects against their hours budgets: owner, admin, and managers for their projects. */
export default async function ProjectsReportPage({ params, searchParams }: PageProps<"/w/[slug]/reports/projects">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const status = (PROJECT_STATUS_ORDER as string[]).includes(param(query.status)) ? (param(query.status) as ProjectStatus) : null;
  const pgroup = param(query.pgroup);
  const [result, options] = await Promise.all([loadProjectsReport(slug, pgroup ? [pgroup] : []), loadReportOptions(slug)]);
  if (!result.ok) return <ReportError title="Projects" message={result.error} />;
  return <ProjectsReport slug={slug} report={result.report} options={options} status={status} projectGroup={pgroup} />;
}
