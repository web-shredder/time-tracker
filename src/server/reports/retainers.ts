import "server-only";
import { costVisibleTo } from "@/domain/reports/cost";
import { loadUsageMonths } from "./usage";
import { monthEndOf } from "@/domain/reports/dates";
import { buildRetainersReport, historyStart, type RetainerMonthSql, type RetainersReport } from "@/domain/reports/retainers";
import { todayIn } from "@/domain/week";
import { inGroups } from "@/domain/groups/filter";
import { isId, monthStart, type Result } from "../act";
import { groupLookup, loadGroups } from "../group-data";
import { loadBillings, reportContext, rpcRows } from "./shared";
import { billingLookup } from "@/domain/reports/revenue";

export type {
  MonthProgress,
  RetainerReportRow,
  RetainersReport,
  RetainerStatus,
  TrailingMonth,
} from "@/domain/reports/retainers";
export type { EntryFilter } from "@/domain/reports/filter";

/**
 * The Retainers report for one month ("2026-10" or "2026-10-01"). Owner, admin and manager; a
 * manager sees the retainers they manage. Only an owner gets cost and margin; for everyone else
 * the database returns no cost, so both are null. With projectGroupIds, only the retainers in those
 * project groups (the rows are narrowed after row-level security has applied).
 */
export async function loadRetainersReport(
  slug: string,
  month: string,
  projectGroupIds: string[] = [],
): Promise<Result<{ report: RetainersReport }>> {
  const first = monthStart(month);
  if (!first) return { ok: false, error: "Choose a month." };
  if (!projectGroupIds.every(isId)) return { ok: false, error: "That filter is not valid. Reload the page." };
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws } = c.ctx;
  try {
    const [allRows, billings, allUsage] = await Promise.all([
      rpcRows<RetainerMonthSql>(db, "report_retainer_months", {
        p_ws: ws.id,
        p_from: historyStart(first),
        p_to: monthEndOf(first),
      }),
      loadBillings(db, ws.id, historyStart(first), monthEndOf(first)),
      loadUsageMonths(db, ws.id, first, monthEndOf(first)),
    ]);
    let rows = allRows;
    if (projectGroupIds.length) {
      const map = groupLookup(await loadGroups(db, ws.id)).groupProjects;
      rows = rows.filter((r) => inGroups(r.project_id, projectGroupIds, map));
    }
    return {
      ok: true,
      report: buildRetainersReport(rows, first, todayIn(ws.timezone), billingLookup(billings), allUsage, costVisibleTo(c.ctx.role)),
    };
  } catch (error) {
    console.error("Retainers report failed", error);
    return { ok: false, error: "The retainers report could not be loaded. Try again." };
  }
}
