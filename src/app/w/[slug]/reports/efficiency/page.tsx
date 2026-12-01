import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { addMonths, monthOf } from "@/domain/reports/dates";
import { todayIn } from "@/domain/week";
import { requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { atLeast, monthStart } from "@/server/act";
import { loadEfficiencyReport } from "@/server/reports/efficiency";
import { loadReportOptions } from "@/server/reports/options";
import { loadWorkspace } from "@/server/time-data";
import { param } from "../_parts/format";
import { ReportError } from "../_parts/states";
import { EfficiencyReport } from "./EfficiencyReport";

export const metadata: Metadata = { title: "Efficiency" };

export const instant = false;

export default async function EfficiencyPage({ params, searchParams }: PageProps<"/w/[slug]/reports/efficiency">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  if (!atLeast(m.role, "manager")) notFound();
  const workspace = await loadWorkspace(await createServerSupabase(), m.workspaceId);
  const today = todayIn(workspace.timezone);
  const current = monthOf(today);
  const fromMonth = monthStart(param(query.from)) ?? addMonths(current, -2);
  const toMonth = monthStart(param(query.to)) ?? current;

  const pgroup = param(query.pgroup);
  const rollup = param(query.rollup) === "1";
  const [result, options] = await Promise.all([
    loadEfficiencyReport(slug, { fromMonth, toMonth, projectGroupIds: pgroup ? [pgroup] : [] }),
    loadReportOptions(slug),
  ]);
  if (!result.ok) return <ReportError title="Efficiency" message={result.error} />;
  return (
    <EfficiencyReport
      slug={slug}
      report={result.report}
      options={options}
      fromMonth={fromMonth}
      toMonth={toMonth}
      today={today}
      projectGroup={pgroup}
      rollup={rollup}
    />
  );
}
