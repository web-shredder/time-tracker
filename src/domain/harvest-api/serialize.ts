// Rows from the hv_* database functions (migration 0052) as Harvest API v2 objects. Pure, so the
// contract tests check each object against fields.ts.
//
// Two layers decide money and personal fields. The database returns a billable rate or fee only to
// an owner, an admin or a manager-role person who manages the project, and never a cost. Here, a
// rate or fee is also dropped unless the token has rates:read, another person's email unless the
// token's person is an owner or admin and the token has people:read, and every cost field is null.

import { dollarsOf, formatTimeOfDay, hoursOf } from "./params";
import { utcToZoned } from "../zoned";

export type Role = "owner" | "admin" | "manager" | "member";

export type Grants = {
  role: Role;
  /** The token's person: their member id. */
  memberId: string;
  /** rates:read */
  rates: boolean;
  /** people:read */
  people: boolean;
};

export const CURRENCY = "USD";

const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString().replace(/\.\d{3}Z$/, "Z");
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const day = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const num = (v: unknown): number => Number(v);
const rate = (cents: unknown, g: Grants): number | null => (g.rates && cents !== null && cents !== undefined ? dollarsOf(Number(cents)) : null);

export function splitName(name: string): { first_name: string; last_name: string } {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  const at = clean.indexOf(" ");
  return at === -1 ? { first_name: clean, last_name: "" } : { first_name: clean.slice(0, at), last_name: clean.slice(at + 1) };
}

export function accessRoles(role: Role): string[] {
  return role === "owner" || role === "admin" ? ["administrator"] : [role];
}

// ---------------------------------------------------------------------------------------------

export type CompanyRow = { name: string; timezone: string; week_starts_on: number; read_only: boolean };

export function companyJson(r: CompanyRow, origin: string): Record<string, unknown> {
  const host = (() => {
    try {
      return new URL(origin).host;
    } catch {
      return "";
    }
  })();
  return {
    base_uri: origin,
    full_domain: host,
    name: r.name,
    is_active: !r.read_only,
    week_start_day: Number(r.week_starts_on) === 0 ? "Sunday" : "Monday",
    wants_timestamp_timers: false,
    time_format: "decimal",
    date_format: "%Y-%m-%d",
    plan_type: "",
    clock: "12h",
    currency_code_display: "iso_code_none",
    currency_symbol_display: "symbol_before",
    decimal_symbol: ".",
    thousands_separator: ",",
    color_scheme: "",
    weekly_capacity: 0,
    expense_feature: false,
    invoice_feature: false,
    estimate_feature: false,
    approval_feature: false,
    team_feature: true,
  };
}

export type UserRow = {
  id: string;
  int_id: number | string;
  name: string;
  email: string;
  role: Role;
  weekly_capacity_minutes: number;
  is_active: boolean;
  avatar_url: string | null;
  default_rate_cents: number | null;
  team_names: string[] | null;
  created_at: unknown;
  updated_at: unknown;
};

export function canSeeEmail(g: Grants, memberId: string): boolean {
  return memberId === g.memberId || ((g.role === "owner" || g.role === "admin") && g.people);
}

