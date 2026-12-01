import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { monthOf } from "@/domain/reports/dates";
import { todayIn } from "@/domain/week";
import { requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { atLeast, monthStart } from "@/server/act";
import { loadReportOptions } from "@/server/reports/options";
import { loadRenewalsReport } from "@/server/reports/renewals";
import { loadRetainersReport } from "@/server/reports/retainers";
import { loadWorkspace } from "@/server/time-data";
import { ReportError } from "../_parts/states";
import { param } from "../_parts/format";
import { RetainersReport, type ContractFilter, type StatusFilter } from "./RetainersReport";

export const metadata: Metadata = { title: "Retainers" };

export const instant = false;

const STATUSES = ["over", "projected_over", "under", "on_track", "no_hours"];

export default async function RetainersPage({ params, searchParams }: PageProps<"/w/[slug]/reports/retainers">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const workspace = await loadWorkspace(await createServerSupabase(), m.workspaceId);
  const today = todayIn(workspace.timezone);
  const month = monthStart(param(query.month)) ?? monthOf(today);
  const status = STATUSES.includes(param(query.status)) ? (param(query.status) as StatusFilter) : null;

  const contractFilter = (["soon", "90"] as const).find((v) => v === param(query.contracts)) ?? null;
  const sortByContract = param(query.sort) === "contract";

  const pgroup = param(query.pgroup);
  const [result, options, renewals] = await Promise.all([
    loadRetainersReport(slug, month, pgroup ? [pgroup] : []),
    loadReportOptions(slug),
    loadRenewalsReport(slug),
  ]);
  if (!result.ok) return <ReportError title="Retainers" message={result.error} />;
  // The Contract column is left out when the contracts could not be read.
  const contracts = renewals.ok ? Object.fromEntries(renewals.report.rows.map((r) => [r.projectId, r])) : null;
  return (
    <RetainersReport
      slug={slug}
      report={result.report}
      options={options}
      status={status}
      contracts={contracts}
      contractFilter={contractFilter as ContractFilter | null}
      sortByContract={sortByContract}
      projectGroup={pgroup}
    />
  );
}
