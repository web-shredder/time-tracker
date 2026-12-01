import "server-only";
import { monthDiff, monthEndOf } from "@/domain/reports/dates";
import { buildEfficiencyReport, type EfficiencyProjectSql, type EfficiencyReport } from "@/domain/reports/efficiency";
import { historyStart, retainerHistories, type RetainerMonthSql } from "@/domain/reports/retainers";
import { costVisibleTo } from "@/domain/reports/cost";
import { inGroups } from "@/domain/groups/filter";
import { atLeast, isId, monthStart, type Result } from "../act";
import { groupLookup, loadGroups } from "../group-data";
import { loadBillings, reportContext, rpcRows } from "./shared";
import { billingLookup } from "@/domain/reports/revenue";
import { parseProjectMonths, type ProjectMonthSql } from "@/domain/trends/sql";
import { loadUsageMonths } from "./usage";

export type { EfficiencyClientRow, EfficiencyReport, InternalProjectRow } from "@/domain/reports/efficiency";
export type { EntryFilter } from "@/domain/reports/filter";

/** The most months the Efficiency report covers. */
export const EFFICIENCY_MAX_MONTHS = 24;

/**
 * The Efficiency report from fromMonth to toMonth ("2026-08" or "2026-08-01"), both included.
 * Owner and admin see every client; only an owner sees cost and margin (cost rates come from
 * salaries). A manager sees fees and minutes on the projects they manage. With projectGroupIds, only
 * the projects in those project groups count.
 */
export async function loadEfficiencyReport(
  slug: string,
  query: { fromMonth: string; toMonth: string; projectGroupIds?: string[] },
): Promise<Result<{ report: EfficiencyReport }>> {
  const groupIds = query?.projectGroupIds ?? [];
  if (!groupIds.every(isId)) return { ok: false, error: "That filter is not valid. Reload the page." };
  const from = monthStart(query?.fromMonth);
  const to = monthStart(query?.toMonth);
  if (!from || !to) return { ok: false, error: "Choose the months." };
  if (to < from) return { ok: false, error: "The last month is before the first month." };
  if (monthDiff(from, to) + 1 > EFFICIENCY_MAX_MONTHS) return { ok: false, error: "Choose at most 24 months." };
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws, role } = c.ctx;
  try {
    let [projects, retainers, billings, usage] = await Promise.all([
      rpcRows<EfficiencyProjectSql>(db, "report_efficiency_projects", { p_ws: ws.id, p_from: from, p_to: monthEndOf(to) }),
      rpcRows<RetainerMonthSql>(db, "report_retainer_months", { p_ws: ws.id, p_from: historyStart(from), p_to: monthEndOf(to) }),
      loadBillings(db, ws.id, historyStart(from), monthEndOf(to)),
      loadUsageMonths(db, ws.id, from, monthEndOf(to)),
    ]);
    // A billed month of an hourly project replaces its amount at rate, so those months' amounts
    // are read per month (only when such a month exists).
    const hourlyBilled = billings.some((b) => b.projectType === "hourly" && b.month >= from && b.month <= to);
    const hourlyMonths = hourlyBilled
      ? parseProjectMonths(await rpcRows<ProjectMonthSql>(db, "trend_project_months", { p_ws: ws.id, p_from: from, p_to: monthEndOf(to) })).filter(
          (r) => r.projectType === "hourly",
        )
      : [];
    // A project group narrows the rows row-level security already returned.
    if (groupIds.length) {
      const map = groupLookup(await loadGroups(db, ws.id)).groupProjects;
      projects = projects.filter((p) => inGroups(p.project_id, groupIds, map));
      retainers = retainers.filter((r) => inGroups(r.project_id, groupIds, map));
      billings = billings.filter((b) => inGroups(b.projectId, groupIds, map));
      usage = usage.filter((u) => inGroups(u.projectId, groupIds, map));
    }
    const report = buildEfficiencyReport({
      fromMonth: from,
      toMonth: to,
      projects,
      histories: retainerHistories(retainers, billingLookup(billings)),
      billings,
      hourlyMonths,
      usage,
      costVisible: costVisibleTo(role),
      allProjects: atLeast(role, "admin"),
    });
    if (groupIds.length) {
      // The totals link to the entries of the same project groups.
      report.totals.filters.logged = { ...report.totals.filters.logged, projectGroupIds: groupIds };
      report.totals.filters.billable = { ...report.totals.filters.billable, projectGroupIds: groupIds };
    }
    return { ok: true, report };
  } catch (error) {
    console.error("Efficiency report failed", error);
    return { ok: false, error: "The efficiency report could not be loaded. Try again." };
  }
}
