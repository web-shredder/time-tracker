import type { Metadata } from "next";
import { filterFromSearchParams } from "@/domain/reports/filter";
import { TIME_GROUP_BYS, TIME_SORTS, type TimeGroupBy, type TimeSort } from "@/domain/reports/time";
import { todayIn } from "@/domain/week";
import { requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadReportOptions } from "@/server/reports/options";
import { loadTimeReport } from "@/server/reports/time";
import { loadWorkspace } from "@/server/time-data";
import { param, presetRange, toSearchParams } from "../_parts/format";
import { ReportError } from "../_parts/states";
import { TimeReport } from "./TimeReport";

export const metadata: Metadata = { title: "Time report" };

export const instant = false;

const PAGE_SIZE = 50;

export default async function TimeReportPage({ params, searchParams }: PageProps<"/w/[slug]/reports/time">) {
  const { slug } = await params;
  const query = await searchParams;
  const m = await requireMember(slug);
  const workspace = await loadWorkspace(await createServerSupabase(), m.workspaceId);
  const today = todayIn(workspace.timezone);

  const filter = filterFromSearchParams(toSearchParams(query));
  if (!filter.from || !filter.to) Object.assign(filter, presetRange("this-month", today, workspace.weekStartsOn));
  const groupBy = (TIME_GROUP_BYS as string[]).includes(param(query.group)) ? (param(query.group) as TimeGroupBy) : "client";
  const thenParam = param(query.then);
  const rollup = groupBy === "client" && param(query.rollup) === "1";
  const thenBy = !rollup && (TIME_GROUP_BYS as string[]).includes(thenParam) && thenParam !== groupBy ? (thenParam as TimeGroupBy) : null;
  const view = param(query.view) === "entries" ? "entries" : "groups";
  const sort = (TIME_SORTS as string[]).includes(param(query.sort)) ? (param(query.sort) as TimeSort) : "date";
  const desc = param(query.dir) !== "asc";
  const page = Math.max(1, Math.floor(Number(param(query.page)) || 1));
  const withUsage = param(query.usage) === "1";

  const [result, options] = await Promise.all([
    loadTimeReport(slug, { filter, groupBy, thenBy, sort, desc, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, usage: withUsage && view === "groups" }),
    loadReportOptions(slug),
  ]);
  if (!result.ok) return <ReportError title="Time" message={result.error} />;
  return (
    <TimeReport
      slug={slug}
      report={result.report}
      options={options}
      today={today}
      timezone={workspace.timezone}
      weekStartsOn={workspace.weekStartsOn}
      view={view}
      page={page}
      pageSize={PAGE_SIZE}
      rollup={rollup}
      withUsage={withUsage}
    />
  );
}
