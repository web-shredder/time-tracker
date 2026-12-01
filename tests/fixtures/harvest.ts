// Invented Harvest v2 records in the JSON shapes the API returns (checked against one page of
// each endpoint on 2026-11-30). Every name, email, id, rate and note here is made up.
import type {
  HarvestClient,
  HarvestProject,
  HarvestTask,
  HarvestTaskAssignment,
  HarvestTimeEntry,
  HarvestUser,
  HarvestUserAssignment,
} from "../../src/server/harvest/map";

const stamp = { created_at: "2025-06-01T15:00:00Z", updated_at: "2025-06-02T15:00:00Z" };

export const clients: HarvestClient[] = [
  { id: 101, name: "Example Client A", is_active: true, address: "", statement_key: "k1", currency: "USD", ...stamp },
  { id: 102, name: "Example Client B", is_active: true, address: "", statement_key: "k2", currency: "USD", ...stamp },
];

export const tasks: HarvestTask[] = [
  { id: 201, name: "Strategy", billable_by_default: true, is_default: true, is_active: true, default_hourly_rate: null, ...stamp },
  { id: 202, name: "Writing", billable_by_default: true, is_default: false, is_active: true, default_hourly_rate: null, ...stamp },
  { id: 203, name: "Admin", billable_by_default: false, is_default: false, is_active: true, default_hourly_rate: null, ...stamp },
];

function user(
  id: number,
  first: string,
  email: string,
  isActive: boolean,
  capacitySeconds: number,
  rate: number,
  cost: number,
): HarvestUser {
  return {
    id,
    first_name: first,
    last_name: "Example",
    employee_id: null,
    email,
    telephone: "",
    timezone: "Central Time (US & Canada)",
    weekly_capacity: capacitySeconds,
    has_access_to_all_future_projects: false,
    is_contractor: false,
    is_active: isActive,
    calendar_integration_enabled: false,
    calendar_integration_source: null,
    can_create_projects: false,
    default_hourly_rate: rate,
    cost_rate: cost,
    roles: [],
    access_roles: ["member"],
    permissions_profile: "Member",
    permissions_claims: [],
    avatar_url: "",
    ...stamp,
  };
}

export const users: HarvestUser[] = [
  // Matches the workspace owner "owner@example.com" by email, ignoring case.
  user(301, "Alex", "OWNER@example.com", true, 144000, 150, 50),
  user(302, "Blair", "blair@example.com", true, 108000, 120, 40),
  user(303, "Casey", "casey@example.com", false, 72000, 100, 30),
];

function project(id: number, clientId: number, name: string, fields: Partial<HarvestProject>): HarvestProject {
  return {
    id,
    name,
    code: null,
    is_active: true,
    is_billable: true,
    is_fixed_fee: false,
    bill_by: "Project",
    budget: null,
    budget_by: "none",
    budget_is_monthly: false,
    notify_when_over_budget: false,
    over_budget_notification_percentage: 80,
    show_budget_to_all: false,
    starts_on: "2026-01-01",
    ends_on: null,
    over_budget_notification_date: null,
    currency: "USD",
    notes: "",
    cost_budget: null,
    cost_budget_include_expenses: false,
    hourly_rate: null,
    fee: null,
    fee_schedule: "",
    milestones: [],
    client: { id: clientId, name: clientId === 101 ? "Example Client A" : "Example Client B", currency: "USD" },
    tags: [],
    ...stamp,
    ...fields,
  };
}

export const projects: HarvestProject[] = [
  project(401, 101, "Monthly Retainer", {
    bill_by: "Project",
    hourly_rate: 150,
    budget_by: "project",
    budget: 20,
    budget_is_monthly: true,
  }),
  project(402, 102, "Internal Operations", { is_billable: false, bill_by: "none" }),
  project(403, 102, "Website Build", {
    is_fixed_fee: true,
    fee: 10000,
    bill_by: "Project",
    hourly_rate: 125,
    budget_by: "project_cost",
    cost_budget: 10000,
  }),
  project(404, 101, "Hourly Support", {
    is_active: false,
    bill_by: "People",
    budget_by: "project",
    budget: 50,
    starts_on: "2026-02-01",
    ends_on: "2026-06-30",
  }),
];