export function userJson(r: UserRow, g: Grants, timezone: string): Record<string, unknown> {
  return {
    id: num(r.int_id),
    ...splitName(r.name || ""),
    email: canSeeEmail(g, r.id) ? r.email : null,
    telephone: "",
    timezone,
    has_access_to_all_future_projects: false,
    is_contractor: false,
    is_active: r.is_active,
    weekly_capacity: num(r.weekly_capacity_minutes) * 60,
    default_hourly_rate: rate(r.default_rate_cents, g),
    cost_rate: null,
    roles: r.team_names ?? [],
    access_roles: accessRoles(r.role),
    avatar_url: r.avatar_url ?? "",
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type BillableRateRow = { int_id: number | string; cents: number; start_date: unknown; end_date: unknown; created_at: unknown; updated_at: unknown };

export function billableRateJson(r: BillableRateRow): Record<string, unknown> {
  return {
    id: num(r.int_id),
    amount: dollarsOf(num(r.cents)),
    start_date: day(r.start_date),
    end_date: day(r.end_date),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type ClientRow = { id: string; int_id: number | string; name: string; is_active: boolean; created_at: unknown; updated_at: unknown };

export function clientJson(r: ClientRow): Record<string, unknown> {
  return {
    id: num(r.int_id),
    name: r.name,
    is_active: r.is_active,
    address: null,
    statement_key: "",
    currency: CURRENCY,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type ProjectRow = {
  id: string;
  int_id: number | string;
  name: string;
  type: "retainer" | "fixed_fee" | "hourly" | "internal" | "time_off";
  client_id: string;
  client_int: number | string;
  client_name: string;
  is_active: boolean;
  open_to_all: boolean;
  starts_on: unknown;
  ends_on: unknown;
  budget_minutes: number | null;
  budget_monthly: boolean;
  fee_cents: number | string | null;
  rate_cents: number | null;
  monthly_fee_cents: number | string | null;
  can_see_money: boolean;
  caller_assigned: boolean;
  caller_manages: boolean;
  created_at: unknown;
  updated_at: unknown;
};

export function projectJson(r: ProjectRow, g: Grants): Record<string, unknown> {
  const billable = r.type === "retainer" || r.type === "fixed_fee" || r.type === "hourly";
  const hasBudget = r.budget_minutes !== null && r.budget_minutes !== undefined;
  const money = g.rates && r.can_see_money;
  return {
    id: num(r.int_id),
    client: { id: num(r.client_int), name: r.client_name, currency: CURRENCY },
    name: r.name,
    code: "",
    currency: CURRENCY,
    is_active: r.is_active,
    is_billable: billable,
    is_fixed_fee: r.type === "fixed_fee",
    bill_by: !billable ? "none" : r.rate_cents !== null && r.rate_cents !== undefined ? "Project" : "People",
    hourly_rate: rate(r.rate_cents, g),
    budget_by: hasBudget ? "project" : "none",
    budget_is_monthly: r.type === "retainer" && hasBudget,
    budget: hasBudget ? hoursOf(num(r.budget_minutes)) : null,
    cost_budget: null,
    cost_budget_include_expenses: false,
    notify_when_over_budget: hasBudget,
    over_budget_notification_percentage: 80,
    over_budget_notification_date: null,
    show_budget_to_all: false,
    fee: r.type === "fixed_fee" ? rate(r.fee_cents, g) : null,
    fee_schedule: money ? "single" : null,
    milestones: money ? [] : null,
    notes: "",
    starts_on: day(r.starts_on),
    ends_on: day(r.ends_on),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    tags: [],
  };
}

export type TaskRow = { id: string; int_id: number | string; name: string; billable_default: boolean; is_default: boolean; is_active: boolean; created_at: unknown; updated_at: unknown };

export function taskJson(r: TaskRow): Record<string, unknown> {
  return {
    id: num(r.int_id),
    name: r.name,
    billable_by_default: r.billable_default,
    default_hourly_rate: 0,
    is_default: r.is_default,
    is_active: r.is_active,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type TaskAssignmentRow = {
  project_id: string;
  task_id: string;
  int_id: number | string;
  project_int: number | string;
  project_name: string;
  task_int: number | string;
  task_name: string;
  is_active: boolean;
  billable: boolean;
  hourly_rate_cents: number | null;
  created_at: unknown;
  updated_at: unknown;
};

export function taskAssignmentJson(r: TaskAssignmentRow, g: Grants): Record<string, unknown> {
  return {
    id: num(r.int_id),
    project: { id: num(r.project_int), name: r.project_name, code: "" },
    task: { id: num(r.task_int), name: r.task_name },
    is_active: r.is_active,
    billable: r.billable,
    hourly_rate: rate(r.hourly_rate_cents, g),
    budget: null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type UserAssignmentRow = {
  project_id: string;
  member_id: string;
  int_id: number | string;
  project_int: number | string;
  project_name: string;
  client_int: number | string;
  client_name: string;
  user_int: number | string;
  user_name: string;
  is_active: boolean;
  is_project_manager: boolean;
  has_own_rate: boolean;
  hourly_rate_cents: number | null;
  created_at: unknown;
  updated_at: unknown;
};

export function userAssignmentJson(r: UserAssignmentRow, g: Grants): Record<string, unknown> {
  return {
    id: num(r.int_id),
    project: { id: num(r.project_int), name: r.project_name, code: "" },
    user: { id: num(r.user_int), name: r.user_name },
    is_active: r.is_active,
    is_project_manager: r.is_project_manager,
    use_default_rates: !r.has_own_rate,
    hourly_rate: rate(r.hourly_rate_cents, g),
    budget: null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

/** A user's assignment with the project's tasks, for /users/{id}/project_assignments. */
export function projectAssignmentJson(r: UserAssignmentRow, tasks: TaskAssignmentRow[], g: Grants): Record<string, unknown> {
  return {
    id: num(r.int_id),
    is_active: r.is_active,
    is_project_manager: r.is_project_manager,
    use_default_rates: !r.has_own_rate,
    hourly_rate: rate(r.hourly_rate_cents, g),
    budget: null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    project: { id: num(r.project_int), name: r.project_name, code: "" },
    client: { id: num(r.client_int), name: r.client_name },
    task_assignments: tasks.map((t) => ({
      id: num(t.int_id),
      billable: t.billable,
      is_active: t.is_active,
      created_at: iso(t.created_at),
      updated_at: iso(t.updated_at),
      hourly_rate: rate(t.hourly_rate_cents, g),
      budget: null,
      task: { id: num(t.task_int), name: t.task_name },
    })),
  };
}

export type RoleRow = { id: string; int_id: number | string; name: string; user_ints: (number | string)[] | null; is_active: boolean; created_at: unknown; updated_at: unknown };

export function roleJson(r: RoleRow): Record<string, unknown> {
  return {
    id: num(r.int_id),
    name: r.name,
    user_ids: (r.user_ints ?? []).map(num),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type EntryRow = {
  ref: string;
  int_id: number | string;
  spent_date: unknown;
  member_id: string;
  user_int: number | string;
  user_name: string;
  client_int: number | string;
  client_name: string;
  project_id: string;
  project_int: number | string;
  project_name: string;
  task_id: string;
  task_int: number | string;
  task_name: string;
  ua_int: number | string | null;
  ua_is_manager: boolean | null;
  ua_active: boolean | null;
  ua_rate_cents: number | null;
  ua_created_at: unknown;
  ua_updated_at: unknown;
  ta_int: number | string | null;
  ta_billable: boolean | null;
  ta_active: boolean | null;
  ta_rate_cents: number | null;
  ta_created_at: unknown;
  ta_updated_at: unknown;
  minutes: number | null;
  note: string;
  starts_at: unknown;
  ends_at: unknown;
  billable: boolean;
  is_locked: boolean;
  asana_task_gid: string | null;
  asana_task_name: string | null;
  is_running: boolean;
  timer_started_at: unknown;
  budgeted: boolean;
  billable_rate_cents: number | null;
  created_at: unknown;
  updated_at: unknown;
  total_count?: number | string;
};

export const LOCKED_REASON = "The month is closed. An owner or admin can reopen it in Settings.";

export function entryJson(r: EntryRow, g: Grants, timezone: string, now: Date = new Date()): Record<string, unknown> {
  const running = r.is_running === true;
  const startedMs = running ? new Date(String(r.timer_started_at instanceof Date ? r.timer_started_at.toISOString() : r.timer_started_at)).getTime() : 0;
  const minutes = running ? Math.max(0, Math.floor((now.getTime() - startedMs) / 60_000)) : num(r.minutes);
  const hours = hoursOf(minutes);
  const clock = (v: unknown) => {
    if (v === null || v === undefined) return null;
    const z = utcToZoned(v instanceof Date ? v.toISOString() : String(v), timezone);
    return formatTimeOfDay(z.minutes);
  };
  return {
    id: num(r.int_id),
    spent_date: day(r.spent_date),
    user: { id: num(r.user_int), name: r.user_name },
    // On a project open to everyone, a person may log time without an assignment; Harvest
    // clients expect the object, so it is sent with id 0.
    user_assignment:
      r.ua_int === null || r.ua_int === undefined
        ? { id: 0, is_project_manager: false, is_active: true, budget: null, created_at: iso(r.created_at), updated_at: iso(r.created_at), hourly_rate: null }
        : {
            id: num(r.ua_int),
            is_project_manager: r.ua_is_manager === true,
            is_active: r.ua_active === true,
            budget: null,
            created_at: iso(r.ua_created_at),
            updated_at: iso(r.ua_updated_at ?? r.ua_created_at),
            hourly_rate: rate(r.ua_rate_cents, g),
          },
    client: { id: num(r.client_int), name: r.client_name },
    project: { id: num(r.project_int), name: r.project_name, code: "" },
    task: { id: num(r.task_int), name: r.task_name },
    task_assignment:
      r.ta_int === null || r.ta_int === undefined
        ? { id: 0, billable: r.billable, is_active: false, created_at: iso(r.created_at), updated_at: iso(r.created_at), hourly_rate: null, budget: null }
        : {
            id: num(r.ta_int),
            billable: r.ta_billable === true,
            is_active: r.ta_active === true,
            created_at: iso(r.ta_created_at),
            updated_at: iso(r.ta_updated_at ?? r.ta_created_at),
            hourly_rate: rate(r.ta_rate_cents, g),
            budget: null,
          },
    external_reference: r.asana_task_gid
      ? {
          id: r.asana_task_gid,
          group_id: null,
          account_id: null,
          permalink: `https://app.asana.com/0/0/${r.asana_task_gid}`,
          service: "app.asana.com",
          service_icon_url: null,
        }
      : null,
    invoice: null,
    hours,
    hours_without_timer: running ? 0 : hours,
    rounded_hours: hours,
    notes: r.note === "" ? null : r.note,
    is_locked: r.is_locked === true,
    locked_reason: r.is_locked ? LOCKED_REASON : null,
    is_closed: false,
    approval_status: "unsubmitted",
    is_billed: false,
    timer_started_at: running ? isoOrNull(r.timer_started_at) : null,
    started_time: clock(r.starts_at),
    ended_time: running ? null : clock(r.ends_at),
    is_running: running,
    billable: r.billable,
    budgeted: r.budgeted === true,
    billable_rate: rate(r.billable_rate_cents, g),
    cost_rate: null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export type ReportRow = {
  key_id: string;
  key_int: number | string | null;
  key_name: string | null;
  client_int: number | string | null;
  client_name: string | null;
  minutes: number | string;
  billable_minutes: number | string | null;
  billable_cent_minutes: number | string | null;
  money_hidden: boolean;
};

/** The billable amount in dollars, or null when the token may not read it. */
export function reportAmount(r: ReportRow, g: Grants): number | null {
  if (!g.rates || r.money_hidden || r.billable_cent_minutes === null) return null;
  return Math.round(Number(r.billable_cent_minutes) / 60) / 100;
}

export function timeReportJson(group: "clients" | "projects" | "tasks" | "team", r: ReportRow, g: Grants, people?: Map<string, { capacity: number; avatar: string }>): Record<string, unknown> {
  const amount = reportAmount(r, g);
  const totals = {
    total_hours: hoursOf(num(r.minutes)),
    billable_hours: hoursOf(num(r.billable_minutes ?? 0)),
    currency: amount === null ? null : CURRENCY,
    billable_amount: amount,
  };
  const keyInt = num(r.key_int);
  if (group === "clients") return { client_id: keyInt, client_name: r.key_name ?? "", ...totals };
  if (group === "projects") return { project_id: keyInt, project_name: r.key_name ?? "", client_id: num(r.client_int), client_name: r.client_name ?? "", ...totals };
  if (group === "tasks") return { task_id: keyInt, task_name: r.key_name ?? "", ...totals };
  const p = people?.get(r.key_id);
  return {
    user_id: keyInt,
    user_name: r.key_name ?? "",
    is_contractor: false,
    ...totals,
    weekly_capacity: p ? p.capacity * 60 : 0,
    avatar_url: p?.avatar ?? "",
  };
}
