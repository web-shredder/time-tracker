import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dayCount } from "@/domain/reports/dates";
import { timeOffByHoliday, type CapacityAdjustments } from "@/domain/reports/capacity";
import type { BillingInfo } from "@/domain/reports/revenue";
import type { ProjectType } from "@/domain/reports/filter";
import { PROJECT_TYPES, type EntryFilter } from "@/domain/reports/filter";
import { atLeast, context, isDate, isId, type Ctx, type Result } from "../act";
import type { Role } from "@/lib/session";

// Shared parts of the report loaders. Each loader takes the workspace slug first, finds the
// caller's membership with requireMember (through act.context), and reads with the caller's own
// Supabase client, so row-level security and the report functions' role checks decide what
// comes back. Errors are returned as plain sentences.

/** Supabase's PostgREST returns at most this many rows per request (max_rows). */
export const PAGE_ROWS = 1000;

export const REPORT_ROLE_ERROR = "Only owners, admins and managers can see this report.";

export type ReportWorkspace = {
  id: string;
  timezone: string;
  weekStartsOn: 0 | 1;
  billableTargetPct: number;
};

export type ReportCtx = Ctx & { role: Role; ws: ReportWorkspace };

/** The caller's context for a report, or a refusal when their role is below min. */
export async function reportContext(slug: string, min: Role): Promise<Result<{ ctx: ReportCtx }>> {
  const c = await context(slug);
  if (!c.ok) return c;
  if (!atLeast(c.ctx.m.role, min)) return { ok: false, error: REPORT_ROLE_ERROR };
  const { data, error } = await c.ctx.db
    .from("workspaces")
    .select("id, timezone, week_starts_on, billable_target_pct")
    .eq("id", c.ctx.m.workspaceId)
    .single();
  if (error || !data) return { ok: false, error: "The workspace could not be read. Try again." };
  return {
    ok: true,
    ctx: {
      ...c.ctx,
      role: c.ctx.m.role,
      ws: {
        id: data.id as string,
        timezone: data.timezone as string,
        weekStartsOn: data.week_starts_on === 0 ? 0 : 1,
        billableTargetPct: data.billable_target_pct as number,
      },
    },
  };
}

