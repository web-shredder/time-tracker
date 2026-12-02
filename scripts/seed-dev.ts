/**
 * Seeds the e2e workspace with invented data for the Time screen and the reports:
 *
 * - one week of entries for the E2E user (E2E_EMAIL in .env.local) on the calendar;
 * - two more invented people, so three people have different weekly capacities, billable rates
 *   and cost rates;
 * - five retainers with terms (one with a terms change, one with rollover, one without a fee),
 *   an hourly and a fixed-fee project with budgets and dates, internal projects and time off;
 * - entries from the first day of the month thirteen months back up to the day before this week,
 *   shaped so the current month has one retainer over its hours, one projected over (only
 *   possible while working days are left in the month; on the last working day the projection
 *   equals the hours used), one under, and the rest on track;
 * - patterns for the Trends screens: Social retainer drifts over its hours in the last six
 *   months; Example Client E's Brand refresh stops about four months back and goes quiet; Jordan
 *   Example logs more than 110% of capacity for five weeks in a row (weeks 8 to 4 before this
 *   one); Riley Example creates entries 4 to 9 days after their date in the last six months;
 *   Business development grows in the last three months; entries older than six months are
 *   marked as imported, as the Harvest history is in the real workspace; Platform build (hourly)
 *   fills each person's complete weeks to 75% to 95% of capacity, so utilization looks like an
 *   agency's.
 *
 *   pnpm seed-dev
 *
 * With --demo it instead creates or refreshes the public demo workspace (slug "demo") with its own
 * invented agency, people and a year of work ending today (src/server/demo/seed.ts). It does not
 * turn the public demo on; an installation administrator does that (docs/setup/DEMO.md).
 *
 *   pnpm seed-dev --demo
 *
 * - a contract on each of the five retainers, shaped from today: Search retainer is past its
 *   notice deadline (with an earlier contract in its history), Paid search has its notice
 *   deadline within 30 days, Social retainer renews automatically next month, Analytics
 *   retainer ends in about 80 days, and Monthly reporting has no end date. Run
 *   scripts/run-notices.ts --workspace e2e afterwards to create the notices.
 *
 * - invented billed amounts on four projects (project_billings): a fixed-fee project billed monthly,
 *   one hourly month and two retainer months that differ from the standing fee;
 *
 * - six fixed-fee and hourly projects shaped for the Projects report from the hours actually
 *   seeded, whatever today is: Content program over budget, Website redesign projected over
 *   (with its budget raised once, so it has a budget history), Brand refresh past its end date,
 *   Platform build and Site migration with no hours budget (Site migration has a total fee and a
 *   project rate, so the report offers an estimate), and Technical audit on track;
 *
 * - the standard task list and groups (the six task names earlier seeds made are archived), three
 *   teams with people and projects, three project groups, and Example Agency Partner as the parent
 *   client of Example Client D and Example Client E.
 *
 * Uses the service client. Refuses any workspace except the one with slug "e2e". Safe to run
 * again: records are matched by name or email, and the seeded people's entries on the seeded
 * projects from the first history month to the end of this week are replaced.
 */
import { join } from "node:path";
import { addMonths, isWeekday, monthEndOf, monthOf, weekdaysBetween } from "../src/domain/reports/dates";
import { projectAtEnd, projectStatus, scheduleShare } from "../src/domain/reports/projects";
import { todayIn, weekOf } from "../src/domain/week";
import { addDays, zonedToUtc } from "../src/domain/zoned";
import { kindOfProjectType, STANDARD_TASKS, standardSortOrder, standardTasksOf } from "../src/domain/tasks/standard";

const SLUG = process.env.SEED_SLUG ?? "e2e";

const CLIENTS = ["Example Client A", "Example Client B", "Example Client C", "Example Client D", "Example Client E"];

type ProjectSeed = {
  key: string;
  client: number;
  name: string;
  type: string;
  open: boolean;
  /** Assigned to the E2E user. */
  assigned: boolean;
  /** Assigned to the invented people, by key. */
  people?: string[];
};

const PROJECTS: ProjectSeed[] = [
  { key: "web", client: 0, name: "Website redesign", type: "hourly", open: false, assigned: true, people: ["jordan"] },
  { key: "seo", client: 0, name: "Search retainer", type: "retainer", open: false, assigned: true, people: ["jordan"] },
  { key: "paid", client: 1, name: "Paid search", type: "retainer", open: false, assigned: true },
  { key: "report", client: 1, name: "Monthly reporting", type: "retainer", open: true, assigned: false, people: ["riley"] },
  { key: "content", client: 2, name: "Content program", type: "fixed_fee", open: false, assigned: false, people: ["jordan", "riley"] },
  { key: "ops", client: 2, name: "Internal operations", type: "internal", open: true, assigned: false },
  { key: "social", client: 2, name: "Social retainer", type: "retainer", open: false, assigned: false, people: ["jordan", "riley"] },
  { key: "analytics", client: 3, name: "Analytics retainer", type: "retainer", open: false, assigned: true, people: ["jordan"] },
  { key: "bizdev", client: 2, name: "Business development", type: "internal", open: true, assigned: false },
  { key: "off", client: 2, name: "Time off", type: "time_off", open: true, assigned: false },
  { key: "brand", client: 4, name: "Brand refresh", type: "hourly", open: false, assigned: true, people: ["riley"] },
  { key: "platform", client: 3, name: "Platform build", type: "hourly", open: false, assigned: true, people: ["jordan", "riley"] },
  { key: "migration", client: 4, name: "Site migration", type: "fixed_fee", open: false, assigned: true, people: ["riley"] },
  { key: "audit", client: 1, name: "Technical audit", type: "fixed_fee", open: false, assigned: false, people: ["jordan"] },
];

/** The invented people. The E2E user is "e2e" and keeps its own name and role. */
const PEOPLE: { key: string; email: string; name: string; weeklyHours: number }[] = [
  { key: "jordan", email: "jordan.example@example.com", name: "Jordan Example", weeklyHours: 32 },
  { key: "riley", email: "riley.example@example.com", name: "Riley Example", weeklyHours: 24 },
];

/** Default billable and cost rates per hour, in dollars, from the first history month. */
const RATES: Record<string, { billable: number; cost: number; weeklyHours: number }> = {
  e2e: { billable: 150, cost: 70, weeklyHours: 40 },
  jordan: { billable: 125, cost: 55, weeklyHours: 32 },
  riley: { billable: 110, cost: 45, weeklyHours: 24 },
};

/** The first history month, as an offset from the current month. */
const FIRST = -13;

/**
 * Retainer terms by month offset from the current month (-13 is thirteen months back). Search
 * retainer changes its terms one month back; Paid search rolls unused hours into the next
 * month; Monthly reporting has no fee.
 */
const TERMS: Record<string, { from: number; hours: number; fee: number | null; rollover: number }[]> = {
  seo: [
    { from: FIRST, hours: 50, fee: 7500, rollover: 0 },
    { from: -1, hours: 60, fee: 9000, rollover: 0 },
  ],
  paid: [{ from: FIRST, hours: 30, fee: 4500, rollover: 1 }],
  report: [{ from: FIRST, hours: 12, fee: null, rollover: 0 }],
  social: [{ from: FIRST, hours: 40, fee: 5200, rollover: 0 }],
  analytics: [{ from: FIRST, hours: 24, fee: 3000, rollover: 0 }],
};

/** Budgets: hours, dollars (fixed fee), and the start and end month offsets. */
const BUDGETS: Record<string, { hours: number; dollars: number | null; startMonth: number; endMonth: number }> = {
  web: { hours: 200, dollars: null, startMonth: -2, endMonth: 2 },
  content: { hours: 100, dollars: 15000, startMonth: -1, endMonth: 3 },
};

/**
 * Hours logged per project in each history month, as a share of the month's allotment for
 * retainers and as hours for the others. Index 0 is thirteen months back and index 12 one
 * month back; in the current month "shape" decides the share instead. People log in the given
 * proportions.
 */
