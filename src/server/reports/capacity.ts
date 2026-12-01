import "server-only";
import {
  buildCapacity,
  buildMissingTime,
  buildSoldVsDeliverable,
  type BudgetProjectSql,
  type CapacityPeriod,
  type CapacityReport,
  type CapacitySql,
  type MissingTimeRow,
} from "@/domain/reports/capacity";
import { addMonths, monthEndOf, monthOf } from "@/domain/reports/dates";
import { historyStart, retainerHistories, type RetainerMonthSql } from "@/domain/reports/retainers";
import { todayIn } from "@/domain/week";
import { addDays } from "@/domain/zoned";
import { inGroups } from "@/domain/groups/filter";
import { atLeast, isDate, isId, type Result } from "../act";
import { groupLookup, loadGroups } from "../group-data";
import { loadCapacityAdjustments, rangeError, reportContext, rpcRows } from "./shared";

export type {
  CapacityCell,
  CapacityFigures,
  CapacityPeriod,
  CapacityPersonRow,
  CapacityReport,
  MissingTimeRow,
  PeriodSpan,
  SoldLine,
  SoldMonth,
} from "@/domain/reports/capacity";
export type { EntryFilter } from "@/domain/reports/filter";

/** The longest range the Capacity report accepts, in days. */
export const CAPACITY_MAX_DAYS = 366;

/**
 * The Capacity report from `from` to `to` by week or month. Owner and admin see everyone and the
 * sold-versus-deliverable months; a manager or member sees their own row only. With teamIds, the
 * people rows and their totals cover the people on those teams; the sold-versus-deliverable months
 * stay for the whole workspace.
 */
export async function loadCapacityReport(
  slug: string,
  query: { from: string; to: string; period: CapacityPeriod; teamIds?: string[] },
): Promise<Result<{ report: CapacityReport }>> {
  const invalid = rangeError(query?.from, query?.to, CAPACITY_MAX_DAYS);
  if (invalid) return { ok: false, error: invalid };
  const teamIds = query.teamIds ?? [];
  if (!teamIds.every(isId)) return { ok: false, error: "That filter is not valid. Reload the page." };
  if (query.period !== "week" && query.period !== "month") return { ok: false, error: "Choose weeks or months." };
  const c = await reportContext(slug, "member");
  if (!c.ok) return c;
  const { db, ws, role } = c.ctx;
  const today = todayIn(ws.timezone);
  try {
    const rowsP = Promise.all([
      rpcRows<CapacitySql>(db, "report_capacity", {
        p_ws: ws.id,
        p_from: query.from,
        p_to: query.to,
        p_period: query.period,
      }),
      teamIds.length ? loadGroups(db, ws.id) : Promise.resolve(null),
    ]).then(([rows, groups]) => {
      if (!groups) return rows;
      const map = groupLookup(groups).teamMembers;
      return rows.filter((r) => inGroups(r.member_id, teamIds, map));
    });

    let soldP: Promise<CapacityReport["soldVsDeliverable"]> = Promise.resolve(null);
    if (atLeast(role, "admin")) {
      const current = monthOf(today);
      const last = monthEndOf(addMonths(current, 2));
      soldP = Promise.all([
        rpcRows<RetainerMonthSql>(db, "report_retainer_months", { p_ws: ws.id, p_from: historyStart(current), p_to: last }),
        rpcRows<BudgetProjectSql>(db, "report_budget_projects", { p_ws: ws.id, p_from: current, p_to: last }),
        rpcRows<CapacitySql>(db, "report_capacity", { p_ws: ws.id, p_from: current, p_to: last, p_period: "month" }),
        loadCapacityAdjustments(db, ws.id, current, last),
      ]).then(([retainers, budgets, capacity, adjustments]) =>
        buildSoldVsDeliverable({
          currentMonth: current,
          today,
          histories: retainerHistories(retainers),
          budgets,
          capacity,
          billableTargetPct: ws.billableTargetPct,
          adjustments,
        }),
      );
    }

    const [rows, sold, adjustments] = await Promise.all([rowsP, soldP, loadCapacityAdjustments(db, ws.id, query.from, query.to)]);
    const built = buildCapacity(rows, { from: query.from, to: query.to, period: query.period, today }, adjustments);
    return {
      ok: true,
      report: { from: query.from, to: query.to, period: query.period, today, ...built, soldVsDeliverable: sold },
    };
  } catch (error) {
    console.error("Capacity report failed", error);
    return { ok: false, error: "The capacity report could not be loaded. Try again." };
  }
}

/**
 * Per active person, minutes logged in the seven days from weekStart against weekly capacity,
 * and the weekdays up to today with no entries (company holidays are not missing days). Owner and admin see everyone; a manager or
 * member sees themselves.
 */
export async function listMissingTime(
  slug: string,
  weekStart: string,
): Promise<Result<{ weekStart: string; weekEnd: string; today: string; people: MissingTimeRow[] }>> {
  if (!isDate(weekStart)) return { ok: false, error: "Choose a week." };
  const c = await reportContext(slug, "member");
  if (!c.ok) return c;
  const { db, ws } = c.ctx;
  const weekEnd = addDays(weekStart, 6);
  const today = todayIn(ws.timezone);
  try {
    const [rows, adjustments] = await Promise.all([
      rpcRows<CapacitySql>(db, "report_capacity", {
        p_ws: ws.id,
        p_from: weekStart,
        p_to: weekEnd,
        p_period: "day",
      }),
      loadCapacityAdjustments(db, ws.id, weekStart, weekEnd),
    ]);
    return { ok: true, weekStart, weekEnd, today, people: buildMissingTime(rows, weekStart, today, adjustments.holidays, adjustments.notTracking) };
  } catch (error) {
    console.error("Missing time failed", error);
    return { ok: false, error: "The week's time could not be loaded. Try again." };
  }
}
