import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEMO_AGENCY,
  DEMO_CLIENTS,
  DEMO_GROUPS,
  DEMO_IDENTITY_EMAIL,
  DEMO_MODEL_PRICES,
  DEMO_PEOPLE,
  DEMO_PROJECTS,
  DEMO_SLUG,
  DEMO_TEAMS,
  DEMO_TIMEZONE,
  demoPlan,
} from "@/domain/demo/sample";
import { addMonths, monthOf } from "@/domain/reports/dates";
import { kindOfProjectType, STANDARD_TASKS, standardSortOrder, standardTasksOf } from "@/domain/tasks/standard";
import { todayIn } from "@/domain/week";
import { addDays, zonedToUtc } from "@/domain/zoned";
import { clearBilling } from "@/server/invoicing/sample-writer";
import { seedDemoBilling, type DemoBillingResult } from "./billing";

// Writes the public demo's sample data (src/domain/demo/sample.ts) with the secret key: the
// workspace with slug "demo", its people, clients, projects, tasks, teams and groups (matched by
// name or address, so their ids stay the same from run to run), and every dated row replaced from
// a plan that ends today. Used by `pnpm seed-dev --demo` and the daily refresh (/api/cron/demo).
// It never turns the public demo on: an installation administrator does that (docs/setup/DEMO.md).

export type DemoSeedResult = {
  workspaceId: string;
  today: string;
  people: number;
  clients: number;
  projects: number;
  entries: number;
  hours: number;
  usage: number;
  notices: number;
  billing: DemoBillingResult;
};

type Db = SupabaseClient;

function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Could not ${what}: ${res.error.message}`);
  return res.data;
}

const EXAMPLE = /(\.example|[@.]example\.(com|net|org))$/i;

/** The demo identity's sign-in: found by address, or made, confirmed, with no password. */
async function identityUser(db: Db): Promise<string> {
  for (let page = 1; page < 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Could not list users: ${error.message}`);
    const found = data.users.find((u) => u.email?.toLowerCase() === DEMO_IDENTITY_EMAIL);
    if (found) return found.id;
    if (data.users.length < 200) break;
  }
  const { data, error } = await db.auth.admin.createUser({ email: DEMO_IDENTITY_EMAIL, email_confirm: true, user_metadata: { full_name: "Demo visitor" } });
  if (error || !data.user) throw new Error(`Could not create the demo sign-in: ${error?.message ?? "no user"}`);
  return data.user.id;
}

