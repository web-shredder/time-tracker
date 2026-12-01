import type { Metadata } from "next";
import { todayIn } from "@/domain/week";
import { requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { isDate } from "@/server/act";
import { loadCapacityReport } from "@/server/reports/capacity";
import { loadReportOptions } from "@/server/reports/options";
import { loadWorkspace } from "@/server/time-data";
import { param, presetRange } from "../_parts/format";
import { ReportError } from "../_parts/states";
import { CapacityReport } from "./CapacityReport";

export const metadata: Metadata = { title: "Capacity" };

export const instant = false;

export default async function CapacityPage({ params, searchParams }: PageProps<"/w/[slug]/reports/capacity">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  const db = await createServerSupabase();
  const workspace = await loadWorkspace(db, m.workspaceId);
  const today = todayIn(workspace.timezone);
  const period = param(query.period) === "month" ? "month" : "week";
  const fallback = presetRange("this-month", today, workspace.weekStartsOn);
  const from = isDate(param(query.from)) ? param(query.from) : fallback.from;
  const to = isDate(param(query.to)) ? param(query.to) : fallback.to;
  const team = param(query.team);

  const [result, options, target] = await Promise.all([
    loadCapacityReport(slug, { from, to, period, teamIds: team ? [team] : [] }),
    loadReportOptions(slug),
    db.from("workspaces").select("billable_target_pct").eq("id", m.workspaceId).single(),
  ]);
  if (!result.ok) return <ReportError title="Capacity" message={result.error} />;
  return (
    <CapacityReport
      slug={slug}
      report={result.report}
      options={options}
      targetPct={(target.data?.billable_target_pct as number | undefined) ?? 75}
      weekStartsOn={workspace.weekStartsOn}
      team={team}
    />
  );
}
