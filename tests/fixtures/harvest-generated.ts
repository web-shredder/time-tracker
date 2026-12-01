// A generated Harvest account in the API v2 shapes, for the fake Harvest API (scripts/fake-harvest.ts)
// and for timing. Deterministic: the same options give the same records. Every name, email,
// rate and note is made up; emails use example.com.
import type {
  HarvestClient,
  HarvestProject,
  HarvestTask,
  HarvestTaskAssignment,
  HarvestTimeEntry,
  HarvestUser,
  HarvestUserAssignment,
} from "../../src/server/harvest/map";

export type GeneratedAccount = {
  company: { name: string };
  clients: HarvestClient[];
  tasks: HarvestTask[];
  users: HarvestUser[];
  projects: HarvestProject[];
  taskAssignments: HarvestTaskAssignment[];
  userAssignments: HarvestUserAssignment[];
  timeEntries: HarvestTimeEntry[];
};

export type GenerateOptions = {
  /** About this many time entries. */
  entries: number;
  seed?: number;
  /** Adds a project whose budget overflows the database column, so the import fails after it starts writing. */
  failing?: boolean;
  companyName?: string;
};

/** A small fast generator (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stamp = (date: string) => ({ created_at: `${date}T15:00:00Z`, updated_at: `${date}T15:00:00Z` });

const TASKS: [string, boolean][] = [
  ["Project Management", true],
  ["Copywriting", true],
  ["SEO", true],
  ["Web Design", true],
  ["Meetings", true],
  ["Reporting", true],
  ["PPC Management", true],
  ["Admin", false],
  ["Business Development", false],
  ["Training", false],
  ["PTO", false],
  ["Holiday", false],
];

const PEOPLE: [string, string, boolean, number, number][] = [
  // first name, last name, active, billable rate, cost rate
  ["Alex", "Example", true, 175, 70],
  ["Blair", "Example", true, 150, 55],
  ["Casey", "Example", true, 140, 50],
  ["Drew", "Example", true, 125, 45],
  ["Emery", "Example", true, 120, 42],
  ["Finley", "Example", false, 110, 40],
];

export function generateAccount(opts: GenerateOptions): GeneratedAccount {
  const rnd = random(opts.seed ?? 7);
  const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];

  const clientCount = Math.max(4, Math.min(40, Math.round(opts.entries / 600)));
  const clients: HarvestClient[] = [];
  for (let i = 0; i < clientCount; i++) {
    clients.push({
      id: 1000 + i,
      name: `Example Client ${i + 1}`,
      is_active: i % 7 !== 6,
      address: "",
      statement_key: `k${i}`,
      currency: "USD",
      ...stamp("2022-01-03"),
    });
  }
  const agency: HarvestClient = { id: 999, name: "Example Agency", is_active: true, address: "", statement_key: "k", currency: "USD", ...stamp("2022-01-03") };
  clients.push(agency);

  const tasks: HarvestTask[] = TASKS.map(([name, billable], i) => ({
    id: 2000 + i,
    name,
    billable_by_default: billable,
    is_default: billable,
    is_active: true,
    default_hourly_rate: null,
    ...stamp("2022-01-03"),
  }));
  const taskId = (name: string) => tasks.find((t) => t.name === name)!.id;

  const users: HarvestUser[] = PEOPLE.map(([first, last, active, rate, cost], i) => ({
    id: 3000 + i,
    first_name: first,
    last_name: last,
    email: `${first.toLowerCase()}@example.com`,
    telephone: "",
    timezone: "Central Time (US & Canada)",
    weekly_capacity: 144000,
    is_contractor: false,
    is_active: active,
    default_hourly_rate: rate,
    cost_rate: cost,
    roles: [],
    access_roles: i === 0 ? ["administrator"] : ["member"],
    ...stamp("2022-01-03"),
  }));

  const base = (id: number, client: HarvestClient, name: string, fields: Partial<HarvestProject>): HarvestProject => ({
    id,
    name,
    code: null,
    is_active: client.is_active,
    is_billable: true,
    is_fixed_fee: false,
    bill_by: "People",
    hourly_rate: null,
    budget: null,
    budget_by: "none",
    budget_is_monthly: false,
    cost_budget: null,
    fee: null,
    starts_on: null,
    ends_on: null,
    client: { id: client.id, name: client.name, currency: "USD" },
    ...stamp("2022-01-03"),
    ...fields,
  });

  const projects: HarvestProject[] = [];
  let pid = 4000;
  clients.forEach((c, i) => {
    if (c.id === agency.id) return;
    if (i % 3 === 0) projects.push(base(pid++, c, "Monthly Retainer", { bill_by: "Project", hourly_rate: 150, budget_by: "project", budget: 20 + (i % 4) * 10, budget_is_monthly: true }));
    if (i % 3 === 1) projects.push(base(pid++, c, "Website Project", { is_fixed_fee: true, fee: 12000, bill_by: "Project", hourly_rate: 140, budget_by: "project_cost", cost_budget: 12000 }));
    projects.push(base(pid++, c, "Hourly Support", { budget_by: "project", budget: 40 }));
    if (i % 5 === 4) projects.push(base(pid++, c, "Old Campaign", { is_active: false, bill_by: "Project", hourly_rate: 120 }));
  });
  projects.push(base(pid++, agency, "Internal Operations", { is_billable: false, bill_by: "none" }));
  projects.push(base(pid++, agency, "Time Off", { is_billable: false, bill_by: "none" }));
  if (opts.failing) {
    projects.push(base(pid++, clients[0], "Overflowing Budget", { budget_by: "project", budget: 99_999_999 }));
  }

  const internalTasks = ["Admin", "Business Development", "Training", "Meetings"].map(taskId);
  const timeOffTasks = ["PTO", "Holiday"].map(taskId);
  const clientTasks = ["Project Management", "Copywriting", "SEO", "Web Design", "Meetings", "Reporting", "PPC Management", "Admin"].map(taskId);
  const tasksOf = (p: HarvestProject) =>
    p.name === "Time Off" ? timeOffTasks : p.name === "Internal Operations" ? internalTasks : clientTasks;

  const taskAssignments: HarvestTaskAssignment[] = [];
  const userAssignments: HarvestUserAssignment[] = [];
  let aid = 6000;
  for (const p of projects) {
    for (const t of tasksOf(p)) {
      const task = tasks.find((x) => x.id === t)!;
      taskAssignments.push({
        id: aid++,
        billable: p.is_billable && task.billable_by_default,
        is_active: true,
        hourly_rate: null,
        budget: null,
        project: { id: p.id, name: p.name, code: null },
        task: { id: t, name: task.name },
        ...stamp("2022-01-03"),
      });
    }
    for (const u of users) {
      userAssignments.push({
        id: aid++,
        is_project_manager: u.id === users[0].id,
        is_active: true,
        use_default_rates: true,
        hourly_rate: p.bill_by === "People" ? (u.default_hourly_rate ?? 100) : null,
        budget: null,
        project: { id: p.id, name: p.name, code: null },
        user: { id: u.id, name: `${u.first_name} ${u.last_name}` },
        ...stamp("2022-01-03"),
      });
    }
  }

  // Weekdays from 2022-01-03 to 2026-11-27, spread over the people.
  const days: string[] = [];
  for (let d = new Date("2022-01-03T00:00:00Z"); d <= new Date("2026-11-27T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) days.push(d.toISOString().slice(0, 10));
  }
  const live = projects.filter((p) => p.name !== "Overflowing Budget");
  const clientProjects = live.filter((p) => p.is_billable);
  const timeEntries: HarvestTimeEntry[] = [];
  for (let i = 0; i < opts.entries; i++) {
    const day = days[Math.floor((i / opts.entries) * days.length)];
    const user = users[i % users.length];
    const r = rnd();
    const project = r < 0.06 ? live.find((p) => p.name === "Time Off")! : r < 0.2 ? live.find((p) => p.name === "Internal Operations")! : pick(clientProjects);
    const chosen = pick(tasksOf(project));
    const task = tasks.find((t) => t.id === chosen)!;
    const billable = project.is_billable && task.billable_by_default;
    let hours = Math.round((0.25 + rnd() * 5) * 100) / 100;
    if (i % 997 === 13) hours = 0;
    if (i === 41) hours = 26.5;
    const rate = billable ? (i % 1501 === 7 ? null : (user.default_hourly_rate ?? 100)) : null;
    timeEntries.push({
      id: 100000 + i,
      spent_date: day,
      hours,
      rounded_hours: Math.ceil(hours * 4) / 4,
      notes: pick(["Planning", "Draft", "Review", "Follow-up", "Call notes", "Updates", ""]),
      billable,
      billable_rate: rate,
      cost_rate: user.cost_rate,
      is_running: i === opts.entries - 1,
      is_locked: false,
      approval_status: "unsubmitted",
      external_reference: null,
      client: { id: project.client.id, name: project.client.name, currency: "USD" },
      user: { id: user.id, name: `${user.first_name} ${user.last_name}` },
      project: { id: project.id, name: project.name, code: null },
      task: { id: task.id, name: task.name },
      ...stamp(day),
    });
  }

  return {
    company: { name: opts.companyName ?? "Example Agency" },
    clients,
    tasks,
    users,
    projects,
    taskAssignments,
    userAssignments,
    timeEntries,
  };
}