const HISTORY: Record<string, { months: number[]; shape?: "over" | "projected_over" | "under" | "on_track"; people: Record<string, number>; tasks: string[] }> = {
  seo: {
    months: [1.0, 0.95, 1.02, 0.98, 1.05, 0.9, 0.97, 1.0, 0.96, 1.04, 1.12, 0.94, 1.08],
    shape: "on_track",
    people: { e2e: 3, jordan: 2 },
    tasks: ["Strategy", "Writing", "Development", "Reporting"],
  },
  paid: { months: [0.9, 0.95, 1.0, 0.92, 0.88, 0.97, 1.02, 0.9, 0.95, 0.93, 1.2, 0.97, 0.87], shape: "over", people: { e2e: 1 }, tasks: ["Strategy", "Reporting", "Writing"] },
  report: { months: [0.85, 0.9, 0.88, 0.95, 0.9, 0.82, 0.9, 0.93, 0.88, 0.9, 0.9, 1.05, 0.83], shape: "under", people: { riley: 1 }, tasks: ["Reporting"] },
  // Drifts over its allotment in each of the last six months.
  social: {
    months: [0.78, 0.8, 0.84, 0.82, 0.85, 0.88, 0.9, 1.06, 1.1, 1.12, 1.08, 1.1, 1.18],
    shape: "projected_over",
    people: { jordan: 1, riley: 2 },
    tasks: ["Writing", "Design", "Strategy"],
  },
  analytics: { months: [0.8, 0.85, 0.9, 0.82, 0.88, 0.9, 0.86, 0.84, 0.9, 0.92, 0.75, 0.88, 0.95], shape: "on_track", people: { jordan: 2, e2e: 1 }, tasks: ["Reporting", "Development"] },
  web: { months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 46, 52], people: { e2e: 2, jordan: 1 }, tasks: ["Design", "Development", "Meetings"] },
  content: { months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 28], people: { jordan: 1, riley: 1 }, tasks: ["Writing", "Strategy"] },
  migration: { months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 18], people: { riley: 1, e2e: 1 }, tasks: ["Development", "Meetings"] },
  audit: { months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 14], people: { jordan: 1 }, tasks: ["Development", "Reporting"] },
  ops: { months: [15, 14, 16, 13, 15, 17, 14, 15, 16, 14, 14, 16, 15], people: { e2e: 1, jordan: 1, riley: 1 }, tasks: ["Meetings", "Strategy"] },
  // Grows in the last three months.
  bizdev: { months: [6, 5, 7, 6, 5, 6, 7, 6, 5, 6, 9, 14, 18], people: { e2e: 2, jordan: 1 }, tasks: ["Meetings", "Writing"] },
  // Stops four months back: the client goes quiet.
  brand: { months: [30, 32, 28, 35, 30, 26, 31, 29, 18, 0, 0, 0, 0], people: { e2e: 1, riley: 1 }, tasks: ["Design", "Strategy", "Writing"] },
};

/** Current-month hours for the non-retainer projects. */
const CURRENT_HOURS: Record<string, number> = { web: 40, content: 22, ops: 13, bizdev: 12, migration: 4, audit: 3 };

/** Days off: person, month offset and the working-day numbers in that month (1 = first weekday). */
const TIME_OFF: { person: string; month: number; days: number[] }[] = [
  { person: "e2e", month: -12, days: [3, 4, 5, 6, 7] },
  { person: "jordan", month: -10, days: [10, 11] },
  { person: "riley", month: -7, days: [1, 2, 3] },
  { person: "jordan", month: -5, days: [12] },
  { person: "riley", month: -1, days: [8, 9] },
  { person: "jordan", month: 0, days: [5] },
  { person: "e2e", month: -2, days: [14, 15, 16] },
];

const NOTES: Record<string, string[]> = {
  Strategy: ["Plan review", "Quarterly priorities", "Competitor notes", "Roadmap update"],
  Writing: ["Draft edits", "Copy review", "Brief outline", "Article draft"],
  Development: ["Template fixes", "Tracking setup", "Page build", "Form changes"],
  Reporting: ["Monthly report", "Dashboard checks", "Results summary", "Data review"],
  Design: ["Layout options", "Graphics", "Design review", "Asset updates"],
  Meetings: ["Client call", "Team meeting", "Planning session", "Weekly check-in"],
};

/**
 * The seed's short work labels and the standard task each one is logged as, by project kind. The
 * workspace uses the standard task list (src/domain/tasks/standard.ts) and its groups; the six
 * task names earlier seeds created are archived.
 */
const TASK_FOR: Record<string, Record<"client" | "internal" | "time_off", string>> = {
  Strategy: { client: "Account strategy", internal: "Admin and operations", time_off: "Vacation" },
  Reporting: { client: "Reporting and analysis", internal: "Admin and operations", time_off: "Vacation" },
  Design: { client: "Website build", internal: "Marketing", time_off: "Vacation" },
  Development: { client: "Website build", internal: "Product and tools", time_off: "Vacation" },
  Meetings: { client: "Client meetings", internal: "Internal meetings", time_off: "Vacation" },
  Writing: { client: "Content writing", internal: "Sales and proposals", time_off: "Vacation" },
};
const OLD_TASKS = Object.keys(TASK_FOR);

/** Three teams, three project groups and a parent client with two children, all invented. */
const TEAMS: { name: string; color: number; people: string[]; projects: string[] }[] = [
  { name: "Search", color: 1, people: ["e2e", "jordan"], projects: ["seo", "analytics"] },
  { name: "Content", color: 4, people: ["riley"], projects: ["content"] },
  { name: "Web", color: 7, people: ["e2e", "riley"], projects: ["web", "platform"] },
];
const PROJECT_GROUPS: { name: string; color: number; projects: string[] }[] = [
  { name: "Websites", color: 3, projects: ["web", "platform", "brand"] },
  { name: "Search", color: 1, projects: ["seo", "paid", "analytics"] },
  { name: "Content and social", color: 5, projects: ["content", "social", "report"] },
];
const PARENT_CLIENT = "Example Agency Partner";
/** Clients (by index in CLIENTS) served through the parent client. */
const CHILD_CLIENTS = [3, 4];

type Seed = { day: number; project: string; task: string; minutes: number; start?: string; note: string };

// day: 0 = first day of the week. start: "HH:MM" in the workspace zone, or none for untimed.
const ENTRIES: Seed[] = [
  { day: 0, project: "ops", task: "Meetings", minutes: 30, note: "Weekly team meeting" },
  { day: 0, project: "web", task: "Design", minutes: 90, start: "09:00", note: "Homepage layout options" },
  { day: 0, project: "seo", task: "Strategy", minutes: 75, start: "10:45", note: "Quarterly keyword plan" },
  { day: 0, project: "paid", task: "Reporting", minutes: 5, start: "12:50", note: "Budget alert check" },
  { day: 0, project: "paid", task: "Reporting", minutes: 60, start: "13:00", note: "Campaign results summary" },
  { day: 0, project: "report", task: "Reporting", minutes: 45, start: "14:30", note: "November report draft" },
  { day: 0, project: "web", task: "Development", minutes: 120, start: "15:30", note: "Navigation build" },
  { day: 1, project: "ops", task: "Meetings", minutes: 30, note: "Planning session" },
  { day: 1, project: "seo", task: "Writing", minutes: 45, note: "Title tag edits" },
  { day: 1, project: "web", task: "Development", minutes: 180, start: "08:30", note: "Template build" },
  { day: 1, project: "paid", task: "Strategy", minutes: 60, start: "10:00", note: "Budget review call" },
  { day: 1, project: "seo", task: "Strategy", minutes: 120, start: "13:30", note: "Competitor review" },
  { day: 1, project: "report", task: "Reporting", minutes: 45, start: "15:45", note: "Dashboard checks" },
  { day: 2, project: "seo", task: "Development", minutes: 60, start: "09:00", note: "Technical audit fixes" },
  { day: 2, project: "report", task: "Reporting", minutes: 10, start: "10:05", note: "Send report link" },
  { day: 2, project: "paid", task: "Strategy", minutes: 105, start: "10:15", note: "Campaign setup" },
  { day: 2, project: "web", task: "Design", minutes: 150, start: "14:00", note: "Service page designs" },
  { day: 2, project: "web", task: "Meetings", minutes: 30, start: "14:30", note: "Design review with client" },
  { day: 2, project: "ops", task: "Writing", minutes: 30, note: "Process notes" },
  { day: 3, project: "ops", task: "Meetings", minutes: 30, start: "09:30", note: "Stand-up" },
  { day: 3, project: "seo", task: "Strategy", minutes: 240, start: "10:00", note: "Content gap analysis" },
  { day: 3, project: "paid", task: "Reporting", minutes: 60, start: "11:00", note: "Bid changes review" },
  { day: 3, project: "report", task: "Reporting", minutes: 60, start: "11:30", note: "Data checks" },
  { day: 3, project: "web", task: "Development", minutes: 60, start: "15:00", note: "Form fixes" },
  { day: 3, project: "seo", task: "Writing", minutes: 30, note: "Meta descriptions" },
  { day: 4, project: "web", task: "Development", minutes: 120, start: "09:00", note: "Launch checklist" },
  { day: 4, project: "paid", task: "Writing", minutes: 45, start: "11:30", note: "Ad copy variations" },
  { day: 4, project: "ops", task: "Strategy", minutes: 60, start: "13:00", note: "Hiring plan" },
  { day: 4, project: "report", task: "Reporting", minutes: 15, note: "Send report" },
  { day: 4, project: "seo", task: "Reporting", minutes: 90, start: "14:00", note: "Ranking review" },
  { day: 5, project: "ops", task: "Writing", minutes: 45, note: "Weekly summary" },
  { day: 6, project: "web", task: "Development", minutes: 30, start: "10:00", note: "Hotfix" },
];

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

