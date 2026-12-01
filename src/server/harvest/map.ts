// Pure mappers from Harvest API v2 JSON to time-tracker rows. Rows keep Harvest ids for the
// records they point at; the import resolves those ids to workspace uuids.
//
// Harvest facts these mappers rely on (API v2 docs and one recorded page per endpoint):
// - Money fields are dollars as floats; capacity is seconds per week.
// - budget_by is one of project | project_cost | task | task_fees | person | none.
//   project, task and person budget hours in `budget`; project_cost and task_fees budget
//   dollars in `cost_budget`.
// - bill_by is one of Project | Tasks | People | none. `hourly_rate` on a project is its rate
//   when bill_by is Project; `hourly_rate` on a user assignment is the person's rate on that
//   project when bill_by is People.
// - Records have no archive timestamp; is_active = false means archived, so updated_at is used.

export type HarvestRef = { id: number; name: string };

export type HarvestClient = {
  id: number;
  name: string;
  is_active: boolean;
  address: string | null;
  statement_key: string;
  currency: string;
  created_at: string;
  updated_at: string;
};

export type HarvestTask = {
  id: number;
  name: string;
  billable_by_default: boolean;
  is_default: boolean;
  is_active: boolean;
  default_hourly_rate: number | null;
  created_at: string;
  updated_at: string;
};

export type HarvestUser = {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  is_active: boolean;
  /** Seconds per week. */
  weekly_capacity: number;
  default_hourly_rate: number | null;
  cost_rate: number | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
};

export type HarvestBillBy = "Project" | "Tasks" | "People" | "none";
export type HarvestBudgetBy = "project" | "project_cost" | "task" | "task_fees" | "person" | "none";

export type HarvestProject = {
  id: number;
  name: string;
  code: string | null;
  is_active: boolean;
  is_billable: boolean;
  is_fixed_fee: boolean;
  bill_by: HarvestBillBy;
  hourly_rate: number | null;
  /** Hours, when budget_by is project, task or person. */
  budget: number | null;
  budget_by: HarvestBudgetBy;
  budget_is_monthly: boolean;
  /** Dollars, when budget_by is project_cost or task_fees. */
  cost_budget: number | null;
  fee: number | null;
  starts_on: string | null;
  ends_on: string | null;
  client: HarvestRef & { currency?: string };
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
};

export type HarvestTaskAssignment = {
  id: number;
  billable: boolean;
  is_active: boolean;
  hourly_rate: number | null;
  budget: number | null;
  project: HarvestRef & { code?: string | null };
  task: HarvestRef;
  created_at: string;
  updated_at: string;
};

export type HarvestUserAssignment = {
  id: number;
  is_project_manager: boolean;
  is_active: boolean;
  use_default_rates: boolean;
  hourly_rate: number | null;
  budget: number | null;
  project: HarvestRef & { code?: string | null };
  user: HarvestRef;
  created_at: string;
  updated_at: string;
};

export type HarvestExternalReference = {
  id: string;
  group_id?: string | null;
  permalink?: string | null;
  service?: string | null;
  service_icon_url?: string | null;
};

export type HarvestTimeEntry = {
  id: number;
  spent_date: string;
  /** Unrounded hours. The import stores these, not rounded_hours. */
  hours: number;
  /** Hours after the account's time rounding setting; used only in reconciliation. */
  rounded_hours?: number;
  notes: string | null;
  billable: boolean;
  billable_rate: number | null;
  cost_rate: number | null;
  is_running: boolean;
  is_locked?: boolean;
  approval_status?: string;
  external_reference?: HarvestExternalReference | null;
  client?: HarvestRef & { currency?: string };
  user: HarvestRef;
  project: HarvestRef & { code?: string | null };
  task: HarvestRef;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
};

/** Longest entry the tracker accepts from people: one day. */
export const DAY_MINUTES = 1440;
/**
 * Longest entry the import accepts. Harvest allows entries over 24 hours (a week of work logged
 * on one date); migration 0011 lets imported entries hold up to a week so those hours are kept.
 */
export const MAX_IMPORT_MINUTES = 10080;

export type ProjectType = "retainer" | "fixed_fee" | "hourly" | "internal" | "time_off";

const HOUR_BUDGETS: HarvestBudgetBy[] = ["project", "task", "person"];
const MONEY_BUDGETS: HarvestBudgetBy[] = ["project_cost", "task_fees"];

