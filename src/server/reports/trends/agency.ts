import "server-only";
import type { CapacitySql } from "@/domain/reports/capacity";
import { costVisibleTo } from "@/domain/reports/cost";
import { addMonths, monthEndOf, monthOf } from "@/domain/reports/dates";
import { retainerHistories, type RetainerMonthSql } from "@/domain/reports/retainers";
import { buildAgencyHealth, type AgencyHealth } from "@/domain/trends/agency";
import { whatChanged, type Change } from "@/domain/trends/changes";
import { monthRange, quarterOf, type RangeKey } from "@/domain/trends/range";
import { parseProjectMonths, type ProjectMonthSql } from "@/domain/trends/sql";
import { todayIn } from "@/domain/week";
import { compareGroups, type GroupSeries } from "@/domain/trends/compare";
import { atLeast, isId, type Result } from "../../act";
import { loadGroups } from "../../group-data";
import { loadUsageMonths } from "../usage";
import { loadBillings, loadCapacityAdjustments, reportContext, rpcRows } from "../shared";
import { billingLookup } from "@/domain/reports/revenue";
import { rowsByYear, timed, TREND_ROLLOVER_HISTORY } from "./shared";

export type { AgencyHealth } from "@/domain/trends/agency";
export type { Change } from "@/domain/trends/changes";

export type AgencyTrends = {
  today: string;
  range: RangeKey;
  health: AgencyHealth;
  changes: Change[];
  /** The project group the screen is narrowed to, or "". */
  projectGroup: string;
  /** The workspace's project groups, for the filter and the comparison. */
  groups: { id: string; name: string; color: number; archived: boolean }[];
  /** Per active project group, its months: set when the screen shows "Compare groups". */
  compare: GroupSeries[] | null;
};

/**
 * Agency health over the range. Owner and admin see the workspace; a manager sees the projects
 * they manage and no team utilization (they see only their own capacity row); only an owner
 * sees cost and margin. "What changed" compares the last complete month with the month before
 * and the same month a year earlier, so the sums always reach 13 months back.
 *
 * With projectGroup, every figure covers the projects of that group (the rows row-level security
 * returned, narrowed), and team utilization is left out because it is not split by project. With
 * compare, each active project group's hours, billable share and fees come back per month.
 */
export async function loadAgencyTrends(
  slug: string,
  rangeKey: RangeKey,
  opts: { projectGroup?: string; compare?: boolean } = {},
): Promise<Result<{ trends: AgencyTrends }>> {
  const projectGroup = opts.projectGroup ?? "";
  if (projectGroup && !isId(projectGroup)) return { ok: false, error: "That filter is not valid. Reload the page." };
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws, role } = c.ctx;
  const today = todayIn(ws.timezone);
  const range = monthRange(rangeKey, today);
  const current = monthOf(today);
  const extendedFrom = addMonths(current, -13) < range.from ? addMonths(current, -13) : range.from;
  const extended = { ...range, from: extendedFrom, months: [] as string[], complete: [] as string[] };
  for (let m = extendedFrom; m <= current; m = addMonths(m, 1)) extended.months.push(m);
  extended.complete = extended.months.slice(0, -1);
  const team = atLeast(role, "admin");
  try {
    const [allProjectMonths, allRetainers, allCapacity, groups, adjustments, allBillings, allUsage] = await timed(
      `agency ${rangeKey}`,
      Promise.all([
        rowsByYear<ProjectMonthSql>(db, "trend_project_months", ws.id, extendedFrom, today, {}, null, 24),
        rowsByYear<RetainerMonthSql>(db, "trend_retainer_months", ws.id, addMonths(extendedFrom, -TREND_ROLLOVER_HISTORY), monthEndOf(current), {}, null, 18),
        team ? rpcRows<CapacitySql>(db, "trend_capacity", { p_ws: ws.id, p_from: extendedFrom, p_to: today, p_period: "month" }) : Promise.resolve(null),
        loadGroups(db, ws.id),
        team ? loadCapacityAdjustments(db, ws.id, extendedFrom, today) : Promise.resolve(undefined),
        loadBillings(db, ws.id, addMonths(extendedFrom, -TREND_ROLLOVER_HISTORY), monthEndOf(current)),
        loadUsageMonths(db, ws.id, extendedFrom, today),
      ]),
    );
    const inGroup = projectGroup ? new Set(groups.projectGroups.find((g) => g.id === projectGroup)?.projectIds ?? []) : null;
    const projectMonths = inGroup ? allProjectMonths.filter((r) => inGroup.has(r.project_id)) : allProjectMonths;
    const retainers = inGroup ? allRetainers.filter((r) => inGroup.has(r.project_id)) : allRetainers;
    const capacity = inGroup ? null : allCapacity;
    const billings = inGroup ? allBillings.filter((b) => inGroup.has(b.projectId)) : allBillings;
    const billed = billingLookup(allBillings);
    const usage = inGroup ? allUsage.filter((u) => inGroup.has(u.projectId)) : allUsage;
    const full = buildAgencyHealth({
      range: extended,
      today,
      projectMonths: parseProjectMonths(projectMonths),
      capacity,
      adjustments,
      histories: retainerHistories(retainers, billed),
      billings,
      targetPct: ws.billableTargetPct,
      costVisible: costVisibleTo(role),
      usage,
    });
    const changes = whatChanged(full);
    // The screen shows the chosen range only.
    const keep = new Set(range.months);
    const offset = extended.months.indexOf(range.from);
    const firstQuarter = quarterOf(range.from);
    const health: AgencyHealth = {
      ...full,
      months: full.months.filter((m) => keep.has(m.month)),
      delivery: full.delivery.filter((d) => keep.has(d.month)),
      quarters: full.quarters.filter((q) => q.quarter >= firstQuarter),
      internal: full.internal
        .map((p) => {
          const months = p.months.slice(offset);
          return { ...p, months, totalMinutes: months.reduce((s, x) => s + x, 0), filter: { ...p.filter, from: range.from } };
        })
        .filter((p) => p.totalMinutes > 0)
        .sort((a, b) => b.totalMinutes - a.totalMinutes),
      importedMonths: full.importedMonths.filter((m) => keep.has(m)),
    };
    const compare = opts.compare
      ? compareGroups({
          range,
          today,
          projectMonths: parseProjectMonths(allProjectMonths),
          histories: retainerHistories(allRetainers, billed),
          billings: allBillings,
          groups: groups.projectGroups.filter((g) => !g.archived),
          targetPct: ws.billableTargetPct,
          costVisible: costVisibleTo(role),
        })
      : null;
    if (inGroup) {
      // Links from the figures keep the group.
      for (const m of health.months) {
        for (const k of Object.keys(m.filters) as (keyof typeof m.filters)[]) m.filters[k] = { ...m.filters[k], projectGroupIds: [projectGroup] };
      }
    }
    return {
      ok: true,
      trends: {
        today,
        range: rangeKey,
        health,
        changes,
        projectGroup,
        groups: groups.projectGroups.map((g) => ({ id: g.id, name: g.name, color: g.color, archived: g.archived })),
        compare,
      },
    };
  } catch (error) {
    console.error("Agency trends failed", error);
    return { ok: false, error: "Agency health could not be loaded. Try again." };
  }
}