type Db = ReturnType<typeof import("../src/lib/supabase/service").createServiceSupabase>;

function check<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Could not ${what}: ${res.error.message}`);
  return res.data;
}

/** The weekdays of the month that starts on month, up to and including last. */
function workdays(month: string, last: string): string[] {
  const out: string[] = [];
  for (let d = month; d <= monthEndOf(month) && d <= last; d = addDays(d, 1)) if (isWeekday(d)) out.push(d);
  return out;
}

/** A deterministic sequence, so a second run writes the same entries. */
function sequence(seed: number) {
  let x = seed % 2147483647 || 1;
  return () => {
    x = (x * 48271) % 2147483647;
    return x / 2147483647;
  };
}

/** total minutes split into chunks of 30 to 150 minutes in steps of 15. */
function chunks(total: number, rand: () => number): number[] {
  const out: number[] = [];
  let left = Math.round(total / 15) * 15;
  while (left > 0) {
    const size = Math.min(left, 30 + Math.floor(rand() * 9) * 15);
    out.push(size);
    left -= size;
  }
  return out;
}

/** pnpm seed-dev --demo: the public demo workspace, never e2e or any other. */
async function seedDemoWorkspace() {
  process.loadEnvFile(join(import.meta.dirname, "..", ".env.local"));
  const { createServiceSupabase } = await import("../src/lib/supabase/service");
  const { seedDemo } = await import("../src/server/demo/seed");
  const r = await seedDemo(createServiceSupabase(), { log: (line) => console.log(line) });
  console.log(
    `Seeded demo through ${r.today}: ${r.people} people, ${r.clients} clients, ${r.projects} projects, ` +
      `${r.entries} entries (${r.hours} hours), ${r.usage} AI usage entries, ${r.notices} notices.`,
  );
}

async function main() {
  if (process.argv.includes("--demo")) return seedDemoWorkspace();
  if (SLUG !== "e2e") throw new Error(`Refusing to seed workspace "${SLUG}". Only the e2e workspace may be seeded.`);
  process.loadEnvFile(join(import.meta.dirname, "..", ".env.local"));
  const email = process.env.E2E_EMAIL;
  if (!email) throw new Error("E2E_EMAIL is missing from .env.local. Run pnpm dev-user first.");

  // Imported after the env file is loaded. Run with --conditions=react-server so the
  // server-only guard resolves to its empty build.
  const { createServiceSupabase } = await import("../src/lib/supabase/service");
  const db: Db = createServiceSupabase();

  const { data: ws, error: wsError } = await db
    .from("workspaces")
    .select("id, slug, timezone, week_starts_on")
    .eq("slug", SLUG)
    .single();
  if (wsError || !ws) throw new Error(`No workspace with slug ${SLUG}.`);
  if (ws.slug !== "e2e") throw new Error("Refusing to seed a workspace other than e2e.");

  const { data: member, error: memberError } = await db
    .from("members")
    .select("id")
    .eq("workspace_id", ws.id)
    .ilike("email", email)
    .single();
  if (memberError || !member) throw new Error(`${email} is not a member of ${SLUG}.`);

  const today = todayIn(ws.timezone);
  const current = monthOf(today);
  const firstMonth = addMonths(current, FIRST);
  const days = weekOf(today, ws.week_starts_on === 0 ? 0 : 1);

  // People: the E2E user plus the invented people, with capacities.
  const people = new Map<string, string>([["e2e", member.id as string]]);
  check(
    await db.from("members").update({ weekly_capacity_minutes: RATES.e2e.weeklyHours * 60 }).eq("id", member.id),
    "set the E2E user's capacity",
  );
  for (const p of PEOPLE) {
    const found = check(
      await db.from("members").select("id").eq("workspace_id", ws.id).ilike("email", p.email).maybeSingle(),
      `read ${p.name}`,
    );
    if (found) {
      check(
        await db
          .from("members")
          .update({ name: p.name, weekly_capacity_minutes: p.weeklyHours * 60, archived_at: null })
          .eq("id", found.id),
        `update ${p.name}`,
      );
      people.set(p.key, found.id as string);
    } else {
      const row = check(
        await db
          .from("members")
          .insert({ workspace_id: ws.id, email: p.email, name: p.name, role: "member", weekly_capacity_minutes: p.weeklyHours * 60 })
          .select("id")
          .single(),
        `add ${p.name}`,
      );
      people.set(p.key, row!.id as string);
    }
  }

  // Rates from the first history month.
  for (const [key, r] of Object.entries(RATES)) {
    const memberId = people.get(key)!;
    for (const kind of ["billable", "cost"] as const) {
      check(
        await db.from("member_rates").upsert(
          { workspace_id: ws.id, member_id: memberId, kind, cents: r[kind] * 100, effective_from: firstMonth },
          { onConflict: "member_id,kind,effective_from" },
        ),
        `set the ${kind} rate`,
      );
    }
  }

  // Clients
  const clientIds: string[] = [];
  for (const name of CLIENTS) {
    const { data: found } = await db.from("clients").select("id").eq("workspace_id", ws.id).eq("name", name).maybeSingle();
    if (found) {
      clientIds.push(found.id);
      continue;
    }
    const { data, error } = await db.from("clients").insert({ workspace_id: ws.id, name }).select("id").single();
    if (error) throw new Error(`Could not add client ${name}: ${error.message}`);
    clientIds.push(data.id);
  }

  // The standard task groups and tasks. Every workspace has the standard groups (migration
  // 0029); the standard tasks are added by name when missing, and the old six seed tasks are
  // archived, so the picker shows the standard list.
  const groupRows = check(await db.from("task_groups").select("id, name").eq("workspace_id", ws.id), "read the task groups");
  const groupId = new Map((groupRows ?? []).map((g) => [g.name as string, g.id as string]));
  const existingTasks = check(await db.from("tasks").select("id, name").eq("workspace_id", ws.id), "read the tasks") ?? [];
  const taskByName = new Map<string, string>();
  for (const t of STANDARD_TASKS) {
    const found = existingTasks.find((x) => x.name === t.name);
    const fields = {
      description: t.description,
      group_id: groupId.get(t.group),
      sort_order: standardSortOrder(t),
      billable_default: t.billable,
      is_standard: true,
      add_to_new_projects: false,
      archived_at: null,
    };
    if (found) {
      check(await db.from("tasks").update(fields).eq("id", found.id), `update the task ${t.name}`);
      taskByName.set(t.name, found.id as string);
    } else {
      const row = check(await db.from("tasks").insert({ workspace_id: ws.id, name: t.name, ...fields }).select("id").single(), `add the task ${t.name}`);
      taskByName.set(t.name, row!.id as string);
    }
  }
  check(
    await db.from("tasks").update({ archived_at: new Date().toISOString(), is_standard: false, add_to_new_projects: false }).eq("workspace_id", ws.id).in("name", OLD_TASKS),
    "archive the old seed tasks",
  );
  const kindOfKey = (key: string) => kindOfProjectType(PROJECTS.find((p) => p.key === key)?.type);
  /** The standard task a seed label is logged as on a project. */
  const taskFor = (label: string, projectKey: string) => taskByName.get(TASK_FOR[label][kindOfKey(projectKey)])!;

  // Projects, their tasks, assignments, budgets and terms
  const projectIds = new Map<string, string>();
  for (const p of PROJECTS) {
    const clientId = clientIds[p.client];
    const budget = BUDGETS[p.key];
    const fields = {
      open_to_all: p.open,
      archived_at: null,
      budget_minutes: budget ? budget.hours * 60 : null,
      budget_cents: budget?.dollars ? budget.dollars * 100 : null,
      starts_on: budget ? addMonths(current, budget.startMonth) : null,
      ends_on: budget ? monthEndOf(addMonths(current, budget.endMonth)) : null,
    };
    const { data: found } = await db
      .from("projects")
      .select("id")
      .eq("workspace_id", ws.id)
      .eq("client_id", clientId)
      .eq("name", p.name)
      .maybeSingle();
    let id = found?.id as string | undefined;
    if (id) {
      check(await db.from("projects").update(fields).eq("id", id), `update ${p.name}`);
    } else {
      const data = check(
        await db
          .from("projects")
          .insert({ workspace_id: ws.id, client_id: clientId, name: p.name, type: p.type, ...fields })
          .select("id")
          .single(),
        `add ${p.name}`,
      );
      id = data!.id as string;
    }
    projectIds.set(p.key, id);

    // The project's tasks: the standard list for its kind.
    const kind = kindOfProjectType(p.type);
    const wanted = standardTasksOf(kind).map((t) => taskByName.get(t.name)!);
    check(await db.from("project_tasks").delete().eq("project_id", id).not("task_id", "in", `(${wanted.join(",")})`), `clear the tasks of ${p.name}`);
    const { error: ptError } = await db.from("project_tasks").upsert(
      standardTasksOf(kind).map((t) => ({ project_id: id, task_id: taskByName.get(t.name)!, workspace_id: ws.id, billable: kind === "client" ? t.billable : false })),
      { onConflict: "project_id,task_id", ignoreDuplicates: true },
    );
    if (ptError) throw new Error(`Could not add tasks to ${p.name}: ${ptError.message}`);

    if (p.assigned) {
      const { error } = await db
        .from("project_members")
        .upsert({ project_id: id, member_id: member.id, workspace_id: ws.id }, { onConflict: "project_id,member_id", ignoreDuplicates: true });
      if (error) throw new Error(`Could not assign ${p.name}: ${error.message}`);
    } else {
      const { error } = await db.from("project_members").delete().eq("project_id", id).eq("member_id", member.id);
      if (error) throw new Error(`Could not unassign ${p.name}: ${error.message}`);
    }
    for (const key of p.people ?? []) {
      check(
        await db
          .from("project_members")
          .upsert({ project_id: id, member_id: people.get(key)!, workspace_id: ws.id }, { onConflict: "project_id,member_id", ignoreDuplicates: true }),
        `assign ${key} to ${p.name}`,
      );
    }

    const terms = TERMS[p.key];
    if (terms) {
      check(await db.from("retainer_terms").delete().eq("project_id", id), `clear the terms of ${p.name}`);
      check(
        await db.from("retainer_terms").insert(
          terms.map((t) => ({
            workspace_id: ws.id,
            project_id: id,
            effective_from: addMonths(current, t.from),
            monthly_minutes: t.hours * 60,
            monthly_fee_cents: t.fee === null ? null : t.fee * 100,
            rollover_months: t.rollover,
          })),
        ),
        `add the terms of ${p.name}`,
      );
    }
  }

  // Closed months in e2e (from a check that closed one) are lifted while the entries are replaced
  // and closed again at the end of the run.
  const closedMonths = check(await db.from("month_locks").select("month, locked_by").eq("workspace_id", ws.id), "read closed months") ?? [];
  if (closedMonths.length) check(await db.from("month_locks").delete().eq("workspace_id", ws.id), "lift closed months");

  // Clear the seeded people's entries on the seeded projects, from the first history month to the end of this week.
  check(
    await db
      .from("time_entries")
      .delete()
      .eq("workspace_id", ws.id)
      .in("member_id", [...people.values()])
      .in("project_id", [...projectIds.values()])
      .gte("entry_date", firstMonth)
      .lte("entry_date", days[6]),
    "clear the seeded entries",
  );

  // This week's entries for the E2E user, drawn on the calendar.
  const weekRows = ENTRIES.map((e) => {
    const date = days[e.day];
    const start = e.start ? minutesOf(e.start) : null;
    return {
      workspace_id: ws.id,
      member_id: member.id,
      project_id: projectIds.get(e.project)!,
      task_id: taskFor(e.task, e.project),
      entry_date: date,
      minutes: e.minutes,
      note: e.note,
      starts_at: start !== null ? zonedToUtc(date, start, ws.timezone) : null,
      ends_at: start !== null ? zonedToUtc(date, start + e.minutes, ws.timezone) : null,
      source: "manual",
    };
  });

  // Minutes the week's entries already put in each project and month.
  const weekMinutes = new Map<string, number>();
  for (const r of weekRows) {
    const key = `${r.project_id}|${monthOf(r.entry_date)}`;
    weekMinutes.set(key, (weekMinutes.get(key) ?? 0) + r.minutes);
  }

  // History, up to the day before this week.
  const historyEnd = addDays(days[0], -1);
  const offDays = new Map<string, Set<string>>();
  for (const t of TIME_OFF) {
    const list = workdays(addMonths(current, t.month), historyEnd);
    for (const n of t.days) {
      const d = list[n - 1];
      if (!d) continue;
      const set = offDays.get(t.person) ?? new Set();
      set.add(d);
      offDays.set(t.person, set);
    }
  }

  type Row = (typeof weekRows)[number];
  const history: Row[] = [];
  const rand = sequence(20261130);
  const elapsed = weekdaysBetween(current, today);
  const total = weekdaysBetween(current, monthEndOf(current));
  const share = elapsed / total;
  const shapeNotes: string[] = [];

  for (const [key, plan] of Object.entries(HISTORY)) {
    const projectId = projectIds.get(key)!;
    const terms = TERMS[key];
    for (let offset = FIRST; offset <= 0; offset++) {
      const month = addMonths(current, offset);
      let minutes: number;
      if (terms) {
        const t = [...terms].filter((x) => x.from <= offset).at(-1)!;
        let factor = offset < 0 ? plan.months[offset - FIRST] : 1;
        if (offset === 0) {
          // The current month: hours used so far, as a share of the base allotment.
          if (plan.shape === "over") factor = 1.3;
          else if (plan.shape === "under") factor = 0.33;
          else if (plan.shape === "projected_over") {
            if (share < 0.8) factor = share * 1.25;
            else {
              factor = 0.97;
              shapeNotes.push("No retainer can be projected over on the month's last working days; Social retainer is on track.");
            }
          } else factor = Math.min(0.9, share * 0.95 + 0.05);
        }
        minutes = Math.round(t.hours * 60 * factor);
      } else {
        minutes = Math.round((offset === 0 ? (CURRENT_HOURS[key] ?? 0) : plan.months[offset - FIRST]) * 60);
      }
      minutes -= weekMinutes.get(`${projectId}|${month}`) ?? 0;
      if (minutes <= 0) continue;

      const weights = Object.entries(plan.people);
      const weightSum = weights.reduce((s, [, w]) => s + w, 0);
      for (const [personKey, weight] of weights) {
        const memberId = people.get(personKey)!;
        const off = offDays.get(personKey) ?? new Set<string>();
        const dates = workdays(month, historyEnd).filter((d) => !off.has(d) && d >= firstMonth);
        if (dates.length === 0) continue;
        const parts = chunks((minutes * weight) / weightSum, rand);
        parts.forEach((m, i) => {
          const date = dates[Math.floor((i * dates.length) / parts.length + rand() * 0.9) % dates.length];
          const task = plan.tasks[Math.floor(rand() * plan.tasks.length)];
          const notes = NOTES[task];
          history.push({
            workspace_id: ws.id,
            member_id: memberId,
            project_id: projectId,
            task_id: taskFor(task, key),
            entry_date: date,
            minutes: m,
            note: notes[Math.floor(rand() * notes.length)],
            starts_at: null,
            ends_at: null,
            source: "manual",
          });
        });
      }
    }
  }

  // Platform build fills each person's complete weeks to between 75% and 95% of their hours
  // after time off, on weekdays, at most 4 hours a day.
  const offProject = projectIds.get("off")!;
  for (const [personKey, memberId] of people) {
    const weekly = RATES[personKey].weeklyHours * 60;
    for (let start = weekOf(firstMonth, ws.week_starts_on === 0 ? 0 : 1)[0]; addDays(start, 6) < days[0]; start = addDays(start, 7)) {
      const end = addDays(start, 6);
      const mine = history.filter((r) => r.member_id === memberId && r.entry_date >= start && r.entry_date <= end);
      const off = (offDays.get(personKey) ?? new Set()).size
        ? [...(offDays.get(personKey) ?? [])].filter((d) => d >= start && d <= end).length * (weekly / 5)
        : 0;
      const logged = mine.filter((r) => r.project_id !== offProject).reduce((sum, r) => sum + r.minutes, 0);
      let extra = Math.round(((weekly - off) * (0.75 + rand() * 0.2) - logged) / 15) * 15;
      const free = [0, 1, 2, 3, 4].map((d) => addDays(start, d)).filter((d) => d >= firstMonth && !(offDays.get(personKey)?.has(d) ?? false));
      for (const d of free) {
        if (extra <= 0) break;
        const m = Math.min(extra, 240);
        const task = ["Development", "Design", "Strategy"][Math.floor(rand() * 3)];
        history.push({
          workspace_id: ws.id,
          member_id: memberId,
          project_id: projectIds.get("platform")!,
          task_id: taskFor(task, "platform"),
          entry_date: d,
          minutes: m,
          note: NOTES[task][Math.floor(rand() * NOTES[task].length)],
          starts_at: null,
          ends_at: null,
          source: "manual",
        });
        extra -= m;
      }
    }
  }

  // Jordan works more than 110% of capacity for five weeks in a row: weeks 8 to 4 before this
  // one are topped up to 120% of 32 hours with Website redesign (or Internal operations before
  // that project starts).
  const jordanId = people.get("jordan")!;
  for (let w = 8; w >= 4; w--) {
    const start = addDays(days[0], -7 * w);
    const end = addDays(start, 6);
    const logged = history
      .filter((r) => r.member_id === jordanId && r.entry_date >= start && r.entry_date <= end && r.project_id !== projectIds.get("off"))
      .reduce((sum, r) => sum + r.minutes, 0);
    let extra = Math.round(RATES.jordan.weeklyHours * 60 * 1.2) - logged;
    const project = start >= addMonths(current, BUDGETS.web.startMonth) ? "web" : "ops";
    for (let d = 0; d < 5 && extra > 0; d++) {
      const m = Math.min(extra, 240);
      history.push({
        workspace_id: ws.id,
        member_id: jordanId,
        project_id: projectIds.get(project)!,
        task_id: taskFor(project === "web" ? "Development" : "Meetings", project),
        entry_date: addDays(start, d),
        minutes: m,
        note: project === "web" ? "Launch fixes" : "Planning session",
        starts_at: null,
        ends_at: null,
        source: "manual",
      });
      extra -= m;
    }
  }

  // Time off: a full day of the person's daily capacity.
  for (const [personKey, set] of offDays) {
    const daily = (RATES[personKey].weeklyHours * 60) / 5;
    for (const d of set) {
      history.push({
        workspace_id: ws.id,
        member_id: people.get(personKey)!,
        project_id: projectIds.get("off")!,
        task_id: taskByName.get("Vacation")!,
        entry_date: d,
        minutes: daily,
        note: "Day off",
        starts_at: null,
        ends_at: null,
        source: "manual",
      });
    }
  }

  // When each entry was written: the evening of its date for most people, 4 to 9 days later for
  // Riley in the last six months (never after now). Entries older than six months are marked as
  // imported, as the Harvest history is in the real workspace.
  const importedBefore = addMonths(current, -6);
  const now = new Date().toISOString();
  const dated = history.map((r) => {
    const late = r.member_id === people.get("riley") && r.entry_date >= importedBefore ? 4 + Math.floor(rand() * 6) : 0;
    const created = zonedToUtc(addDays(r.entry_date, late), 17 * 60 + Math.floor(rand() * 90), ws.timezone);
    return { ...r, created_at: created < now ? created : now, source: r.entry_date < importedBefore ? "import" : r.source };
  });

  // Not every client hour is billed: a share of each client project's entries is written off as
  // non-billable, highest on the content and social retainers (over-serviced), lowest on search,
  // so "Compare groups" on Agency health shows billable shares that differ by service line.
  const WRITE_OFF: Record<string, number> = { social: 0.22, content: 0.16, report: 0.12, web: 0.08, platform: 0.06, brand: 0.06, seo: 0.03, paid: 0.04, analytics: 0.03 };
  const writeOffOf = new Map([...projectIds].filter(([key]) => key in WRITE_OFF).map(([key, id]) => [id, WRITE_OFF[key]]));
  const billed = dated.map((r) => {
    const share = writeOffOf.get(r.project_id);
    return share !== undefined && rand() < share ? { ...r, billable: false } : r;
  });

  const rows = [...weekRows.map((r) => ({ ...r, created_at: now })), ...billed];
  for (let i = 0; i < rows.length; i += 500) {
    check(await db.from("time_entries").insert(rows.slice(i, i + 500)), "add entries");
  }

  // Billed amounts (invented): the fixed-fee Content program billed $4,000 a month for the last
  // five complete months; Website redesign (hourly) billed a rounded $6,500 two months back; the
  // Search retainer billed $8,400 last month against its standing fee, and Paid search $4,500
  // three months back. Replaced on each run.
  const BILLINGS: { project: string; month: number; dollars: number; note: string }[] = [
    ...[-5, -4, -3, -2, -1].map((month) => ({ project: "content", month, dollars: 4000, note: "Monthly installment" })),
    { project: "web", month: -2, dollars: 6500, note: "Rounded down on the invoice" },
    { project: "seo", month: -1, dollars: 8400, note: "Credit for a missed deliverable" },
    { project: "paid", month: -3, dollars: 4500, note: "" },
  ];
  const billedProjects = [...new Set(BILLINGS.map((b) => projectIds.get(b.project)!))];
  check(await db.from("project_billings").delete().eq("workspace_id", ws.id).in("project_id", billedProjects), "clear billed amounts");
  check(
    await db.from("project_billings").insert(
      BILLINGS.map((b) => ({
        workspace_id: ws.id,
        project_id: projectIds.get(b.project)!,
        month: addMonths(current, b.month),
        amount_cents: b.dollars * 100,
        note: b.note,
      })),
    ),
    "add billed amounts",
  );

  // Budgets for the Projects report, shaped from the hours seeded so each status holds on any day.
  shapeNotes.push(...(await shapeProjectBudgets(db, ws.id as string, projectIds, current, today)));

  // Contracts on the five retainers. Replaced on each run; their notices go with them (cascade).
  const contractOf: Record<string, { starts: number; ends: number | null; renewal: string; term: number | null; notice: number; owner: string | null }> = {
    seo: { starts: -345, ends: 20, renewal: "manual", term: null, notice: 30, owner: "jordan" },
    paid: { starts: -320, ends: 45, renewal: "manual", term: null, notice: 30, owner: "e2e" },
    social: { starts: -345, ends: 20, renewal: "auto", term: 12, notice: 30, owner: "riley" },
    analytics: { starts: -285, ends: 80, renewal: "manual", term: null, notice: 30, owner: null },
    report: { starts: -200, ends: null, renewal: "manual", term: null, notice: 30, owner: null },
  };
  for (const [key, c] of Object.entries(contractOf)) {
    const projectId = projectIds.get(key)!;
    check(await db.from("project_contracts").delete().eq("project_id", projectId), `clear the contracts of ${key}`);
    const starts = addDays(today, c.starts);
    const rowsToAdd: Record<string, unknown>[] = [];
    if (key === "seo") {
      // An earlier one-year contract, so the Contract tab has history.
      const earlierStart = addDays(starts, -365);
      rowsToAdd.push({
        workspace_id: ws.id,
        project_id: projectId,
        starts_on: earlierStart,
        ends_on: addDays(starts, -1),
        renewal: "manual",
        notice_days: 30,
        notes: "First year.",
      });
    }
    rowsToAdd.push({
      workspace_id: ws.id,
      project_id: projectId,
      starts_on: starts,
      ends_on: c.ends === null ? null : addDays(today, c.ends),
      renewal: c.renewal,
      renewal_term_months: c.term,
      notice_days: c.notice,
      owner_member_id: c.owner ? people.get(c.owner)! : null,
      notes: c.renewal === "auto" ? "Renews for 12 months unless either side gives 30 days' notice." : "",
      document_url: key === "paid" ? "https://example.com/agreements/paid-search.pdf" : null,
    });
    for (const row of rowsToAdd) check(await db.from("project_contracts").insert(row), `add a contract to ${key}`);
  }

  // Groups: teams with their people and projects, project groups, and a parent client.
  for (const t of TEAMS) {
    let team = check(await db.from("teams").select("id").eq("workspace_id", ws.id).eq("name", t.name).maybeSingle(), `read team ${t.name}`);
    if (team) check(await db.from("teams").update({ color: t.color, archived_at: null }).eq("id", team.id), `update team ${t.name}`);
    else team = check(await db.from("teams").insert({ workspace_id: ws.id, name: t.name, color: t.color }).select("id").single(), `add team ${t.name}`);
    const teamId = team!.id as string;
    check(
      await db.from("team_members").upsert(
        t.people.map((key) => ({ team_id: teamId, member_id: people.get(key)!, workspace_id: ws.id })),
        { onConflict: "team_id,member_id", ignoreDuplicates: true },
      ),
      `fill team ${t.name}`,
    );
    check(
      await db.from("project_teams").upsert(
        t.projects.map((key) => ({ project_id: projectIds.get(key)!, team_id: teamId, workspace_id: ws.id })),
        { onConflict: "project_id,team_id", ignoreDuplicates: true },
      ),
      `assign team ${t.name}`,
    );
  }
  for (const [i, g] of PROJECT_GROUPS.entries()) {
    let group = check(await db.from("project_groups").select("id").eq("workspace_id", ws.id).eq("name", g.name).maybeSingle(), `read group ${g.name}`);
    if (group) check(await db.from("project_groups").update({ color: g.color, sort_order: i + 1, archived_at: null }).eq("id", group.id), `update group ${g.name}`);
    else group = check(await db.from("project_groups").insert({ workspace_id: ws.id, name: g.name, color: g.color, sort_order: i + 1 }).select("id").single(), `add group ${g.name}`);
    check(
      await db.from("project_group_links").upsert(
        g.projects.map((key) => ({ project_id: projectIds.get(key)!, group_id: group!.id, workspace_id: ws.id })),
        { onConflict: "project_id,group_id", ignoreDuplicates: true },
      ),
      `fill group ${g.name}`,
    );
  }
  let parent = check(await db.from("clients").select("id").eq("workspace_id", ws.id).eq("name", PARENT_CLIENT).maybeSingle(), "read the parent client");
  if (!parent) parent = check(await db.from("clients").insert({ workspace_id: ws.id, name: PARENT_CLIENT }).select("id").single(), "add the parent client");
  check(await db.from("clients").update({ archived_at: null, parent_id: null }).eq("id", parent!.id), "keep the parent client top-level");
  for (const i of CHILD_CLIENTS) {
    check(await db.from("clients").update({ parent_id: parent!.id }).eq("id", clientIds[i]), `set the parent of ${CLIENTS[i]}`);
  }

  const minutes = rows.reduce((s, e) => s + e.minutes, 0);
  console.log(
    `Seeded ${SLUG}: ${CLIENTS.length + 1} clients (${CHILD_CLIENTS.length} under ${PARENT_CLIENT}), ${PROJECTS.length} projects, ` +
      `${taskByName.size} standard tasks, ${TEAMS.length} teams, ${PROJECT_GROUPS.length} project groups, ${people.size} people, ` +
      `${rows.length} entries from ${firstMonth} to ${days[6]} (${Math.floor(minutes / 60)} hours).`,
  );
  for (const note of shapeNotes) console.log(note);

  // Invoices, estimates and expenses (e2e only): the three modules on, invented contacts,
  // invoices in each state, estimates in each state, a recurring schedule and last month's
  // expenses with a receipt. Replaced on each run.
  try {
    console.log(await seedBilling(db, ws.id as string, projectIds, clientIds, people, today, current));
  } finally {
    if (closedMonths.length) {
      check(await db.from("month_locks").upsert(closedMonths.map((l) => ({ workspace_id: ws.id, month: l.month, locked_by: l.locked_by }))), "close the months again");
    }
  }
}

async function seedBilling(db: Db, wsId: string, projectIds: Map<string, string>, clientIds: string[], people: Map<string, string>, today: string, current: string): Promise<string> {
  const { timeLines } = await import("../src/domain/invoices/lines");
  const { renderDocumentPdf } = await import("../src/server/documents/pdf");
  check(await db.from("workspaces").update({ invoices_enabled: true, estimates_enabled: true, expenses_enabled: true }).eq("id", wsId), "turn the modules on");
  // The default categories, when the workspace has none yet (a person turning a module on adds them too).
  const haveItems = check(await db.from("item_categories").select("id").eq("workspace_id", wsId).limit(1), "read item categories");
  if (!haveItems?.length) {
    check(await db.from("item_categories").insert([{ workspace_id: wsId, name: "Service", use_for_time: true }, { workspace_id: wsId, name: "Product" }, { workspace_id: wsId, name: "Expense", use_for_expenses: true }]), "item categories");
  }
  const haveExpenseCats = check(await db.from("expense_categories").select("id").eq("workspace_id", wsId).limit(1), "read expense categories");
  if (!haveExpenseCats?.length) {
    const names = ["Advertising and media", "Contractors", "Lodging", "Meals", "Printing and supplies", "Software and subscriptions", "Stock images and fonts", "Travel", "Other"];
    check(await db.from("expense_categories").insert([...names.map((name) => ({ workspace_id: wsId, name })), { workspace_id: wsId, name: "Mileage", unit_name: "mile", unit_price_cents: 70 }]), "expense categories");
  }
  // Clear what an earlier run made. Deleting invoices releases their entries.
  check(await db.from("recurring_invoices").delete().eq("workspace_id", wsId), "clear schedules");
  check(await db.from("expenses").delete().eq("workspace_id", wsId), "clear expenses");
  check(await db.from("invoices").delete().eq("workspace_id", wsId), "clear invoices");
  check(await db.from("estimates").delete().eq("workspace_id", wsId), "clear estimates");
  check(await db.from("client_contacts").delete().eq("workspace_id", wsId), "clear contacts");
  check(
    await db.from("workspace_billing_settings").upsert({
      workspace_id: wsId,
      invoice_prefix: "INV-",
      invoice_next_number: 1040,
      estimate_prefix: "EST-",
      estimate_next_number: 210,
      payment_term: "net_30",
      tax_name: "Sales tax",
      address: "100 Example Street, Suite 200\nSpringfield, IL 62701",
      tax_id: "00-0000000",
      invoice_notes: "Thank you for your business.",
      payment_instructions: "Pay by bank transfer to Example Bank, account 000000000, routing 000000000. Put the invoice number in the reference.",
      payment_url: "https://pay.example.com/example-studio",
    }),
    "billing settings",
  );

  const CONTACTS: [number, string, string, string][] = [
    [0, "Pat Example", "pat.example@example.com", "Accounts payable"],
    [0, "Morgan Example", "morgan.example@example.com", "Marketing director"],
    [1, "Casey Example", "casey.example@example.net", "Controller"],
    [3, "Drew Example", "drew.example@example.org", "Head of growth"],
    [4, "Taylor Example", "taylor.example@example.com", "Founder"],
  ];
  check(
    await db.from("client_contacts").insert(CONTACTS.map(([c, name, email, title]) => ({ workspace_id: wsId, client_id: clientIds[c], name, email, title }))),
    "add contacts",
  );
  const { data: cats } = await db.from("item_categories").select("id, name").eq("workspace_id", wsId);
  const cat = (name: string) => (cats ?? []).find((c) => c.name === name) as { id: string; name: string } | undefined;
  const service = cat("Service");
  const product = cat("Product");
  const expenseCat = cat("Expense");

  type Line = { kind?: { id: string; name: string }; description: string; quantity: string; price: string; project?: string; month?: string; taxed?: boolean };
  async function invoice(o: { client: number; issue: string; due: string; subject: string; lines: Line[]; discount?: number; tax?: number; po?: string; periodStart?: string; periodEnd?: string; kind?: string }) {
    const inv = check(
      await db
        .from("invoices")
        .insert({
          workspace_id: wsId, client_id: clientIds[o.client], number: "", issue_date: o.issue, due_date: o.due, payment_term: "net_30", subject: o.subject,
          notes: "Thank you for your business.", discount_percent: o.discount ?? null, tax_percent: o.tax ?? null, purchase_order: o.po ?? "",
          period_start: o.periodStart ?? null, period_end: o.periodEnd ?? null, kind: o.kind ?? "free_form",
        })
        .select("id, number")
        .single(),
      `invoice ${o.subject}`,
    )!;
    const lineIds: string[] = [];
    for (const [i, l] of o.lines.entries()) {
      const row = check(
        await db
          .from("invoice_line_items")
          .insert({
            workspace_id: wsId, invoice_id: inv.id, position: i, category_id: (l.kind ?? service)?.id ?? null, kind: (l.kind ?? service)?.name ?? "Service",
            description: l.description, quantity: l.quantity, unit_price_cents: l.price, taxed: l.taxed ?? false,
            project_id: l.project ? projectIds.get(l.project)! : null, revenue_month: l.project ? (l.month ?? `${o.issue.slice(0, 7)}-01`) : null,
          })
          .select("id")
          .single(),
        `line ${l.description}`,
      )!;
      lineIds.push(row.id as string);
    }
    return { id: inv.id as string, number: inv.number as string, lineIds };
  }
  const sent = async (id: string, sentDaysAgo: number) =>
    check(await db.from("invoices").update({ state: "open", sent_at: new Date(Date.now() - sentDaysAgo * 86_400_000).toISOString() }).eq("id", id), "send");
  const pay = async (id: string, cents: number, date: string, note = "") =>
    check(await db.from("invoice_payments").insert({ workspace_id: wsId, invoice_id: id, amount_cents: cents, paid_date: date, note }), "payment");
  const m = (n: number) => addMonths(current, n);

  // 1. Paid: the Search retainer two months back.
  const a = await invoice({ client: 0, issue: addDays(m(-1), 0), due: addDays(m(-1), 30), subject: `Search retainer, ${monthLabel(m(-2))}`, kind: "retainer", periodStart: m(-2), periodEnd: monthEndOf(m(-2)),
    lines: [{ description: `Search retainer: ${monthLabel(m(-2))} retainer. 46.5 of 40 hours used.`, quantity: "1", price: "750000", project: "seo", month: m(-2) }, { description: "Search retainer: hours over the allotment", quantity: "6.5", price: "15000", project: "seo", month: m(-2) }] });
  await sent(a.id, 40);
  await pay(a.id, 847500, addDays(m(-1), 21), "Bank transfer");

  // 2. Sent, not yet due: Website redesign time from last month, grouped by task, with its entries billed.
  const webId = projectIds.get("web")!;
  const { data: webEntries, error: webError } = await db
    .from("time_entries")
    .select("id, entry_date, minutes, note, project_id, task:tasks!time_entries_workspace_id_task_id_fkey(name), member:members!time_entries_workspace_id_member_id_fkey(name), money:time_entry_money(billable_rate_cents)")
    .eq("project_id", webId)
    .eq("billable", true)
    .gte("entry_date", m(-1))
    .lte("entry_date", monthEndOf(m(-1)));
  if (webError) throw new Error(`Could not read the Website redesign entries: ${webError.message}`);
  type E = { id: string; entry_date: string; minutes: number; note: string; project_id: string; task: { name: string }; member: { name: string }; money: { billable_rate_cents: number } | null };
  const entries = ((webEntries ?? []) as unknown as E[]).map((e) => ({ id: e.id, projectId: e.project_id, projectName: "Website redesign", taskName: e.task.name, personName: e.member.name, date: e.entry_date, minutes: e.minutes, rateCents: e.money?.billable_rate_cents ?? 0, note: e.note }));
  const lines = timeLines(entries, "task", false);
  const b = await invoice({
    client: 0, issue: addDays(today, -6), due: addDays(today, 24), subject: `Website redesign, ${monthLabel(m(-1))}`, po: "PO-0000-42", kind: "time", periodStart: m(-1), periodEnd: monthEndOf(m(-1)), tax: 8.25,
    lines: [
      ...lines.map((l) => ({ description: l.description, quantity: l.quantity, price: l.unitPriceCents, project: "web", month: m(-1) })),
      { kind: product, description: "Stock photo license, three images", quantity: "3", price: "4900", project: "web", month: m(-1), taxed: true },
    ],
  });
  const links = lines.flatMap((l, i) => l.entryIds.map((entry_id) => ({ entry_id, workspace_id: wsId, invoice_id: b.id, line_item_id: b.lineIds[i] })));
  if (links.length) check(await db.from("invoice_time_entries").insert(links), "bill the entries");
  await sent(b.id, 6);

  // 3. Overdue with a partial payment: Paid search, three months back.
  const c = await invoice({ client: 1, issue: addDays(today, -52), due: addDays(today, -22), subject: `Paid search, ${monthLabel(m(-2))}`, kind: "retainer", discount: 5,
    lines: [{ description: `Paid search: ${monthLabel(m(-2))} retainer`, quantity: "1", price: "450000", project: "paid", month: m(-2) }, { description: "Ad platform fees passed through", quantity: "1", price: "61250", project: "paid", month: m(-2) }] });
  await sent(c.id, 52);
  await pay(c.id, 200000, addDays(today, -30), "Check 0000");
  check(await db.from("invoices").update({ reminder_days: 7, thank_you: true }).eq("id", c.id), "reminder");

  // 4. Draft: Brand refresh this month.
  await invoice({ client: 4, issue: today, due: addDays(today, 30), subject: "Brand refresh, logo and type system", kind: "time",
    lines: [{ description: "Brand refresh: Design", quantity: "18.5", price: "11000", project: "brand" }, { description: "Brand refresh: Client meetings", quantity: "3", price: "11000", project: "brand" }] });

  // 5. Written off: Analytics retainer, four months back.
  const e = await invoice({ client: 3, issue: addDays(m(-3), 2), due: addDays(m(-3), 32), subject: `Analytics retainer, ${monthLabel(m(-4))}`, kind: "retainer",
    lines: [{ description: `Analytics retainer: ${monthLabel(m(-4))} retainer`, quantity: "1", price: "300000", project: "analytics", month: m(-4) }] });
  await sent(e.id, 110);
  check(await db.from("invoices").update({ state: "closed" }).eq("id", e.id), "write off");

  // Estimates in each state.
  async function estimate(client: number, subject: string, lines: Line[], state: "draft" | "sent" | "accepted" | "declined", by?: string) {
    const est = check(await db.from("estimates").insert({ workspace_id: wsId, client_id: clientIds[client], number: "", issue_date: addDays(today, -12), subject, notes: "Valid for 30 days." }).select("id").single(), `estimate ${subject}`)!;
    check(await db.from("estimate_line_items").insert(lines.map((l, i) => ({ workspace_id: wsId, estimate_id: est.id, position: i, category_id: (l.kind ?? service)?.id ?? null, kind: (l.kind ?? service)?.name ?? "Service", description: l.description, quantity: l.quantity, unit_price_cents: l.price }))), "estimate lines");
    if (state !== "draft") check(await db.from("estimates").update({ state: "sent" }).eq("id", est.id), "estimate sent");
    if (state === "accepted" || state === "declined") check(await db.from("estimates").update({ state, decided_by_name: by }).eq("id", est.id), `estimate ${state}`);
  }
  await estimate(2, "Content program extension, six months", [{ description: "Four long-form articles a month", quantity: "6", price: "320000" }, { description: "Editorial calendar and briefs", quantity: "1", price: "180000" }], "draft");
  await estimate(1, "Paid social launch", [{ description: "Campaign setup across two platforms", quantity: "1", price: "450000" }, { description: "Creative: twelve ad variations", quantity: "12", price: "35000" }], "sent");
  await estimate(4, "Site migration, phase two", [{ description: "Redirect map and content move", quantity: "40", price: "15000" }, { description: "Launch support", quantity: "8", price: "15000" }], "accepted", "Taylor Example");
  await estimate(3, "Dashboard rebuild", [{ description: "Discovery and data model", quantity: "24", price: "15000" }, { description: "Build", quantity: "60", price: "15000" }], "declined", "Drew Example");

  // A recurring schedule: the Search retainer's fee on the first of each month, drafts only.
  check(
    await db.from("recurring_invoices").insert({ workspace_id: wsId, client_id: clientIds[0], mode: "retainer", project_id: projectIds.get("seo")!, frequency: "monthly", anchor_on: m(1), next_on: m(1), auto_send: false }),
    "recurring schedule",
  );

  // Last month's expenses, one with a receipt (a PDF made here).
  const { data: ecats } = await db.from("expense_categories").select("id, name, unit_name").eq("workspace_id", wsId);
  const ec = (name: string) => (ecats ?? []).find((x) => x.name === name)!.id as string;
  const EXPENSES: [string, string, string, number, number | null, number | null, string, boolean][] = [
    // person, project, category, day, cents, units, notes, billable
    ["e2e", "web", "Travel", 3, 18640, null, "Train to the client workshop", true],
    ["e2e", "web", "Meals", 3, 6420, null, "Workshop lunch for four", true],
    ["jordan", "seo", "Software and subscriptions", 5, 12900, null, "Rank tracking, monthly", true],
    ["riley", "brand", "Stock images and fonts", 8, 24900, null, "Display font license", true],
    ["e2e", "paid", "Mileage", 10, null, 42.5, "Client site visit", true],
    ["jordan", "analytics", "Lodging", 14, 31800, null, "Hotel, one night", true],
    ["jordan", "analytics", "Meals", 14, 4750, null, "Dinner", false],
    ["riley", "platform", "Printing and supplies", 17, 3899, null, "Printed wireframes", true],
    ["e2e", "seo", "Software and subscriptions", 20, 9900, null, "Crawler license", false],
    ["riley", "brand", "Mileage", 22, null, 18, "Photo shoot location", true],
    ["e2e", "platform", "Contractors", 24, 120000, null, "Freelance QA, two days", true],
    ["jordan", "web", "Advertising and media", 27, 25000, null, "Promoted launch post", true],
  ];
  const added: string[] = [];
  for (const [who, proj, category, day, cents, units, notes, billable] of EXPENSES) {
    const row = check(
      await db.from("expenses").insert({ workspace_id: wsId, member_id: people.get(who)!, project_id: projectIds.get(proj)!, category_id: ec(category), spent_date: addDays(m(-1), day - 1), amount_cents: cents ?? 0, units, notes, billable }).select("id").single(),
      `expense ${notes}`,
    )!;
    added.push(row.id as string);
  }
  // Two of the website expenses are on invoice 2 as one expense line.
  const exLine = check(
    await db.from("invoice_line_items").insert({ workspace_id: wsId, invoice_id: b.id, position: 99, category_id: expenseCat?.id ?? null, kind: expenseCat?.name ?? "Expense", description: "Website redesign: Expenses", quantity: 1, unit_price_cents: 18640 + 6420, project_id: webId, revenue_month: m(-1) }).select("id").single(),
    "expense line",
  )!;
  check(await db.from("expenses").update({ invoice_id: b.id, invoice_line_item_id: exLine.id }).in("id", added.slice(0, 2)), "bill the expenses");
  const receipt = await renderDocumentPdf({
    kind: "invoice", id: "r", number: "R-0000", purchase_order: "", subject: "Train ticket receipt", notes: "Paid by card.", issue_date: addDays(m(-1), 2),
    currency: "USD", tax_percent: null, tax2_percent: null, discount_percent: null, subtotal_cents: 18640, discount_cents: 0, tax_cents: 0, tax2_cents: 0, total_cents: 18640,
    state: "paid", sent_at: null, token: "", lines: [{ kind: "Fare", description: "Round trip, economy", quantity: "2", unit_price_cents: "9320", amount_cents: 18640, taxed: false, taxed2: false }],
    workspace: { id: "x", name: "Example Rail", logo_path: null }, settings: null, client: { id: "y", name: "Traveler", logo_path: null },
  });
  const path = `${wsId}/${crypto.randomUUID()}.pdf`;
  const up = await db.storage.from("receipts").upload(path, receipt, { contentType: "application/pdf", upsert: false });
  if (up.error) console.log(`Receipt upload skipped: ${up.error.message}`);
  else check(await db.from("expenses").update({ receipt_path: path, receipt_name: "train-receipt.pdf", receipt_size: receipt.length, receipt_type: "application/pdf" }).eq("id", added[0]), "attach the receipt");

  return `Billing: ${CONTACTS.length} contacts, 5 invoices (paid, sent, overdue with a partial payment, draft, written off), 4 estimates, 1 schedule, ${EXPENSES.length} expenses.`;
}

function monthLabel(month: string): string {
  return new Date(`${month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

/**
 * Sets the six fixed-fee and hourly projects' fees, hours budgets and dates from their seeded
 * hours, and replaces their budget history: one row with the first values, then on Website
 * redesign a raise with a note. Checks each status with the report's own functions.
 */
async function shapeProjectBudgets(db: Db, wsId: string, projectIds: Map<string, string>, current: string, today: string): Promise<string[]> {
  const keys = ["content", "web", "brand", "platform", "migration", "audit"];
  const ids = keys.map((k) => projectIds.get(k)!);
  const used = new Map<string, { minutes: number; last28: number; last: string | null }>(ids.map((id) => [id, { minutes: 0, last28: 0, last: null }]));
  const since28 = addDays(today, -27);
  for (let from = 0; ; from += 1000) {
    const rows = check(
      await db.from("time_entries").select("project_id, entry_date, minutes").eq("workspace_id", wsId).in("project_id", ids).lte("entry_date", today).order("id").range(from, from + 999),
      "read project hours",
    ) as { project_id: string; entry_date: string; minutes: number }[];
    for (const r of rows) {
      const u = used.get(r.project_id)!;
      u.minutes += r.minutes;
      if (r.entry_date >= since28) u.last28 += r.minutes;
      if (!u.last || r.entry_date > u.last) u.last = r.entry_date;
    }
    if (rows.length < 1000) break;
  }
  const holidays = new Set(
    ((check(await db.from("workspace_holidays").select("holiday_on").eq("workspace_id", wsId), "read holidays") ?? []) as { holiday_on: string }[]).map((h) => h.holiday_on),
  );
  const hoursOf = (minutes: number) => Math.max(1, Math.round(minutes / 60)) * 60;
  type Plan = { fee: number | null; minutes: number | null; start: string | null; end: string | null };
  const plans = new Map<string, Plan>();
  const u = (key: string) => used.get(projectIds.get(key)!)!;

  // Over budget: 85% of the hours used.
  plans.set("content", { fee: 1_500_000, minutes: hoursOf(u("content").minutes * 0.85), start: addMonths(current, -1), end: monthEndOf(addMonths(current, 3)) });
  // Projected over: the budget share leads the schedule share by 25 points.
  {
    const start = addMonths(current, -2);
    const end = monthEndOf(addMonths(current, 2));
    const share = scheduleShare(start, end, today, holidays) ?? 0.5;
    plans.set("web", { fee: 3_000_000, minutes: hoursOf(u("web").minutes / (share + 0.25)), start, end });
  }
  // Past its end date: it ended seven months back and took time after that.
  plans.set("brand", { fee: null, minutes: hoursOf(u("brand").minutes * 1.4), start: addMonths(current, -13), end: monthEndOf(addMonths(current, -7)) });
  // No hours budget, no fee.
  plans.set("platform", { fee: null, minutes: null, start: null, end: null });
  // No hours budget, a total fee and a project rate: the report offers 120 hours at $150.
  plans.set("migration", { fee: 1_800_000, minutes: null, start: addMonths(current, -2), end: monthEndOf(addMonths(current, 3)) });
  // On track: room for the projection and the schedule.
  {
    const start = addMonths(current, -1);
    const end = monthEndOf(addMonths(current, 2));
    const a = u("audit");
    const share = scheduleShare(start, end, today, holidays) ?? 0.5;
    const projected = projectAtEnd({ usedMinutes: a.minutes, last28Minutes: a.last28, start, end, today, holidays })?.minutes ?? a.minutes;
    plans.set("audit", { fee: 900_000, minutes: hoursOf(Math.max(projected * 1.2, a.minutes / Math.max(share, 0.05), a.minutes * 1.3)), start, end });
  }

  check(await db.from("project_budget_changes").delete().in("project_id", ids), "clear the budget history");
  check(await db.from("project_rates").upsert({ project_id: projectIds.get("migration")!, workspace_id: wsId, rate_cents: 15_000 }, { onConflict: "project_id" }), "set the Site migration rate");
  const notes: string[] = [];
  for (const key of keys) {
    const p = plans.get(key)!;
    const id = projectIds.get(key)!;
    // Website redesign starts 20% lower and is raised below, so its history shows a change of scope.
    const first = key === "web" && p.minutes !== null ? hoursOf(p.minutes * 0.8) : p.minutes;
    check(
      await db
        .from("projects")
        .update({ budget_minutes: first, budget_minutes_source: first === null ? null : "set", budget_cents: p.fee, starts_on: p.start, ends_on: p.end })
        .eq("id", id),
      `set the budget of ${key}`,
    );
    if (key === "web") {
      check(
        await db.rpc("set_project_budget", {
          p_project: id,
          p_budget_minutes: p.minutes,
          p_source: "set",
          p_budget_cents: p.fee,
          p_starts_on: p.start,
          p_ends_on: p.end,
          p_note: "Scope added: two landing pages",
        }),
        "raise the Website redesign budget",
      );
    }
    const x = used.get(id)!;
    const share = scheduleShare(p.start ?? x.last, p.end, today, holidays);
    const status = projectStatus({
      usedMinutes: x.minutes,
      budgetMinutes: p.minutes,
      projectedMinutes: projectAtEnd({ usedMinutes: x.minutes, last28Minutes: x.last28, start: p.start, end: p.end, today, holidays })?.minutes ?? null,
      scheduleShare: share,
      startsOn: p.start,
      endsOn: p.end,
      lastEntryOn: x.last,
      today,
    });
    notes.push(`Projects report: ${key} ${Math.round(x.minutes / 60)} of ${p.minutes === null ? "no" : p.minutes / 60} hours, ${status}.`);
  }
  return notes;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