/** Whole minutes, minimum 1; 0 for zero or negative hours (the import skips those). */
export function hoursToMinutes(hours: number): number {
  if (!(hours > 0)) return 0;
  return Math.max(1, Math.round(hours * 60));
}

export function dollarsToCents(dollars: number | null | undefined): number | null {
  if (dollars === null || dollars === undefined) return null;
  return Math.round(dollars * 100);
}

const archivedAt = (r: { is_active: boolean; updated_at: string }) => (r.is_active ? null : r.updated_at);
const dateOf = (timestamp: string) => timestamp.slice(0, 10);

export type ClientRow = { harvest_id: number; name: string; archived_at: string | null };

export function mapClient(c: HarvestClient): ClientRow {
  return { harvest_id: c.id, name: c.name, archived_at: archivedAt(c) };
}

export type TaskRow = {
  harvest_id: number;
  name: string;
  billable_default: boolean;
  add_to_new_projects: boolean;
  archived_at: string | null;
};

export function mapTask(t: HarvestTask): TaskRow {
  return {
    harvest_id: t.id,
    name: t.name,
    billable_default: t.billable_by_default,
    add_to_new_projects: t.is_default,
    archived_at: archivedAt(t),
  };
}

export type UserRow = {
  harvest_id: number;
  email: string;
  name: string;
  weekly_capacity_minutes: number;
  archived_at: string | null;
  billable_rate_cents: number | null;
  cost_rate_cents: number | null;
  /** The user's created date, the effective date of their rates when they have no entries. */
  created_on: string;
};

/** The email domain given to Harvest people who have no email or share one with another person. */
export const PLACEHOLDER_EMAIL_DOMAIN = "harvest-import.invalid";

export const placeholderEmail = (harvestId: number) => `harvest-user-${harvestId}@${PLACEHOLDER_EMAIL_DOMAIN}`;

/**
 * The email each Harvest person is stored under. A tracker workspace has one member per email,
 * and Harvest can have a person with no email or two people with the same email. Those people
 * still get a member, so their time is kept: the first person to claim an email (active people
 * first, then the lowest Harvest id) keeps it, and the others get a placeholder address in the
 * reserved .invalid domain, which can never sign in or match a sign-in.
 */
export function assignEmails(users: readonly HarvestUser[]): Map<number, string> {
  const order = [...users].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.id - b.id);
  const taken = new Set<string>();
  const out = new Map<number, string>();
  for (const u of order) {
    const email = (u.email ?? "").trim();
    const key = email.toLowerCase();
    if (email && !taken.has(key)) {
      taken.add(key);
      out.set(u.id, email);
    } else {
      out.set(u.id, placeholderEmail(u.id));
    }
  }
  return out;
}

