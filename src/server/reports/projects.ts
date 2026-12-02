import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { budgetEstimate, resolveEstimateRate, type EstimatePerson, type EstimateRate } from "@/domain/projects/budget";
import { costVisibleTo } from "@/domain/reports/cost";
import { buildProjectsReport, type ProjectBudgetSql, type ProjectsReport } from "@/domain/reports/projects";
import { todayIn } from "@/domain/week";
import { inGroups } from "@/domain/groups/filter";
import { isId, type Result } from "../act";
import { groupLookup, loadGroups } from "../group-data";
import { PAGE_ROWS, reportContext } from "./shared";
import { loadUsageMonths } from "./usage";

export type { ProjectReportRow, ProjectsReport, ProjectStatus } from "@/domain/reports/projects";
import type { ProjectReportRow } from "@/domain/reports/projects";

/** The workspace's holidays as a set of dates, for working-day counts. */
export async function loadHolidaySet(db: SupabaseClient, wsId: string): Promise<Set<string>> {
  const { data, error } = await db.from("workspace_holidays").select("holiday_on").eq("workspace_id", wsId);
  if (error) throw new Error(`workspace_holidays: ${error.message}`);
  return new Set((data ?? []).map((r) => String(r.holiday_on).slice(0, 10)));
}

/** The workspace's "Standard hourly rate for estimates", or null. Owner, admin and manager read it. */
export async function loadStandardRate(db: SupabaseClient, wsId: string): Promise<number | null> {
  const { data, error } = await db.from("workspace_rate_settings").select("estimate_rate_cents").eq("workspace_id", wsId).maybeSingle();
  if (error) throw new Error(`workspace_rate_settings: ${error.message}`);
  return data?.estimate_rate_cents == null ? null : Number(data.estimate_rate_cents);
}

/**
 * The rate each project's estimate uses (resolveEstimateRate): the project rate, else the blend
 * of its assigned people's billable rates on it (a person's project rate, else their default
 * rate in effect today), weighted by logged minutes past 20 hours, else the standard rate.
 * Reads with the caller's session: billable rates reach owner, admin and manager only.
 */
export async function loadEstimateRates(db: SupabaseClient, wsId: string, projectIds: string[], today: string): Promise<Map<string, EstimateRate | null>> {
  const out = new Map<string, EstimateRate | null>();
  if (projectIds.length === 0) return out;
  const [projectRates, members, memberRates, personRates, standard, minutes] = await Promise.all([
    db.from("project_rates").select("project_id, rate_cents").eq("workspace_id", wsId).in("project_id", projectIds),
    db.from("project_members").select("project_id, member_id, member:members!inner(archived_at)").eq("workspace_id", wsId).in("project_id", projectIds),
    db.from("project_member_rates").select("project_id, member_id, rate_cents").eq("workspace_id", wsId).in("project_id", projectIds),
    db.from("member_rates").select("member_id, cents, effective_from").eq("workspace_id", wsId).eq("kind", "billable").lte("effective_from", today).order("effective_from"),
    loadStandardRate(db, wsId),
    loggedMinutesByPerson(db, wsId, projectIds),
  ]);
  for (const r of [projectRates, members, memberRates, personRates]) if (r.error) throw new Error(`estimate rates: ${r.error.message}`);
  const projectRate = new Map((projectRates.data ?? []).map((r) => [r.project_id as string, Number(r.rate_cents)]));
  const personOnProject = new Map((memberRates.data ?? []).map((r) => [`${r.project_id}|${r.member_id}`, Number(r.rate_cents)]));
  // Ordered by effective_from, so the last row per person is the one in effect today.
  const defaultRate = new Map<string, number>();
  for (const r of personRates.data ?? []) defaultRate.set(r.member_id as string, Number(r.cents));
  const people = new Map<string, EstimatePerson[]>();
  for (const r of (members.data ?? []) as unknown as { project_id: string; member_id: string; member: { archived_at: string | null } }[]) {
    if (r.member.archived_at !== null) continue;
    const list = people.get(r.project_id) ?? [];
    list.push({
      rateCents: personOnProject.get(`${r.project_id}|${r.member_id}`) ?? defaultRate.get(r.member_id) ?? null,
      minutes: minutes.get(`${r.project_id}|${r.member_id}`) ?? 0,
    });
    people.set(r.project_id, list);
  }
  for (const id of projectIds) {
    out.set(id, resolveEstimateRate({ projectRateCents: projectRate.get(id) ?? null, people: people.get(id) ?? [], workspaceRateCents: standard }));
  }
  return out;
}

