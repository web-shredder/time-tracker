"use server";

// Project budgets from the screens: Edit budget, the Set budgets table, the estimate's rate in the
// project dialogs, the standard hourly rate for estimates, and the Projects report's row detail.
// Each reads and writes with the caller's session, so row-level security and
// public.set_project_budget (migration 0049) decide: owner, admin and a managing manager write a
// budget; a member reads no fee, rate or budget history.

import { refresh } from "next/cache";
import { parseOptionalMoney } from "@/domain/money";
import { resolveEstimateRate, type EstimateRate } from "@/domain/projects/budget";
import { describeBudgetChange, type BudgetChangeRow } from "@/domain/projects/budget-history";
import { weekStartOf } from "@/domain/reports/dates";
import type { EntryFilter } from "@/domain/reports/filter";
import { todayIn } from "@/domain/week";
import { addDays } from "@/domain/zoned";
import { context, dbMessage, fail, isId, NO_PERMISSION, type Result } from "./act";
import { readBudgetFields } from "./budget-fields";
import { canSeeProjectFees } from "@/domain/projects/fees";
import type { Ctx } from "./act";

/** True when the caller sees this project's fees and rates (canSeeProjectFees), read with their session. */
async function seesFeesOf(ctx: Ctx, projectId: string): Promise<boolean> {
  if (ctx.m.role === "owner" || ctx.m.role === "admin") return true;
  if (ctx.m.role !== "manager") return false;
  const { data } = await ctx.db
    .from("project_members")
    .select("is_manager")
    .eq("workspace_id", ctx.m.workspaceId)
    .eq("project_id", projectId)
    .eq("member_id", ctx.m.memberId)
    .maybeSingle();
  return canSeeProjectFees(ctx.m.role, data?.is_manager === true);
}
import { loadEstimateRates, loadStandardRate } from "./reports/projects";
import { loadTimeReport, TIME_MAX_DAYS, type TimeGroup } from "./reports/time";
import { loadWorkspace } from "./time-data";

export type BudgetInput = {
  /** The total fee (fixed fee) or the cap (hourly), in dollars as typed; empty for none. */
  fee: string;
  /** The hours budget as typed; empty for none. */
  hours: string;
  /** "estimated" when the hours are an accepted estimate. */
  source: "set" | "estimated";
  startsOn: string;
  endsOn: string;
  /** Why the budget changed, kept in the history. */
  note?: string;
};

/** Writes a fixed-fee or hourly project's fee or cap, hours budget and dates, with a note for the history. */
export async function setProjectBudget(slug: string, projectId: string, input: BudgetInput): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(projectId)) return fail("Choose a project.");
  if (!input || typeof input !== "object") return fail("The budget could not be read. Try again.");
  if (!(await seesFeesOf(c.ctx, projectId))) return fail(NO_PERMISSION);
  const { data: project, error: readError } = await c.ctx.db.from("projects").select("type").eq("workspace_id", c.ctx.m.workspaceId).eq("id", projectId).maybeSingle();
  if (readError) return fail(dbMessage(readError));
  if (!project) return fail("That project no longer exists.");
  if (project.type !== "fixed_fee" && project.type !== "hourly") return fail("Only fixed-fee and hourly projects have a budget.");
  const b = readBudgetFields({ fee: input.fee, budgetHours: input.hours, budgetSource: input.source, startsOn: input.startsOn, endsOn: input.endsOn }, project.type);
  if (!b.ok) return b;
  const note = String(input.note ?? "").trim();
  if (note.length > 500) return fail("Keep the note under 500 characters.");
  const { data, error } = await c.ctx.db.rpc("set_project_budget", {
    p_project: projectId,
    p_budget_minutes: b.value.budgetMinutes,
    p_source: b.value.budgetSource,
    p_budget_cents: b.value.budgetCents,
    p_starts_on: b.value.startsOn,
    p_ends_on: b.value.endsOn,
    p_note: note,
  });
  if (error) return fail(dbMessage(error));
  if (data !== true) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/**
 * The rate an estimate in a project dialog uses. An existing project: its own rate, people and
 * logged time. A new one: the typed project rate, else the chosen people's default billable
 * rates, else the standard rate. Owner, admin and manager; a member gets no rate.
 */