export function mapUser(u: HarvestUser, email: string = u.email): UserRow {
  return {
    harvest_id: u.id,
    email,
    name: `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim(),
    weekly_capacity_minutes: Math.round((u.weekly_capacity ?? 0) / 60),
    archived_at: archivedAt(u),
    billable_rate_cents: dollarsToCents(u.default_hourly_rate),
    cost_rate_cents: dollarsToCents(u.cost_rate),
    created_on: dateOf(u.created_at),
  };
}

export type ProjectRow = {
  harvest_id: number;
  client_harvest_id: number;
  name: string;
  type: ProjectType;
  budget_minutes: number | null;
  budget_cents: number | null;
  starts_on: string | null;
  ends_on: string | null;
  archived_at: string | null;
  /** project_rates.rate_cents, set when the project bills by project. */
  rate_cents: number | null;
  retainer: { effective_from: string; monthly_minutes: number; monthly_fee_cents: number | null } | null;
};

/**
 * A non-billable project whose whole name is one of these is the time off project, such as
 * "PTO", "PTO ONLY" or "Time Off". Whole names only, so "Holiday party" stays internal.
 */
const TIME_OFF_NAME = /^\s*(pto|paid time off|time off|vacation|holidays?|leave|pto and holidays)( only)?\s*$/i;

export function projectType(p: HarvestProject): ProjectType {
  if (!p.is_billable && TIME_OFF_NAME.test(p.name)) return "time_off";
  if (!p.is_billable) return "internal";
  if (p.budget_is_monthly) return "retainer";
  if (p.is_fixed_fee) return "fixed_fee";
  return "hourly";
}

/**
 * Harvest keeps only a project's current budget, not its history, so a monthly-budget project
 * becomes one retainer_terms row with today's budget. It starts on the project's start date;
 * a project without one starts on the earlier of its created date and its first entry, so every
 * entry falls under the term.
 */
export function mapProject(p: HarvestProject, firstEntryDate?: string): ProjectRow {
  const type = projectType(p);
  const hoursBudget = HOUR_BUDGETS.includes(p.budget_by) && p.budget !== null ? p.budget : null;
  const moneyBudget = MONEY_BUDGETS.includes(p.budget_by) ? dollarsToCents(p.cost_budget) : null;

  let budgetMinutes: number | null = null;
  let budgetCents: number | null = null;
  let retainer: ProjectRow["retainer"] = null;

  if (type === "retainer") {
    retainer = {
      effective_from:
        p.starts_on ??
        (firstEntryDate && firstEntryDate < dateOf(p.created_at) ? firstEntryDate : dateOf(p.created_at)),
      monthly_minutes: hoursBudget === null ? 0 : Math.round(hoursBudget * 60),
      monthly_fee_cents: moneyBudget,
    };
  } else if (!p.budget_is_monthly) {
    budgetMinutes = hoursBudget === null ? null : Math.round(hoursBudget * 60);
    budgetCents = moneyBudget ?? (type === "fixed_fee" ? dollarsToCents(p.fee) : null);
  }

  return {
    harvest_id: p.id,
    client_harvest_id: p.client.id,
    name: p.name,
    type,
    budget_minutes: budgetMinutes,
    budget_cents: budgetCents,
    starts_on: p.starts_on,
    ends_on: p.ends_on,
    archived_at: archivedAt(p),
    rate_cents: p.bill_by === "Project" ? dollarsToCents(p.hourly_rate) : null,
    retainer,
  };
}

export type ProjectTaskRow = { project_harvest_id: number; task_harvest_id: number; billable: boolean };

export function mapTaskAssignment(a: HarvestTaskAssignment): ProjectTaskRow {
  return { project_harvest_id: a.project.id, task_harvest_id: a.task.id, billable: a.billable };
}

export type ProjectMemberRow = {
  project_harvest_id: number;
  user_harvest_id: number;
  is_manager: boolean;
  /** project_member_rates.rate_cents, set when the project bills by person. */
  rate_cents: number | null;
};

export function mapUserAssignment(a: HarvestUserAssignment, projectBillBy: HarvestBillBy | undefined): ProjectMemberRow {
  return {
    project_harvest_id: a.project.id,
    user_harvest_id: a.user.id,
    is_manager: a.is_project_manager,
    rate_cents: projectBillBy === "People" ? dollarsToCents(a.hourly_rate) : null,
  };
}

export type EntryRow = {
  harvest_id: number;
  user_harvest_id: number;
  project_harvest_id: number;
  task_harvest_id: number;
  entry_date: string;
  /** 0 when Harvest has zero hours; the import skips those. */
  minutes: number;
  note: string;
  billable: boolean;
  billable_rate_cents: number;
  cost_rate_cents: number;
};

export type EntrySkipReason = "running_timer" | "zero_hours" | "over_one_week";

/**
 * Why an entry cannot be imported, judged from the entry alone, or null. Missing references and
 * locked months are judged by the import. A running timer has no final duration, so it is left
 * for the next run. Approved and Harvest-locked entries are imported as they are: Harvest locks
 * entries when their project or task is archived or they are invoiced, which is not a closed
 * month in the tracker.
 */
export function entrySkipReason(e: HarvestTimeEntry): EntrySkipReason | null {
  if (e.is_running) return "running_timer";
  const minutes = hoursToMinutes(e.hours);
  if (minutes === 0) return "zero_hours";
  if (minutes > MAX_IMPORT_MINUTES) return "over_one_week";
  return null;
}

/** Uses Harvest's unrounded hours; rounded_hours only shapes Harvest's own reports. */
export function mapEntry(e: HarvestTimeEntry): EntryRow {
  return {
    harvest_id: e.id,
    user_harvest_id: e.user.id,
    project_harvest_id: e.project.id,
    task_harvest_id: e.task.id,
    entry_date: e.spent_date,
    minutes: hoursToMinutes(e.hours),
    note: e.notes ?? "",
    billable: e.billable,
    billable_rate_cents: dollarsToCents(e.billable_rate) ?? 0,
    cost_rate_cents: dollarsToCents(e.cost_rate) ?? 0,
  };
}