/** Minutes logged per project and person, keyed "project|member". */
async function loggedMinutesByPerson(db: SupabaseClient, wsId: string, projectIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await db
      .from("time_entries")
      .select("project_id, member_id, minutes")
      .eq("workspace_id", wsId)
      .in("project_id", projectIds)
      .order("id")
      .range(from, from + PAGE_ROWS - 1);
    if (error) throw new Error(`time_entries: ${error.message}`);
    for (const r of data ?? []) {
      const key = `${r.project_id}|${r.member_id}`;
      out.set(key, (out.get(key) ?? 0) + Number(r.minutes));
    }
    if ((data ?? []).length < PAGE_ROWS || from > 200_000) return out;
  }
}

/** The raw rows and holidays behind the report, for the report and the other screens that show project budgets. */
export async function loadProjectBudgetRows(db: SupabaseClient, wsId: string, today: string): Promise<ProjectBudgetSql[]> {
  const { data, error } = await db.rpc("report_project_budgets", { p_ws: wsId, p_today: today });
  if (error) throw new Error(`report_project_budgets: ${error.message}`);
  return ((data ?? []) as ProjectBudgetSql[]).map((r) => ({
    ...r,
    starts_on: r.starts_on ? String(r.starts_on).slice(0, 10) : null,
    ends_on: r.ends_on ? String(r.ends_on).slice(0, 10) : null,
    first_entry_on: r.first_entry_on ? String(r.first_entry_on).slice(0, 10) : null,
    last_entry_on: r.last_entry_on ? String(r.last_entry_on).slice(0, 10) : null,
    months: (r.months ?? []).map((m) => ({ ...m, month: String(m.month).slice(0, 10) })),
  }));
}

/**
 * The Projects report on today: each active fixed-fee and hourly project the caller may report on
 * (owner and admin every one, a manager the ones they manage), with its status and, without an
 * hours budget, the estimate from its fee. Only an owner gets cost and margin.
 */
export async function loadProjectsReport(slug: string, projectGroupIds: string[] = []): Promise<Result<{ report: ProjectsReport; standardRateCents: number | null; rates: Record<string, EstimateRate | null> }>> {
  if (!projectGroupIds.every(isId)) return { ok: false, error: "That filter is not valid. Reload the page." };
  const c = await reportContext(slug, "manager");
  if (!c.ok) return c;
  const { db, ws, role } = c.ctx;
  const today = todayIn(ws.timezone);
  try {
    let rows = await loadProjectBudgetRows(db, ws.id, today);
    if (projectGroupIds.length) {
      const map = groupLookup(await loadGroups(db, ws.id)).groupProjects;
      rows = rows.filter((r) => inGroups(r.project_id, projectGroupIds, map));
    }
    const earliest = rows.reduce<string>((min, r) => {
      const d = r.starts_on ?? r.first_entry_on;
      return d && d < min ? d : min;
    }, today);
    const [holidays, usage, rates, standard] = await Promise.all([
      loadHolidaySet(db, ws.id),
      loadUsageMonths(db, ws.id, earliest, today),
      loadEstimateRates(
        db,
        ws.id,
        rows.filter((r) => r.budget_minutes === null).map((r) => r.project_id),
        today,
      ),
      loadStandardRate(db, ws.id),
    ]);
    const report = buildProjectsReport(rows, today, holidays, usage, costVisibleTo(role));
    for (const row of report.rows) {
      if (row.budgetMinutes === null) row.estimate = budgetEstimate(row.feeCents, rates.get(row.projectId) ?? null);
    }
    return { ok: true, report, standardRateCents: standard, rates: Object.fromEntries(rates) };
  } catch (error) {
    console.error("Projects report failed", error);
    return { ok: false, error: "The projects report could not be loaded. Try again." };
  }
}

/**
 * Rows of the Projects report for the project page header (one id) and the Projects list (null:
 * every project; AI usage is left out there, since the list shows no margin). A project that is
 * not an active fixed-fee or hourly one, or that the caller may not report on, has no row.
 */
export async function loadBudgetRowsFor(
  db: SupabaseClient,
  wsId: string,
  today: string,
  role: string,
  projectIds: string[] | null,
): Promise<ProjectReportRow[]> {
  let rows = await loadProjectBudgetRows(db, wsId, today);
  if (projectIds) rows = rows.filter((r) => projectIds.includes(r.project_id));
  if (rows.length === 0) return [];
  const earliest = rows.reduce<string>((min, r) => {
    const d = r.starts_on ?? r.first_entry_on;
    return d && d < min ? d : min;
  }, today);
  const [holidays, usage, rates] = await Promise.all([
    loadHolidaySet(db, wsId),
    projectIds ? loadUsageMonths(db, wsId, earliest, today) : Promise.resolve([]),
    loadEstimateRates(
      db,
      wsId,
      rows.filter((r) => r.budget_minutes === null).map((r) => r.project_id),
      today,
    ),
  ]);
  const report = buildProjectsReport(rows, today, holidays, usage, costVisibleTo(role));
  for (const row of report.rows) {
    if (row.budgetMinutes === null) row.estimate = budgetEstimate(row.feeCents, rates.get(row.projectId) ?? null);
  }
  return report.rows;
}