export async function estimateRateFor(
  slug: string,
  input: { projectId?: string | null; projectRate?: string; memberIds?: string[] },
): Promise<Result<{ rate: EstimateRate | null }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const ws = await loadWorkspace(db, m.workspaceId);
  const today = todayIn(ws.timezone);
  try {
    if (input?.projectId) {
      if (!isId(input.projectId)) return fail("Choose a project.");
      if (!(await seesFeesOf(c.ctx, input.projectId))) return { ok: true, rate: null };
      const rates = await loadEstimateRates(db, m.workspaceId, [input.projectId], today);
      return { ok: true, rate: rates.get(input.projectId) ?? null };
    }
    const typed = parseOptionalMoney(String(input?.projectRate ?? ""));
    const ids = (input?.memberIds ?? []).filter(isId).slice(0, 200);
    const [standard, rates] = await Promise.all([
      loadStandardRate(db, m.workspaceId),
      ids.length
        ? db.from("member_rates").select("member_id, cents, effective_from").eq("workspace_id", m.workspaceId).eq("kind", "billable").in("member_id", ids).lte("effective_from", today).order("effective_from")
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (rates.error) return fail(dbMessage(rates.error));
    const current = new Map<string, number>();
    for (const r of (rates.data ?? []) as { member_id: string; cents: number }[]) current.set(r.member_id, Number(r.cents));
    return {
      ok: true,
      rate: resolveEstimateRate({
        projectRateCents: typed.ok ? typed.value : null,
        people: ids.map((id) => ({ rateCents: current.get(id) ?? null, minutes: 0 })),
        workspaceRateCents: standard,
      }),
    };
  } catch (error) {
    console.error("Estimate rate failed", error);
    return fail("The rate for the estimate could not be read. Try again.");
  }
}

/** Saves the workspace's "Standard hourly rate for estimates"; empty clears it. Owner and admin. */
export async function saveStandardRate(slug: string, value: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const r = parseOptionalMoney(String(value ?? ""));
  if (!r.ok) return fail(`Standard hourly rate: ${r.error}.`);
  const { data, error } = await c.ctx.db
    .from("workspace_rate_settings")
    .upsert({ workspace_id: c.ctx.m.workspaceId, estimate_rate_cents: r.value, updated_at: new Date().toISOString() }, { onConflict: "workspace_id" })
    .select("workspace_id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

export type DetailLine = { key: string; label: string; minutes: number; filter: EntryFilter };
export type DetailWeek = { weekStart: string; minutes: number; filter: EntryFilter };
export type DetailChange = { changedAt: string; by: string | null; sentences: string[]; note: string };

/**
 * A project's row detail in the Projects report: hours to date by task and by person, the last
 * eight weeks of hours, and the budget change history in words, newest first.
 */
export async function projectBudgetDetail(
  slug: string,
  projectId: string,
  range: { from: string; to: string },
): Promise<Result<{ byTask: DetailLine[]; byPerson: DetailLine[]; weeks: DetailWeek[]; history: DetailChange[] }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(projectId)) return fail("Choose a project.");
  if (!(await seesFeesOf(c.ctx, projectId))) return fail("Only owners, admins and the project's managers can see its budget.");
  const { db, m } = c.ctx;
  const ws = await loadWorkspace(db, m.workspaceId);
  const today = todayIn(ws.timezone);
  const to = range?.to && range.to <= today ? range.to : today;
  const earliest = addDays(to, -(TIME_MAX_DAYS - 1));
  const from = range?.from && range.from > earliest ? range.from : earliest;
  const filter: EntryFilter = { from: from <= to ? from : to, to, projectIds: [projectId] };

  const lastWeek = weekStartOf(today, ws.weekStartsOn);
  const firstWeek = addDays(lastWeek, -7 * 7);
  const [tasks, people, weekRows, changes, project] = await Promise.all([
    loadTimeReport(slug, { filter, groupBy: "task", limit: 1 }),
    loadTimeReport(slug, { filter, groupBy: "person", limit: 1 }),
    db.from("time_entries").select("entry_date, minutes").eq("workspace_id", m.workspaceId).eq("project_id", projectId).gte("entry_date", firstWeek).lte("entry_date", today).limit(5000),
    db
      .from("project_budget_changes")
      .select("changed_at, changed_by, budget_minutes, budget_minutes_source, budget_cents, starts_on, ends_on, note")
      .eq("workspace_id", m.workspaceId)
      .eq("project_id", projectId)
      .order("changed_at")
      .order("id"),
    db.from("projects").select("type").eq("workspace_id", m.workspaceId).eq("id", projectId).maybeSingle(),
  ]);
  if (!tasks.ok) return tasks;
  if (!people.ok) return people;
  if (weekRows.error || changes.error || project.error) return fail("The project's detail could not be loaded. Try again.");

  const lines = (groups: TimeGroup[]) =>
    groups.map((g) => ({ key: g.key, label: g.label, minutes: g.minutes, filter: g.filter })).sort((a, b) => b.minutes - a.minutes);

  const byWeek = new Map<string, number>();
  for (const r of weekRows.data ?? []) {
    const w = weekStartOf(String(r.entry_date).slice(0, 10), ws.weekStartsOn);
    byWeek.set(w, (byWeek.get(w) ?? 0) + Number(r.minutes));
  }
  const weeks: DetailWeek[] = Array.from({ length: 8 }, (_, i) => {
    const weekStart = addDays(firstWeek, 7 * i);
    const end = addDays(weekStart, 6);
    return { weekStart, minutes: byWeek.get(weekStart) ?? 0, filter: { from: weekStart, to: end < today ? end : today, projectIds: [projectId] } };
  });

  // Names of the people who changed the budget; a manager reads every member's name.
  const ids = [...new Set((changes.data ?? []).map((r) => r.changed_by as string | null).filter((x): x is string => x !== null))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data } = await db.from("members").select("id, name, email").in("id", ids);
    for (const r of data ?? []) names.set(r.id as string, ((r.name as string) || (r.email as string)) ?? "");
  }
  const rows: BudgetChangeRow[] = (changes.data ?? []).map((r) => ({
    changedAt: String(r.changed_at),
    changedBy: (r.changed_by as string | null) ?? null,
    budgetMinutes: r.budget_minutes === null ? null : Number(r.budget_minutes),
    budgetSource: (r.budget_minutes_source as "set" | "estimated" | null) ?? null,
    budgetCents: r.budget_cents === null ? null : Number(r.budget_cents),
    startsOn: r.starts_on ? String(r.starts_on).slice(0, 10) : null,
    endsOn: r.ends_on ? String(r.ends_on).slice(0, 10) : null,
    note: String(r.note ?? ""),
  }));
  const feeWord = project.data?.type === "hourly" ? "Cap" : "Total fee";
  const history: DetailChange[] = rows
    .map((r, i) => ({
      changedAt: r.changedAt,
      by: r.changedBy ? (names.get(r.changedBy) ?? null) : null,
      sentences: describeBudgetChange(i === 0 ? null : rows[i - 1], r, feeWord),
      note: r.note,
    }))
    .filter((h) => h.sentences.length > 0 || h.note)
    .reverse();

  return { ok: true, byTask: lines(tasks.report.groups.groups), byPerson: lines(people.report.groups.groups), weeks, history };
}