export async function seedDemo(db: Db, opts: { today?: string; log?: (line: string) => void } = {}): Promise<DemoSeedResult> {
  const log = opts.log ?? (() => {});

  // The workspace: made when missing. One that exists must be the demo: nobody who can sign in to
  // it has a real address.
  let ws = must(await db.from("workspaces").select("id, timezone").eq("slug", DEMO_SLUG).maybeSingle(), "read the demo workspace") as { id: string; timezone: string } | null;
  if (ws) {
    const linked = must(await db.from("members").select("user_id").eq("workspace_id", ws.id).not("user_id", "is", null), "read the demo's sign-ins") as { user_id: string }[];
    for (const row of linked) {
      const { data } = await db.auth.admin.getUserById(row.user_id);
      if (!EXAMPLE.test(data.user?.email ?? "")) throw new Error(`Refusing to seed "${DEMO_SLUG}": someone with a real address can sign in to it.`);
    }
  } else {
    ws = must(
      await db.from("workspaces").insert({ name: DEMO_AGENCY, slug: DEMO_SLUG, timezone: DEMO_TIMEZONE, week_starts_on: 1 }).select("id, timezone").single(),
      "create the demo workspace",
    ) as { id: string; timezone: string };
    log(`Created the workspace "${DEMO_SLUG}".`);
  }
  const wsId = ws.id;
  must(
    await db
      .from("workspaces")
      .update({ name: DEMO_AGENCY, timezone: DEMO_TIMEZONE, week_starts_on: 1, reminder_enabled: false, notice_budget_email: false, billable_target_pct: 75 })
      .eq("id", wsId),
    "set the demo's settings",
  );
  const today = opts.today ?? todayIn(DEMO_TIMEZONE);
  const plan = demoPlan(today);
  const current = monthOf(today);

  // People. The owner is linked to the demo identity's sign-in.
  const identity = await identityUser(db);
  const people = new Map<string, string>();
  for (const p of DEMO_PEOPLE) {
    const found = must(await db.from("members").select("id").eq("workspace_id", wsId).ilike("email", p.email).maybeSingle(), `read ${p.name}`) as { id: string } | null;
    const fields = { name: p.name, role: p.role, weekly_capacity_minutes: p.weeklyHours * 60, archived_at: null, tracks_time: true, user_id: p.role === "owner" ? identity : null };
    const row = found
      ? (must(await db.from("members").update(fields).eq("id", found.id).select("id").single(), `update ${p.name}`) as { id: string })
      : (must(await db.from("members").insert({ workspace_id: wsId, email: p.email, ...fields }).select("id").single(), `add ${p.name}`) as { id: string });
    people.set(p.key, row.id);
  }
  // Anyone else in the workspace (an earlier run's extra rows) is archived and unlinked.
  must(
    await db.from("members").update({ archived_at: new Date().toISOString(), user_id: null }).eq("workspace_id", wsId).not("id", "in", `(${[...people.values()].join(",")})`).is("archived_at", null),
    "archive other people",
  );

  // Clients, with the parent client first.
  const clients = new Map<string, string>();
  for (const c of [...DEMO_CLIENTS].sort((a, b) => Number(Boolean(a.parent)) - Number(Boolean(b.parent)))) {
    const found = must(await db.from("clients").select("id").eq("workspace_id", wsId).eq("name", c.name).maybeSingle(), `read ${c.name}`) as { id: string } | null;
    const fields = { website_domain: c.domain, archived_at: null, parent_id: c.parent ? clients.get(c.parent)! : null };
    const row = found
      ? (must(await db.from("clients").update(fields).eq("id", found.id).select("id").single(), `update ${c.name}`) as { id: string })
      : (must(await db.from("clients").insert({ workspace_id: wsId, name: c.name, ...fields }).select("id").single(), `add ${c.name}`) as { id: string });
    clients.set(c.key, row.id);
  }

  // The standard task list (the groups come with the workspace, migration 0029).
  const groups = must(await db.from("task_groups").select("id, name").eq("workspace_id", wsId), "read the task groups") as { id: string; name: string }[];
  const groupId = new Map(groups.map((g) => [g.name, g.id]));
  const existingTasks = must(await db.from("tasks").select("id, name").eq("workspace_id", wsId), "read the tasks") as { id: string; name: string }[];
  const tasks = new Map<string, string>();
  for (const t of STANDARD_TASKS) {
    const found = existingTasks.find((x) => x.name === t.name);
    const fields = { description: t.description, group_id: groupId.get(t.group), sort_order: standardSortOrder(t), billable_default: t.billable, is_standard: true, add_to_new_projects: false, archived_at: null };
    const row = found
      ? (must(await db.from("tasks").update(fields).eq("id", found.id).select("id").single(), `update ${t.name}`) as { id: string })
      : (must(await db.from("tasks").insert({ workspace_id: wsId, name: t.name, ...fields }).select("id").single(), `add ${t.name}`) as { id: string });
    tasks.set(t.name, row.id);
  }

  // The dated rows go first, so nothing below runs into a closed month or an old budget. The
  // invoices go before the billed amounts: deleting them takes their invoiced amounts out of the
  // project months, which a delete of project_billings alone keeps.
  must(await db.from("month_locks").delete().eq("workspace_id", wsId), "reopen the months");
  await clearBilling(db, wsId);
  for (const table of ["audit_log", "time_entries", "timers", "usage_entries", "project_billings", "project_contracts", "notices", "retainer_terms", "workspace_holidays", "model_prices"]) {
    must(await db.from(table).delete().eq("workspace_id", wsId), `clear ${table}`);
  }

  // Projects, their tasks and people.
  const projects = new Map<string, string>();
  const managers: Record<string, string[]> = { priya: ["seo", "local", "analytics", "launch", "dental", "cycles"], mateo: ["rebuild", "audit", "realty"], selene: ["social", "content", "brand", "books"] };
  for (const p of DEMO_PROJECTS) {
    const clientId = clients.get(p.client)!;
    const found = must(await db.from("projects").select("id").eq("workspace_id", wsId).eq("client_id", clientId).eq("name", p.name).maybeSingle(), `read ${p.name}`) as { id: string } | null;
    const fields = { open_to_all: p.open === true, archived_at: null, budget_minutes: null, budget_cents: null, budget_minutes_source: null, starts_on: null, ends_on: null };
    const row = found
      ? (must(await db.from("projects").update(fields).eq("id", found.id).select("id").single(), `update ${p.name}`) as { id: string })
      : (must(await db.from("projects").insert({ workspace_id: wsId, client_id: clientId, name: p.name, type: p.type, ...fields }).select("id").single(), `add ${p.name}`) as { id: string });
    projects.set(p.key, row.id);
    const kind = kindOfProjectType(p.type);
    const wanted = standardTasksOf(kind).map((t) => tasks.get(t.name)!);
    must(await db.from("project_tasks").delete().eq("project_id", row.id).not("task_id", "in", `(${wanted.join(",")})`), `clear the tasks of ${p.name}`);
    must(
      await db.from("project_tasks").upsert(
        standardTasksOf(kind).map((t) => ({ project_id: row.id, task_id: tasks.get(t.name)!, workspace_id: wsId, billable: kind === "client" ? t.billable : false })),
        { onConflict: "project_id,task_id", ignoreDuplicates: true },
      ),
      `add the tasks of ${p.name}`,
    );
    const assigned = p.open ? [] : Object.keys(p.people).map((key) => ({ project_id: row.id, member_id: people.get(key)!, workspace_id: wsId, is_manager: (managers[key] ?? []).includes(p.key) }));
    must(
      await db.from("project_members").delete().eq("project_id", row.id).not("member_id", "in", `(${assigned.map((a) => a.member_id).join(",") || "00000000-0000-0000-0000-000000000000"})`),
      `clear the people of ${p.name}`,
    );
    if (assigned.length) must(await db.from("project_members").upsert(assigned, { onConflict: "project_id,member_id" }), `assign ${p.name}`);
  }

  // Rates: billable and cost per person from the first month; a project rate on the launch campaign.
  must(await db.from("member_rates").delete().eq("workspace_id", wsId), "clear the rates");
  must(
    await db.from("member_rates").insert(
      DEMO_PEOPLE.flatMap((p) => [
        { workspace_id: wsId, member_id: people.get(p.key)!, kind: "billable", cents: p.billable * 100, effective_from: addMonths(plan.firstMonth, -1) },
        { workspace_id: wsId, member_id: people.get(p.key)!, kind: "cost", cents: p.cost * 100, effective_from: addMonths(plan.firstMonth, -1) },
      ]),
    ),
    "add the rates",
  );
  must(await db.from("project_rates").upsert({ project_id: projects.get("launch")!, workspace_id: wsId, rate_cents: 16_000 }, { onConflict: "project_id" }), "set the launch rate");

  must(await db.from("workspace_holidays").insert(plan.holidays.map((h) => ({ workspace_id: wsId, holiday_on: h.date, name: h.name }))), "add the holidays");

  for (const [key, rows] of Object.entries(plan.terms)) {
    must(
      await db.from("retainer_terms").insert(rows.map((t) => ({ workspace_id: wsId, project_id: projects.get(key)!, effective_from: t.from, monthly_minutes: t.minutes, monthly_fee_cents: t.feeCents, rollover_months: t.rollover }))),
      `add the terms of ${key}`,
    );
  }

  // Entries, written the evening of their date (or some days later).
  const now = new Date().toISOString();
  const rows = plan.entries.map((e) => {
    const created = zonedToUtc(addDays(e.date, e.lateDays), 17 * 60 + 30, DEMO_TIMEZONE);
    return {
      workspace_id: wsId,
      member_id: people.get(e.person)!,
      project_id: projects.get(e.project)!,
      task_id: tasks.get(e.task)!,
      entry_date: e.date,
      minutes: e.minutes,
      note: e.note,
      starts_at: e.start === null ? null : zonedToUtc(e.date, e.start, DEMO_TIMEZONE),
      ends_at: e.start === null ? null : zonedToUtc(e.date, e.start + e.minutes, DEMO_TIMEZONE),
      source: "manual",
      created_at: created < now ? created : now,
      ...(e.billable === false ? { billable: false } : {}),
    };
  });
  for (let i = 0; i < rows.length; i += 500) must(await db.from("time_entries").insert(rows.slice(i, i + 500)), "add entries");

  // AI usage, with prices from a year back.
  must(
    await db.from("model_prices").insert(
      DEMO_MODEL_PRICES.map((m) => ({ workspace_id: wsId, model: m.model, provider: m.provider, input_per_million_cents: m.input, output_per_million_cents: m.output, cached_input_per_million_cents: m.cached, effective_from: addMonths(plan.firstMonth, -1) })),
    ),
    "add model prices",
  );
  must(
    await db.from("usage_entries").insert(
      plan.usage.map((u) => ({
        workspace_id: wsId,
        project_id: projects.get(u.project)!,
        task_id: tasks.get(u.task)!,
        entry_date: u.date,
        model: u.model,
        provider: "Example AI",
        input_tokens: u.input,
        output_tokens: u.output,
        cached_input_tokens: u.cached,
        requests: u.requests,
        member_id: u.person ? people.get(u.person)! : null,
        agent_name: u.agent,
        note: u.note,
        source: "api",
        external_id: `demo-${u.date}-${u.project}`,
      })),
    ),
    "add AI usage",
  );

  // Budgets on the fixed-fee and hourly projects. The rebuild starts lower and is raised once, so it has a budget history.
  must(await db.from("project_budget_changes").delete().eq("workspace_id", wsId), "clear the budget history");
  for (const [key, b] of Object.entries(plan.budgets)) {
    const id = projects.get(key)!;
    const first = b.raisedFrom && b.minutes ? Math.round((b.minutes * b.raisedFrom) / 600) * 600 : b.minutes;
    must(
      await db.from("projects").update({ budget_minutes: first, budget_minutes_source: first === null ? null : "set", budget_cents: b.feeCents, starts_on: b.starts, ends_on: b.ends }).eq("id", id),
      `set the budget of ${key}`,
    );
    if (first !== b.minutes) must(await db.from("projects").update({ budget_minutes: b.minutes }).eq("id", id), `raise the budget of ${key}`);
  }
  // The audit ended months ago and is archived, after its entries are in.
  must(await db.from("projects").update({ archived_at: zonedToUtc(addDays(plan.budgets.audit.ends!, 14), 12 * 60, DEMO_TIMEZONE) }).eq("id", projects.get("audit")!), "archive the audit");

  must(await db.from("project_billings").insert(plan.billings.map((b) => ({ workspace_id: wsId, project_id: projects.get(b.project)!, month: b.month, amount_cents: b.cents, note: b.note }))), "add billed amounts");

  must(
    await db.from("project_contracts").insert(
      plan.contracts.map((c) => ({
        workspace_id: wsId,
        project_id: projects.get(c.project)!,
        starts_on: c.starts,
        ends_on: c.ends,
        renewal: c.renewal,
        renewal_term_months: c.term,
        notice_days: c.notice,
        owner_member_id: c.owner ? people.get(c.owner)! : null,
        notes: c.notes,
      })),
    ),
    "add contracts",
  );

  // Teams and project groups.
  for (const t of DEMO_TEAMS) {
    const found = must(await db.from("teams").select("id").eq("workspace_id", wsId).eq("name", t.name).maybeSingle(), `read team ${t.name}`) as { id: string } | null;
    const team = found
      ? (must(await db.from("teams").update({ color: t.color, archived_at: null }).eq("id", found.id).select("id").single(), `update team ${t.name}`) as { id: string })
      : (must(await db.from("teams").insert({ workspace_id: wsId, name: t.name, color: t.color }).select("id").single(), `add team ${t.name}`) as { id: string });
    must(await db.from("team_members").delete().eq("team_id", team.id), `clear team ${t.name}`);
    must(await db.from("team_members").insert(t.people.map((k) => ({ team_id: team.id, member_id: people.get(k)!, workspace_id: wsId }))), `fill team ${t.name}`);
    must(await db.from("project_teams").delete().eq("team_id", team.id), `clear team projects ${t.name}`);
    must(await db.from("project_teams").insert(t.projects.map((k) => ({ team_id: team.id, project_id: projects.get(k)!, workspace_id: wsId }))), `assign team ${t.name}`);
  }
  for (const [i, g] of DEMO_GROUPS.entries()) {
    const found = must(await db.from("project_groups").select("id").eq("workspace_id", wsId).eq("name", g.name).maybeSingle(), `read group ${g.name}`) as { id: string } | null;
    const group = found
      ? (must(await db.from("project_groups").update({ color: g.color, sort_order: i + 1, archived_at: null }).eq("id", found.id).select("id").single(), `update group ${g.name}`) as { id: string })
      : (must(await db.from("project_groups").insert({ workspace_id: wsId, name: g.name, color: g.color, sort_order: i + 1 }).select("id").single(), `add group ${g.name}`) as { id: string });
    must(await db.from("project_group_links").delete().eq("group_id", group.id), `clear group ${g.name}`);
    must(await db.from("project_group_links").insert(g.projects.map((k) => ({ group_id: group.id, project_id: projects.get(k)!, workspace_id: wsId }))), `fill group ${g.name}`);
  }

  // Invoices, estimates and expenses, after the entries and billed amounts they draw on.
  const billing = await seedDemoBilling(db, { wsId, today, plan, clients, projects, people });

  // Notices from the contracts and budgets, as the daily job makes them; never emailed.
  must(await db.rpc("run_contract_notices", { p_ws: wsId, p_today: today, p_dry_run: false }), "make the contract notices");
  must(await db.rpc("run_project_budget_notices", { p_ws: wsId, p_today: today, p_dry_run: false }), "make the budget notices");
  must(await db.from("notice_reads").update({ email_status: "skipped" }).eq("workspace_id", wsId), "mark the notices as not emailed");
  const { count: noticeCount } = await db.from("notices").select("id", { count: "exact", head: true }).eq("workspace_id", wsId);

  // Months older than the last three are closed.
  const locks: { workspace_id: string; month: string; locked_by: string; locked_at: string }[] = [];
  for (let m = plan.firstMonth; m < addMonths(current, -3); m = addMonths(m, 1)) {
    locks.push({ workspace_id: wsId, month: m, locked_by: people.get("avery")!, locked_at: zonedToUtc(addDays(addMonths(m, 1), 6), 10 * 60, DEMO_TIMEZONE) });
  }
  if (locks.length) must(await db.from("month_locks").insert(locks), "close the old months");

  const minutes = rows.reduce((s, r) => s + r.minutes, 0);
  return {
    workspaceId: wsId,
    today,
    people: people.size,
    clients: clients.size,
    projects: projects.size,
    entries: rows.length,
    hours: Math.round(minutes / 60),
    usage: plan.usage.length,
    notices: noticeCount ?? 0,
    billing,
  };
}