/** Every row of a report function, read PAGE_ROWS at a time. The function must sort its rows. */
export async function rpcRows<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>, maxRows = 200_000): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const { data, error } = await db.rpc(fn, args).range(out.length, out.length + PAGE_ROWS - 1);
    if (error) throw new Error(`${fn}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE_ROWS) return out;
    if (out.length >= maxRows) throw new Error(`${fn}: more than ${maxRows} rows`);
  }
}

/** A refusal for a date range, or null when from and to are real dates in order and at most maxDays apart. */
export function rangeError(from: unknown, to: unknown, maxDays: number): string | null {
  if (!isDate(from) || !isDate(to)) return "Enter real dates.";
  if (to < from) return "The end date is before the start date.";
  if (dayCount(from, to) > maxDays) return "Choose a shorter date range.";
  return null;
}

const MAX_IDS = 500;

/** A refusal for an entry filter, or null when it is well formed. */
export function filterError(filter: EntryFilter, maxDays: number): string | null {
  if (!filter || typeof filter !== "object") return "Choose a date range.";
  const range = rangeError(filter.from, filter.to, maxDays);
  if (range) return range;
  for (const list of [filter.clientIds, filter.projectIds, filter.taskIds, filter.memberIds, filter.teamIds, filter.projectGroupIds, filter.taskGroupIds]) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > MAX_IDS || !list.every(isId)) return "That filter is not valid. Reload the page.";
  }
  if (filter.billable !== undefined && typeof filter.billable !== "boolean") return "That filter is not valid. Reload the page.";
  if (filter.asana !== undefined && filter.asana !== "with" && filter.asana !== "without") return "That filter is not valid. Reload the page.";
  if (filter.asanaTaskGids !== undefined) {
    if (!Array.isArray(filter.asanaTaskGids) || filter.asanaTaskGids.length > MAX_IDS || !filter.asanaTaskGids.every((g) => typeof g === "string" && /^[0-9]{1,30}$/.test(g))) {
      return "That filter is not valid. Reload the page.";
    }
  }
  if (filter.projectTypes !== undefined) {
    if (!Array.isArray(filter.projectTypes) || !filter.projectTypes.every((t) => PROJECT_TYPES.includes(t))) {
      return "That filter is not valid. Reload the page.";
    }
  }
  return null;
}

/** The filter as the p_* arguments of report_time_groups and report_time_entries. */
export function filterArgs(ws: string, filter: EntryFilter): Record<string, unknown> {
  const list = (ids?: string[]) => (ids && ids.length > 0 ? ids : null);
  return {
    p_ws: ws,
    p_from: filter.from,
    p_to: filter.to,
    p_client_ids: list(filter.clientIds),
    p_project_ids: list(filter.projectIds),
    p_task_ids: list(filter.taskIds),
    p_member_ids: list(filter.memberIds),
    p_billable: filter.billable ?? null,
    p_project_types: list(filter.projectTypes),
  };
}

/**
 * The company holidays from `from` to `to`, the time off the caller can see logged on them, and
 * the people whose "Tracks time" setting is off, for the capacity figures (personCapacity in src/domain/reports/capacity.ts).
 */
export async function loadCapacityAdjustments(db: SupabaseClient, wsId: string, from: string, to: string): Promise<CapacityAdjustments> {
  const { data, error } = await db
    .from("workspace_holidays")
    .select("holiday_on")
    .eq("workspace_id", wsId)
    .gte("holiday_on", from)
    .lte("holiday_on", to);
  if (error) throw new Error(`workspace_holidays: ${error.message}`);
  const holidays = (data ?? []).map((r) => String(r.holiday_on).slice(0, 10));
  const off = await db.from("members").select("id").eq("workspace_id", wsId).eq("tracks_time", false);
  if (off.error) throw new Error(`members: ${off.error.message}`);
  const notTracking = new Set((off.data ?? []).map((r) => r.id as string));
  if (holidays.length === 0) return { holidays, timeOffOnHolidays: new Map(), notTracking };
  const onHolidays = await db
    .from("time_entries")
    .select("member_id, entry_date, minutes, project:projects!inner(type)")
    .eq("workspace_id", wsId)
    .eq("project.type", "time_off")
    .in("entry_date", holidays)
    .limit(10_000);
  if (onHolidays.error) throw new Error(`time off on holidays: ${onHolidays.error.message}`);
  return {
    holidays,
    timeOffOnHolidays: timeOffByHoliday((onHolidays.data ?? []) as { member_id: string; entry_date: string; minutes: number }[]),
    notTracking,
  };
}

/**
 * The billed amounts (project_billings) from the month of `from` to the month of `to` that the
 * caller can read: every project for owner and admin, the projects they manage for a manager,
 * none for a member. With the project's type and client, for the revenue rule (revenue.ts).
 */
export async function loadBillings(db: SupabaseClient, wsId: string, from: string, to: string): Promise<BillingInfo[]> {
  const out: BillingInfo[] = [];
  for (;;) {
    const { data, error } = await db
      .from("project_billings")
      .select("project_id, month, amount_cents, project:projects!inner(type, client_id, client:clients!inner(name))")
      .eq("workspace_id", wsId)
      .gte("month", `${from.slice(0, 7)}-01`)
      .lte("month", to)
      .order("project_id")
      .order("month")
      .range(out.length, out.length + PAGE_ROWS - 1);
    if (error) throw new Error(`project_billings: ${error.message}`);
    type Row = { project_id: string; month: string; amount_cents: number | string; project: { type: ProjectType; client_id: string; client: { name: string } } };
    const rows = (data ?? []) as unknown as Row[];
    for (const r of rows) {
      out.push({
        projectId: r.project_id,
        projectType: r.project.type,
        clientId: r.project.client_id,
        clientName: r.project.client.name,
        month: String(r.month).slice(0, 10),
        amountCents: Number(r.amount_cents),
      });
    }
    if (rows.length < PAGE_ROWS) return out;
  }
}