let taId = 600;
function ta(projectId: number, taskId: number, billable: boolean): HarvestTaskAssignment {
  return {
    id: ++taId,
    billable,
    is_active: true,
    hourly_rate: null,
    budget: null,
    project: { id: projectId, name: "", code: null },
    task: { id: taskId, name: "" },
    ...stamp,
  };
}

export const taskAssignments: HarvestTaskAssignment[] = [
  ta(401, 201, true),
  ta(401, 202, true),
  ta(402, 203, false),
  ta(403, 201, true),
  ta(403, 202, true),
  ta(404, 202, true),
  ta(404, 203, false),
];

let uaId = 700;
function ua(projectId: number, userId: number, manager = false, rate: number | null = null): HarvestUserAssignment {
  return {
    id: ++uaId,
    is_project_manager: manager,
    is_active: true,
    use_default_rates: rate === null,
    hourly_rate: rate,
    budget: null,
    project: { id: projectId, name: "", code: null },
    user: { id: userId, name: "" },
    ...stamp,
  };
}

export const userAssignments: HarvestUserAssignment[] = [
  ua(401, 301, true),
  ua(401, 302),
  ua(402, 301),
  ua(402, 302),
  ua(402, 303),
  ua(403, 302, true),
  ua(404, 302, false, 110),
  ua(404, 303, false, 90),
];

function entry(
  id: number,
  userId: number,
  projectId: number,
  taskId: number,
  date: string,
  hours: number,
  billable: boolean,
  billableRate: number | null,
  costRate: number | null,
  notes: string | null,
): HarvestTimeEntry {
  return {
    id,
    spent_date: date,
    hours,
    hours_without_timer: hours,
    rounded_hours: hours,
    notes,
    is_locked: false,
    is_explicitly_locked: false,
    locked_reason: null,
    approval_status: "unsubmitted",
    is_closed: false,
    is_billed: false,
    timer_started_at: null,
    started_time: null,
    ended_time: null,
    is_running: false,
    billable,
    budgeted: true,
    billable_rate: billableRate,
    cost_rate: costRate,
    user: { id: userId, name: "" },
    client: { id: 101, name: "", currency: "USD" },
    project: { id: projectId, name: "", code: null },
    task: { id: taskId, name: "" },
    invoice: null,
    external_reference: null,
    ...stamp,
  };
}

export const timeEntries: HarvestTimeEntry[] = [
  // Rates that differ from the current rates: history keeps what Harvest recorded.
  entry(501, 301, 401, 201, "2026-02-02", 2.5, true, 140, 45, "Planning call"),
  entry(502, 301, 401, 202, "2026-02-03", 1, true, 150, 50, "Draft outline"),
  entry(503, 302, 401, 202, "2026-02-03", 0.1, true, 150, 40, "Quick edit"),
  entry(504, 302, 402, 203, "2026-02-04", 1.5, false, null, 40, "Timesheets"),
  entry(505, 301, 402, 203, "2026-02-05", 0.75, false, null, 50, "Team meeting"),
  entry(506, 302, 403, 201, "2026-02-10", 3, true, 115, 35, "Sitemap"),
  entry(507, 302, 403, 202, "2026-02-11", 4, true, 125, 40, "Page copy"),
  entry(508, 302, 404, 202, "2026-03-03", 2, true, 110, 40, "Help article"),
  entry(509, 302, 404, 203, "2026-04-01", 1, false, null, 40, "Ticket triage"),
  entry(510, 301, 401, 201, "2026-04-02", 0.5, true, 150, 50, null),
  entry(511, 302, 403, 202, "2026-04-03", 2.25, true, 125, 40, "Revisions"),
  entry(512, 301, 402, 203, "2026-04-06", 8, false, null, 50, "Planning day"),
];

export function harvestFixture() {
  return {
    clients: structuredClone(clients),
    tasks: structuredClone(tasks),
    users: structuredClone(users),
    projects: structuredClone(projects),
    taskAssignments: structuredClone(taskAssignments),
    userAssignments: structuredClone(userAssignments),
    timeEntries: structuredClone(timeEntries),
  };
}
