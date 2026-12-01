import "server-only";
import { monthEndOf } from "@/domain/reports/dates";
import { buildRetainersReport, historyStart, type RetainerMonthSql, type RetainersReport } from "@/domain/reports/retainers";
import { todayIn } from "@/domain/week";
import { inGroups } from "@/domain/groups/filter";
import { isId, monthStart, type Result } from "../act";
import { groupLookup, loadGroups } from "../group-data";
import { reportContext, rpcRows } from "./shared";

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
    let rows = await rpcRows<RetainerMonthSql>(db, "report_retainer_months", {
      p_ws: ws.id,
      p_from: historyStart(first),
      p_to: monthEndOf(first),
    });
    if (projectGroupIds.length) {
      const map = groupLookup(await loadGroups(db, ws.id)).groupProjects;
      rows = rows.filter((r) => inGroups(r.project_id, projectGroupIds, map));
    }
    return { ok: true, report: buildRetainersReport(rows, first, todayIn(ws.timezone)) };
  } catch (error) {
    console.error("Retainers report failed", error);
    return { ok: false, error: "The retainers report could not be loaded. Try again." };
  }
}
