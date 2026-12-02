import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type Row, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

// Self-serve deletion (migration 0040): workspaces, people and accounts.

/** Claims for a session that signed in just now, and one that signed in an hour ago. */
const fresh = () => ({ amr: [{ method: "oauth", timestamp: Math.floor(Date.now() / 1000) - 30 }] });
const stale = () => ({ amr: [{ method: "oauth", timestamp: Math.floor(Date.now() / 1000) - 3600 }] });

const READ_ONLY = /scheduled for deletion and is read-only/;
const NO_PERMISSION = /permission|Only an owner|Only an installation/;

/**
 * Every base table in public and app with a workspace_id column. Kept literal on purpose: a new
 * table with workspace_id changes the catalog, this list no longer matches, and the test that
 * compares them fails until the table is added here and seeded in seedEveryTable.
 */
const WORKSPACE_TABLES = [
  "app.task_standardization_runs",
  "public.api_id_counters",
  "public.api_ids",
  "public.api_tokens",
  "public.asana_connections",
  "public.asana_project_syncs",
  "public.asana_tasks",
  "public.assistant_usage",
  "public.audit_log",
  "public.calendar_connections",
  "public.calendar_events",
  "public.calendar_rules",
  "public.client_contacts",
  "public.clients",
  "public.document_events",
  "public.document_messages",
  "public.estimate_line_items",
  "public.estimates",
  "public.expense_categories",
  "public.expenses",
  "public.import_runs",
  "public.invitation_sends",
  "public.invoice_line_items",
  "public.invoice_payments",
  "public.invoice_time_entries",
  "public.invoices",
  "public.item_categories",
  "public.member_rates",
  "public.members",
  "public.model_prices",
  "public.month_locks",
  "public.notice_reads",
  "public.notices",
  "public.project_asana_links",
  "public.project_billings",
  "public.project_budget_changes",
  "public.project_contracts",
  "public.project_group_links",
  "public.project_groups",
  "public.project_member_rates",
  "public.project_members",
  "public.project_rates",
  "public.project_task_group_hides",
  "public.project_tasks",
  "public.project_teams",
  "public.projects",
  "public.recurring_invoices",
  "public.reminder_sends",
  "public.retainer_terms",
  "public.task_groups",
  "public.tasks",
  "public.team_members",
  "public.teams",
  "public.time_entries",
  "public.time_entry_costs",
  "public.time_entry_money",
  "public.timers",
  "public.usage_entries",
  "public.usage_entry_billable",
  "public.usage_entry_costs",
  "public.workspace_billing_settings",
  "public.workspace_domains",
  "public.workspace_holidays",
  "public.workspace_rate_settings",
];

async function catalogWorkspaceTables(db: TestDb): Promise<string[]> {
  const rows = await db.sql(`
    select c.table_schema || '.' || c.table_name as t
      from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema in ('public', 'app') and c.column_name = 'workspace_id' and tb.table_type = 'BASE TABLE'
     order by 1`);
  return rows.map((r) => r.t as string);
}

async function countsFor(db: TestDb, ws: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await catalogWorkspaceTables(db)) {
    const rows = await db.sql(`select count(*)::int as n from ${t} where workspace_id = $1`, [ws]);
    out[t] = rows[0].n as number;
  }
  const ws1 = await db.sql("select count(*)::int as n from public.workspaces where id = $1", [ws]);
  out["public.workspaces"] = ws1[0].n as number;
  return out;
}

/**
 * Every text, uuid and json value in every table of public and app, as text, that contains one of
 * the needles. Catalog-driven, so a table or column added later is searched too.
 */
async function rowsMentioning(db: TestDb, needles: string[]): Promise<string[]> {
  const cols = await db.sql(`
    select c.table_schema as s, c.table_name as t, c.column_name as c
      from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema in ('public', 'app') and tb.table_type = 'BASE TABLE'
       and (c.data_type in ('text', 'uuid', 'jsonb', 'json', 'character varying', 'ARRAY') or c.udt_name = 'citext')`);
  const patterns = needles.map((n) => `%${n.toLowerCase()}%`);
  const checks = cols.map(
    (col) =>
      `select '${col.s}.${col.t}.${col.c}' as c from "${col.s}"."${col.t}" where lower("${col.c}"::text) like any ($1::text[])`,
  );
  // One statement for every column; each branch stops at its first match.
  const rows = await db.sql(`select distinct c from (${checks.map((q) => `(${q} limit 1)`).join(" union all ")}) x order by c`, [patterns]);
  return rows.map((r) => `${r.c as string} contains ${needles.join(" or ")}`);
}

/** Adds a row to each workspace table the shared fixture leaves empty for workspace B. */
async function seedEveryTable(db: TestDb, f: Fixture) {
  const b = f.b;
  await db.sql(
    `
    insert into public.teams (id, workspace_id, name) values ('${randomUUID()}', $1, 'B team');
    insert into public.team_members (team_id, member_id, workspace_id)
      select t.id, $2, $1 from public.teams t where t.workspace_id = $1;
    insert into public.project_teams (project_id, team_id, workspace_id)
      select $3, t.id, $1 from public.teams t where t.workspace_id = $1;
    update public.workspaces set notice_team_id = (select id from public.teams where workspace_id = $1) where id = $1;
    insert into public.project_groups (workspace_id, name) values ($1, 'B group');
    insert into public.project_group_links (project_id, group_id, workspace_id)
      select $3, g.id, $1 from public.project_groups g where g.workspace_id = $1;
    insert into public.project_task_group_hides (project_id, group_id, workspace_id)
      select $3, g.id, $1 from public.task_groups g where g.workspace_id = $1 limit 1;
    insert into public.workspace_holidays (workspace_id, holiday_on, name) values ($1, '2026-12-25', 'B holiday');
    insert into public.import_runs (id, workspace_id, member_id, dry_run) values ('${randomUUID()}', $1, $2, true);
    insert into public.assistant_usage (workspace_id, member_id, agent) values ($1, $2, 'ask');
    insert into public.project_contracts (workspace_id, project_id, starts_on, owner_member_id) values ($1, $3, '2026-01-01', $2);
    insert into public.notices (workspace_id, kind, project_id, contract_id, due_on, title)
      select $1, 'contract_ending', $3, c.id, '2026-12-01', 'B notice' from public.project_contracts c where c.workspace_id = $1;
    insert into public.notice_reads (notice_id, member_id, workspace_id)
      select n.id, $2, $1 from public.notices n where n.workspace_id = $1;
    insert into app.task_standardization_runs (workspace_id) values ($1);
    insert into app.task_standardization_timers (run_id, member_id, task_id)
      select r.id, $2, $4 from app.task_standardization_runs r where r.workspace_id = $1;
    insert into public.member_prefs (member_id) values ($2);
    insert into public.member_table_prefs (member_id, table_key) values ($2, 'time');
    insert into public.invitation_sends (workspace_id, member_id, email, status, idempotency_key) values ($1, $2, 'b@example.com', 'sent', 'invite-b');
    insert into public.reminder_sends (workspace_id, member_id, week_start, status, idempotency_key, logged_minutes, capacity_minutes)
      values ($1, $2, '2026-11-30', 'sent', 'reminder-b', 0, 2400);
    insert into public.asana_connections (workspace_id, asana_workspace_gid, asana_workspace_name, token_ciphertext, connected_by)
      values ($1, '111', 'B Asana', 'v1.iv.ct.tag', $2);
    insert into public.project_asana_links (project_id, asana_project_gid, workspace_id, name) values ($3, '201', $1, 'B board');
    insert into public.asana_tasks (workspace_id, asana_project_gid, asana_task_gid, name) values ($1, '201', '301', 'B task');
    insert into public.asana_project_syncs (workspace_id, asana_project_gid, synced_at) values ($1, '201', now());
    insert into public.model_prices (workspace_id, model, input_per_million_cents, output_per_million_cents, effective_from)
      values ($1, 'b-model', 100, 200, '2026-01-01');
    insert into public.usage_entries (workspace_id, project_id, task_id, entry_date, model, input_tokens, member_id)
      values ($1, $3, $4, '2026-03-05', 'b-model', 1000, $2);
    insert into public.api_tokens (workspace_id, name, token_hash, created_by)
      values ($1, 'B token', '${"0".repeat(64)}', $2);
    insert into public.project_budget_changes (workspace_id, project_id, changed_by, budget_minutes, budget_minutes_source, note)
      values ($1, $3, $2, 4800, 'set', 'B budget');
    insert into public.workspace_rate_settings (workspace_id, estimate_rate_cents) values ($1, 15000);
    insert into public.client_contacts (workspace_id, client_id, name, email) values ($1, (select id from public.clients where workspace_id = $1 limit 1), 'B contact', 'b-contact@example.com');
    insert into public.estimates (workspace_id, client_id, number, issue_date, project_id) values ($1, (select id from public.clients where workspace_id = $1 limit 1), 'B-E1', '2026-03-01', $3);
    insert into public.estimate_line_items (workspace_id, estimate_id, description, quantity, unit_price_cents)
      select $1, e.id, 'B estimate line', 1, 1000 from public.estimates e where e.workspace_id = $1;
    insert into public.invoices (workspace_id, client_id, number, issue_date, due_date) values ($1, (select id from public.clients where workspace_id = $1 limit 1), 'B-1', '2026-03-01', '2026-03-31');
    insert into public.invoice_line_items (workspace_id, invoice_id, description, quantity, unit_price_cents, project_id, revenue_month)
      select $1, i.id, 'B line', 1, 5000, $3, '2026-03-01' from public.invoices i where i.workspace_id = $1;
    insert into public.invoice_time_entries (entry_id, workspace_id, invoice_id, line_item_id)
      select e.id, $1, l.invoice_id, l.id from public.time_entries e, public.invoice_line_items l where e.workspace_id = $1 and l.workspace_id = $1 limit 1;
    update public.invoices set state = 'open' where workspace_id = $1;
    insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) select $1, i.id, 1000, '2026-03-05' from public.invoices i where i.workspace_id = $1;
    insert into public.document_messages (workspace_id, invoice_id, kind, recipients, subject, body)
      select $1, i.id, 'send', '[{"email":"b-contact@example.com"}]', 'B invoice', 'B body' from public.invoices i where i.workspace_id = $1;
    insert into public.recurring_invoices (workspace_id, client_id, mode, project_id, frequency, anchor_on, next_on)
      values ($1, (select id from public.clients where workspace_id = $1 limit 1), 'retainer', $3, 'monthly', '2026-03-01', '2026-04-01');
    insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, amount_cents, notes)
      select $1, $2, $3, c.id, '2026-03-04', 2500, 'B expense' from public.expense_categories c where c.workspace_id = $1 and c.unit_name is null limit 1;
    `.replace(/\$1/g, `'${b.workspaceId}'`).replace(/\$2/g, `'${b.memberId}'`).replace(/\$3/g, `'${b.projectId}'`).replace(/\$4/g, `'${b.taskId}'`),
  );
  // An entry in B's closed month (December 2025), written before the month was closed.
  await db.sql("delete from public.month_locks where workspace_id = $1", [b.workspaceId]);
  await insertEntry(db, { workspaceId: b.workspaceId, memberId: b.memberId, projectId: b.projectId, taskId: b.taskId, date: "2025-12-10" });
  await db.sql("insert into public.month_locks (workspace_id, month, locked_by) values ($1, '2025-12-01', $2)", [b.workspaceId, b.memberId]);
  // B's only person is its owner.
  await db.sql("update public.members set role = 'owner' where id = $1", [b.memberId]);
}

describe("deleting a workspace", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });
  afterEach(async () => {
    await db.close();
  });

  const request = (user: string, ws: string, name: string, claims = fresh()) =>
    db.asUser(user, (sql) => sql("select public.request_workspace_deletion($1, $2) as due", [ws, name]), claims);

  it("refuses a member, manager and admin, and an owner of another workspace", async () => {
    for (const role of ["member", "manager", "admin"] as const) {
      await expect(request(f.a.users[role], f.a.workspaceId, "Workspace A")).rejects.toThrow(NO_PERMISSION);
    }
    await db.sql("update public.members set role = 'owner' where id = $1", [f.b.memberId]);
    await expect(request(f.b.userId, f.a.workspaceId, "Workspace A")).rejects.toThrow(NO_PERMISSION);

    await request(f.a.users.owner, f.a.workspaceId, "Workspace A");
    for (const role of ["member", "manager", "admin"] as const) {
      await expect(
        db.asUser(f.a.users[role], (sql) => sql("select public.cancel_workspace_deletion($1)", [f.a.workspaceId]), fresh()),
      ).rejects.toThrow(NO_PERMISSION);
      await expect(
        db.asUser(f.a.users[role], (sql) => sql("select public.check_workspace_delete_now($1, 'Workspace A')", [f.a.workspaceId]), fresh()),
      ).rejects.toThrow(NO_PERMISSION);
      await expect(
        db.asUser(f.a.users[role], (sql) => sql("select public.execute_workspace_deletion($1)", [f.a.workspaceId])),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(
      db.asUser(f.b.userId, (sql) => sql("select public.cancel_workspace_deletion($1)", [f.a.workspaceId]), fresh()),
    ).rejects.toThrow(NO_PERMISSION);
    await expect(
      db.asUser(f.a.users.owner, (sql) => sql("select public.execute_workspace_deletion($1)", [f.a.workspaceId]), fresh()),
    ).rejects.toThrow(/permission denied/);
  });

  it("needs the exact name and a sign-in less than 15 minutes old", async () => {
    await expect(request(f.a.users.owner, f.a.workspaceId, "Workspace")).rejects.toThrow(/exactly as shown/);
    await expect(request(f.a.users.owner, f.a.workspaceId, "Workspace A", stale())).rejects.toThrow(/Sign in again/);
    await expect(
      db.asUser(f.a.users.owner, (sql) => sql("select public.request_workspace_deletion($1, 'Workspace A')", [f.a.workspaceId])),
    ).rejects.toThrow(/Sign in again/);
    const rows = await request(f.a.users.owner, f.a.workspaceId, "  Workspace   A ");
    const due = new Date(rows[0].due as string).getTime();
    expect(Math.round((due - Date.now()) / 86_400_000)).toBe(7);
  });

  it("makes the workspace read-only for everyone, leaves another workspace writable, and cancel restores writes", async () => {
    await request(f.a.users.owner, f.a.workspaceId, "Workspace A");
    const [t1] = f.a.taskIds;
    const entry = await insertEntry(db, {
      workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: f.a.openProjectId, taskId: t1, date: "2026-03-03",
    });

    const attempts: [string, string, unknown[]][] = [
      ["insert entry", "insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes) values ($1, $2, $3, $4, '2026-03-04', 30)", [f.a.workspaceId, f.a.members.owner, f.a.openProjectId, t1]],
      ["update entry", "update public.time_entries set minutes = 90 where id = $1 returning id", [entry]],
      ["delete entry", "delete from public.time_entries where id = $1 returning id", [entry]],
      ["insert project", "insert into public.projects (workspace_id, client_id, name, type) values ($1, $2, 'New', 'hourly')", [f.a.workspaceId, f.a.clientId]],
      ["update project", "update public.projects set name = 'Renamed' where id = $1 returning id", [f.a.openProjectId]],
      ["delete project", "delete from public.projects where id = $1 returning id", [f.a.assignedProjectId]],
      ["insert client", "insert into public.clients (workspace_id, name) values ($1, 'New client')", [f.a.workspaceId]],
      ["update client", "update public.clients set name = 'Renamed' where id = $1 returning id", [f.a.clientId]],
      ["delete client", "delete from public.clients where id = $1 returning id", [f.a.clientId]],
      ["rename workspace", "update public.workspaces set name = 'Renamed' where id = $1 returning id", [f.a.workspaceId]],
    ];
    for (const [, query, params] of attempts) {
      await expect(db.asUser(f.a.users.owner, (sql) => sql(query, params))).rejects.toThrow(READ_ONLY);
    }
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql("insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes) values ($1, $2, $3, $4, '2026-03-04', 30)", [
          f.a.workspaceId, f.a.members.member, f.a.openProjectId, t1,
        ]),
      ),
    ).rejects.toThrow(READ_ONLY);
    // Removing a person is a write too.
    await expect(
      db.asUser(f.a.users.owner, (sql) => sql("select public.remove_member($1, $2, 'keep')", [f.a.workspaceId, f.a.members.member]), fresh()),
    ).rejects.toThrow(READ_ONLY);

    // Workspace B is not affected.
    const other = await db.asUser(f.b.userId, (sql) =>
      sql("insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes) values ($1, $2, $3, $4, '2026-03-04', 30) returning id", [
        f.b.workspaceId, f.b.memberId, f.b.projectId, f.b.taskId,
      ]),
    );
    expect(other).toHaveLength(1);

    // Signing in still links memberships in a workspace scheduled for deletion.
    await db.sql("update auth.users set email_confirmed_at = now() where id = $1", [f.a.users.member]);
    await db.asUser(f.a.users.member, (sql) => sql("select public.claim_memberships()"));

    await db.asUser(f.a.users.owner, (sql) => sql("select public.cancel_workspace_deletion($1)", [f.a.workspaceId]));
    for (const [, query, params] of attempts.slice(0, 2)) {
      await db.asUser(f.a.users.owner, (sql) => sql(query, params));
    }
  });

  it("deletes every row of the workspace, closed months included, logs no names, and leaves the other workspace alone", async () => {
    await seedEveryTable(db, f);
    // The literal list matches the catalog, so a new workspace table cannot be missed.
    expect(await catalogWorkspaceTables(db)).toEqual(WORKSPACE_TABLES);

    const before = await countsFor(db, f.b.workspaceId);
    const empty = Object.entries(before).filter(([, n]) => n === 0).map(([t]) => t);
    // Each table holds a row of B, so "zero after" proves the deletion reached it.
    expect(empty).toEqual([]);
    const otherBefore = await countsFor(db, f.a.workspaceId);
    const runId = (await db.sql("select id from app.task_standardization_runs where workspace_id = $1", [f.b.workspaceId]))[0].id;

    await request(f.b.userId, f.b.workspaceId, "Workspace B");
    const counts = (await db.sql("select public.execute_workspace_deletion($1) as c", [f.b.workspaceId]))[0].c as Row;
    expect(counts.entries).toBe(2);
    expect(counts.clients).toBe(1);

    const after = await countsFor(db, f.b.workspaceId);
    expect(Object.entries(after).filter(([, n]) => n !== 0)).toEqual([]);
    const timers = await db.sql("select count(*)::int as n from app.task_standardization_timers where run_id = $1", [runId]);
    expect(timers[0].n).toBe(0);
    const prefs = await db.sql(
      "select (select count(*) from public.member_prefs where member_id = $1)::int + (select count(*) from public.member_table_prefs where member_id = $1)::int as n",
      [f.b.memberId],
    );
    expect(prefs[0].n).toBe(0);

    const log = await db.sql("select * from app.deletion_log");
    expect(log).toHaveLength(1);
    expect(log[0].kind).toBe("workspace");
    expect(log[0].workspace_slug_hash).toMatch(/^[0-9a-f]{64}$/);
    const text = JSON.stringify(log);
    for (const needle of ["Workspace B", "member@b.example.com", "B client", "B project", f.b.workspaceId]) {
      expect(text).not.toContain(needle);
    }

    // Idempotent, and workspace A is untouched.
    const again = await db.sql("select public.execute_workspace_deletion($1) as c", [f.b.workspaceId]);
    expect(again[0].c).toBeNull();
    expect(await countsFor(db, f.a.workspaceId)).toEqual(otherBefore);
    expect(await db.sql("select * from app.deletion_log")).toHaveLength(1);
  });

  it("refuses direct writes to the deletion columns by an owner or admin, also backdating", async () => {
    const writes = [
      "update public.workspaces set deletion_requested_at = now(), deletion_due_at = now() where id = $1 returning id",
      "update public.workspaces set deletion_requested_by = id where id = $1 returning id",
      "update public.workspaces set deletion_due_at = now() - interval '1 day' where id = $1 returning id",
      "update public.workspaces set deletion_requested_at = null, deletion_requested_by = null, deletion_due_at = null where id = $1 returning id",
    ];
    for (const role of ["owner", "admin"] as const) {
      // Before a request, and while one is scheduled (backdating or clearing it).
      await expect(db.asUser(f.a.users[role], (sql) => sql(writes[0], [f.a.workspaceId]), fresh())).rejects.toThrow(/only from Settings/);
      await expect(db.asUser(f.a.users[role], (sql) => sql(writes[1], [f.a.workspaceId]), fresh())).rejects.toThrow(/only from Settings/);
    }
    await request(f.a.users.owner, f.a.workspaceId, "Workspace A");
    for (const role of ["owner", "admin"] as const) {
      for (const w of writes.slice(2)) {
        await expect(db.asUser(f.a.users[role], (sql) => sql(w, [f.a.workspaceId]), fresh())).rejects.toThrow(/only from Settings|read-only/);
      }
    }
    // The secret key cannot write them directly either, and a new workspace cannot start scheduled.
    await expect(db.sql("update public.workspaces set deletion_due_at = now() - interval '1 day' where id = $1", [f.a.workspaceId])).rejects.toThrow(/only from Settings/);
    await expect(
      db.sql("insert into public.workspaces (name, slug, deletion_requested_at, deletion_due_at) values ('X', 'xx-x', now(), now())"),
    ).rejects.toThrow(/only from Settings/);
    const due = await db.sql("select deletion_due_at > now() + interval '6 days' as later from public.workspaces where id = $1", [f.a.workspaceId]);
    expect(due[0].later).toBe(true);
    // The functions still work: cancel, request again, execute.
    await db.asUser(f.a.users.owner, (sql) => sql("select public.cancel_workspace_deletion($1)", [f.a.workspaceId]));
    await request(f.a.users.owner, f.a.workspaceId, "Workspace A");
    const done = await db.sql("select public.execute_workspace_deletion($1) as c", [f.a.workspaceId]);
    expect(done[0].c).not.toBeNull();
  });

  it("lists due workspaces for the job only after the grace period", async () => {
    await request(f.a.users.owner, f.a.workspaceId, "Workspace A");
    expect(await db.sql("select * from public.due_workspace_deletions()")).toHaveLength(0);
    // As the job's own clock would see it a week later; only the deletion functions' setting allows the write.
    await db.sql(`select set_config('app.deletion_op', 'on', false); update public.workspaces set deletion_due_at = now() - interval '1 minute' where id = '${f.a.workspaceId}'; select set_config('app.deletion_op', '', false);`);
    expect((await db.sql("select * from public.due_workspace_deletions()")).map((r) => r.id)).toEqual([f.a.workspaceId]);
    await expect(db.asUser(f.a.users.owner, (sql) => sql("select * from public.due_workspace_deletions()"))).rejects.toThrow(/permission denied/);
  });

  it("puts the read-only trigger on every workspace table", async () => {
    const missing = await db.sql(`
      select c.table_name from information_schema.columns c
        join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
       where c.table_schema = 'public' and c.column_name = 'workspace_id' and tb.table_type = 'BASE TABLE'
         and not exists (
           select 1 from pg_trigger g where g.tgrelid = ('public.' || quote_ident(c.table_name))::regclass
              and g.tgname = 'block_pending_deletion')`);
    expect(missing).toEqual([]);
  });
});

describe("removing a person", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    const a = f.a;
    // The person to remove: rates, entries, personal rows, a domain join and an audit detail with their account.
    await db.sql(
      `insert into public.workspace_domains (workspace_id, domain) values ($1, 'a.example.com');
       insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
         ($1, $2, 'billable', 15000, '2026-01-01'), ($1, $2, 'cost', 6000, '2026-01-01');
       insert into public.member_prefs (member_id) values ($2);
       insert into public.member_table_prefs (member_id, table_key) values ($2, 'time');
       insert into public.calendar_connections (member_id, workspace_id, refresh_token_ciphertext, google_email) values ($2, $1, 'v1.iv.ct.tag', 'member@a.example.com');
       insert into public.calendar_events (member_id, workspace_id, calendar_id, google_event_id, title, starts_at, ends_at, organizer_email)
         values ($2, $1, 'primary', 'ev1', 'Sync', '2026-03-02T15:00:00Z', '2026-03-02T16:00:00Z', 'member@a.example.com');
       insert into public.assistant_usage (workspace_id, member_id, agent, spend_cents) values ($1, $2, 'ask', 1.5);
       insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
         values ($1, $2, 'probe', 'members', jsonb_build_object('user_id', $3::text, 'email', 'member@a.example.com', 'month', '2026-01-01'));`
        .replace(/\$1/g, `'${a.workspaceId}'`).replace(/\$2/g, `'${a.members.member}'`).replace(/\$3/g, `'${a.users.member}'`),
    );
    await db.sql("update auth.users set email_confirmed_at = now()");
    for (const date of ["2026-02-02", "2026-02-03"]) {
      await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: a.assignedProjectId, taskId: a.taskIds[0], date, minutes: 90 });
    }
    await db.sql(
      "insert into public.timers (member_id, workspace_id, project_id, task_id) values ($1, $2, $3, $4)",
      [a.members.member, a.workspaceId, a.assignedProjectId, a.taskIds[0]],
    );
  });
  afterEach(async () => {
    await db.close();
  });

  const remove = (user: string, member: string, mode: "keep" | "delete", name: string | null = null) =>
    db.asUser(user, (sql) => sql("select public.remove_member($1, $2, $3, $4) as r", [f.a.workspaceId, member, mode, name]));

  it("enforces who may remove whom", async () => {
    await expect(remove(f.a.users.member, f.a.members.manager, "keep")).rejects.toThrow(NO_PERMISSION);
    await expect(remove(f.a.users.manager, f.a.members.member, "keep")).rejects.toThrow(NO_PERMISSION);
    await expect(remove(f.a.users.admin, f.a.members.owner, "keep")).rejects.toThrow(/Only an owner can remove an owner/);
    await expect(remove(f.a.users.admin, f.a.members.member, "delete", "A member")).rejects.toThrow(/Only an owner can delete/);
    await expect(remove(f.b.userId, f.a.members.member, "keep")).rejects.toThrow(NO_PERMISSION);
    await expect(remove(f.a.users.owner, f.a.members.owner, "keep")).rejects.toThrow("Make someone else an owner first.");
    // A second owner can leave.
    await db.sql("update public.members set role = 'owner' where id = $1", [f.a.members.admin]);
    await remove(f.a.users.admin, f.a.members.admin, "keep");
  });

  it("keeps the time: anonymizes the row, deletes personal rows, keeps entries and their stored rates", async () => {
    const before = await db.sql(
      `select e.id, e.minutes, m.billable_rate_cents, c.cost_rate_cents from public.time_entries e
         join public.time_entry_money m on m.entry_id = e.id join public.time_entry_costs c on c.entry_id = e.id
        where e.member_id = $1 order by e.id`,
      [f.a.members.member],
    );
    expect(before.map((r) => [r.billable_rate_cents, r.cost_rate_cents])).toEqual([[15000, 6000], [15000, 6000]]);

    // The person leaves on their own.
    await remove(f.a.users.member, f.a.members.member, "keep");

    const after = await db.sql(
      `select e.id, e.minutes, m.billable_rate_cents, c.cost_rate_cents from public.time_entries e
         join public.time_entry_money m on m.entry_id = e.id join public.time_entry_costs c on c.entry_id = e.id
        where e.member_id = $1 order by e.id`,
      [f.a.members.member],
    );
    expect(after).toEqual(before);
    // Entries still count in the reports (hours by person).
    const report = await db.asUser(f.a.users.owner, (sql) =>
      sql("select sum(e.minutes)::int as n from public.time_entries e where e.workspace_id = $1 and e.member_id = $2", [f.a.workspaceId, f.a.members.member]),
    );
    expect(report[0].n).toBe(180);

    const row = (await db.sql("select * from public.members where id = $1", [f.a.members.member]))[0];
    expect(row.name).toBe("Removed person");
    expect(row.email).toBe(`removed-${f.a.members.member}@removed.invalid`);
    expect(row.user_id).toBeNull();
    expect(row.avatar_url).toBeNull();
    expect(row.archived_at).not.toBeNull();

    for (const t of ["member_prefs", "member_table_prefs", "timers", "calendar_connections", "calendar_events", "member_rates", "project_members", "notice_reads"]) {
      const n = await db.sql(`select count(*)::int as n from public.${t} where member_id = $1`, [f.a.members.member]);
      expect([t, n[0].n]).toEqual([t, 0]);
    }
    const usage = await db.sql("select count(*)::int as n, sum(spend_cents)::text as s from public.assistant_usage where workspace_id = $1 and member_id is null", [f.a.workspaceId]);
    expect(usage[0]).toEqual({ n: 1, s: "1.5000" });

    // Nothing of the person remains by account id or address anywhere.
    expect(await rowsMentioning(db, [f.a.users.member, "member@a.example.com"])).toEqual([]);
    const log = await db.sql("select kind, counts from app.deletion_log");
    expect(log).toEqual([{ kind: "member", counts: { mode: "keep", entries_kept: 2, entries_deleted: 0, minutes_deleted: 0 } }]);

    // Signing in again does not add them back through the workspace's domain.
    await db.asUser(f.a.users.member, (sql) => sql("select public.claim_memberships()"));
    const back = await db.sql("select count(*)::int as n from public.members where workspace_id = $1 and user_id = $2", [f.a.workspaceId, f.a.users.member]);
    expect(back[0].n).toBe(0);
  });

  it("deletes the time when an owner asks, after the name is typed, and not while an entry is in a closed month", async () => {
    await expect(remove(f.a.users.owner, f.a.members.member, "delete", "Someone")).rejects.toThrow(/exactly as shown/);
    await db.sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-02-01')", [f.a.workspaceId]);
    await expect(remove(f.a.users.owner, f.a.members.member, "delete", "A member")).rejects.toThrow(/2 of their entries are in closed months/);
    await db.sql("delete from public.month_locks where workspace_id = $1", [f.a.workspaceId]);

    const rows = await remove(f.a.users.owner, f.a.members.member, "delete", "A member");
    expect(rows[0].r).toEqual({ entries: 2, minutes: 180, mode: "delete" });
    const left = await db.sql(
      "select (select count(*) from public.time_entries where member_id = $1)::int + (select count(*) from public.time_entry_money m where not exists (select 1 from public.time_entries e where e.id = m.entry_id))::int as n",
      [f.a.members.member],
    );
    expect(left[0].n).toBe(0);
    expect(await rowsMentioning(db, [f.a.users.member, "member@a.example.com"])).toEqual([]);
  });
});

describe("deleting an account", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql("update auth.users set email_confirmed_at = now()");
  });
  afterEach(async () => {
    await db.close();
  });

  const plan = (user: string) => db.asUser(user, (sql) => sql("select public.account_deletion_plan() as p"), fresh());
  const request = (user: string, claims = fresh()) =>
    db.asUser(user, (sql) => sql("select public.request_account_deletion('Delete my account') as due"), claims);

  it("refuses the only owner of a workspace with other people", async () => {
    const p = (await plan(f.a.users.owner))[0].p as { workspaces: Row[] };
    expect(p.workspaces.map((w) => w.action)).toEqual(["blocked"]);
    await expect(request(f.a.users.owner)).rejects.toThrow(/Make someone else an owner first/);
  });

  it("needs the typed phrase and a recent sign-in", async () => {
    await expect(db.asUser(f.a.users.member, (sql) => sql("select public.request_account_deletion('delete')"), fresh())).rejects.toThrow(/delete my account/);
    await expect(request(f.a.users.member, stale())).rejects.toThrow(/Sign in again/);
  });

  it("schedules the workspace where the person is alone, cancels by signing in again, and removes everywhere else", async () => {
    // B's only person also belongs to A as a member.
    await db.sql("update public.members set role = 'owner' where id = $1", [f.b.memberId]);
    const inA = randomUUID();
    await db.sql(
      "insert into public.members (id, workspace_id, user_id, email, name, role) values ($1, $2, $3, 'member@b.example.com', 'B in A', 'member')",
      [inA, f.a.workspaceId, f.b.userId],
    );
    await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: inA, projectId: f.a.openProjectId, taskId: f.a.taskIds[0], date: "2026-03-05" });

    const p = (await plan(f.b.userId))[0].p as { workspaces: Row[] };
    expect(p.workspaces.map((w) => [w.name, w.action])).toEqual([["Workspace A", "remove"], ["Workspace B", "delete_workspace"]]);

    await request(f.b.userId);
    const ws = await db.sql("select deletion_due_at from public.workspaces where id = $1", [f.b.workspaceId]);
    expect(ws[0].deletion_due_at).not.toBeNull();
    // Another owner of B could not cancel it; the person cancels the account deletion instead.
    await db.asUser(f.b.userId, (sql) => sql("select public.cancel_account_deletion()"));
    expect((await db.sql("select deletion_due_at from public.workspaces where id = $1", [f.b.workspaceId]))[0].deletion_due_at).toBeNull();

    await request(f.b.userId);
    // The job: the workspace goes, the membership in A is anonymized, then the auth user is deleted.
    await db.sql("update app.account_deletions set due_at = now() - interval '1 minute'");
    expect((await db.sql("select * from public.due_account_deletions()")).map((r) => r.user_id)).toEqual([f.b.userId]);
    const result = (await db.sql("select public.execute_account_deletion($1) as r", [f.b.userId]))[0].r;
    expect(result).toEqual({ workspaces_deleted: 1, memberships_removed: 1 });
    await db.sql("delete from auth.users where id = $1", [f.b.userId]);

    expect((await countsFor(db, f.b.workspaceId))["public.workspaces"]).toBe(0);
    const kept = await db.sql("select count(*)::int as n from public.time_entries where member_id = $1", [inA]);
    expect(kept[0].n).toBe(1);
    expect(await rowsMentioning(db, [f.b.userId, "member@b.example.com"])).toEqual([]);
    const kinds = (await db.sql("select kind from app.deletion_log order by kind")).map((r) => r.kind);
    expect(kinds).toEqual(["account", "member", "workspace"]);
  });

  it("matches invitations by address only when the address is confirmed", async () => {
    // An unconfirmed account whose address equals an invited person's address in A.
    const stranger = randomUUID();
    await db.sql("insert into auth.users (id, email) values ($1, 'invited@a.example.com')", [stranger]);
    const invited = randomUUID();
    await db.sql(
      "insert into public.members (id, workspace_id, email, name, role) values ($1, $2, 'invited@a.example.com', 'Invited Person', 'member')",
      [invited, f.a.workspaceId],
    );
    await db.sql("insert into app.workspace_creators (email) values ('invited@a.example.com'); insert into app.install_admins (email) values ('invited@a.example.com');");
    const targets = (await db.sql("select public.account_deletion_targets($1) as t", [stranger]))[0].t as Row;
    expect(targets.member_ids).toEqual([]);
    await db.sql("select public.execute_account_deletion($1)", [stranger]);
    const row = (await db.sql("select name, email, removed_at from public.members where id = $1", [invited]))[0];
    expect(row).toEqual({ name: "Invited Person", email: "invited@a.example.com", removed_at: null });
    const lists = await db.sql(
      "select (select count(*) from app.workspace_creators where email = 'invited@a.example.com')::int as c, (select count(*) from app.install_admins where email = 'invited@a.example.com')::int as a",
    );
    expect(lists[0]).toEqual({ c: 1, a: 1 });
  });

  it("does not let a signed-in person run the job's functions", async () => {
    for (const q of [
      "select public.execute_account_deletion($1)",
      "select public.account_deletion_targets($1)",
    ]) {
      await expect(db.asUser(f.a.users.member, (sql) => sql(q, [f.a.users.member]))).rejects.toThrow(/permission denied/);
    }
  });
});

describe("installation administrators", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql("update auth.users set email_confirmed_at = now()");
    await db.sql("insert into app.install_admins (email) values ('MEMBER@b.example.com')");
  });
  afterEach(async () => {
    await db.close();
  });

  const calls = [
    "select public.install_overview()",
    "select public.install_set_creation_mode('invite')",
    "select public.install_add_creator('new@example.com')",
    "select public.install_remove_creator('new@example.com')",
    "select * from public.install_workspaces()",
    "select public.install_create_workspace('Made', 'made-one', 'owner@example.com', 'Owner Person')",
  ];

  it("refuses everyone not listed, including a workspace owner and admin", async () => {
    for (const user of [f.a.users.owner, f.a.users.admin, f.a.users.member]) {
      for (const q of calls) {
        await expect(db.asUser(user, (sql) => sql(q))).rejects.toThrow(/Only an installation administrator/);
      }
      const rows = await db.asUser(user, (sql) => sql("select public.is_install_admin() as ok"));
      expect(rows[0].ok).toBe(false);
    }
    await expect(db.asUser(f.a.users.owner, (sql) => sql("select * from app.install_admins"))).rejects.toThrow();
    await expect(db.asUser(f.a.users.owner, (sql) => sql("select public.sync_install_admins(array['member@a.example.com'])"))).rejects.toThrow(/permission denied/);
  });

  it("refuses a listed address that is not confirmed", async () => {
    await db.sql("update auth.users set email_confirmed_at = null where id = $1", [f.b.userId]);
    await expect(db.asUser(f.b.userId, (sql) => sql(calls[0]))).rejects.toThrow(/Only an installation administrator/);
  });

  it("lets a listed, confirmed address manage creation and create a workspace it does not join", async () => {
    const as = (q: string, p: unknown[] = []) => db.asUser(f.b.userId, (sql) => sql(q, p));
    await as("select public.install_set_creation_mode('invite')");
    await as("select public.install_add_creator('New@Example.com')");
    const overview = (await as("select public.install_overview() as o"))[0].o as Row;
    expect(overview).toMatchObject({ mode: "invite", creators: [{ email: "new@example.com" }] });

    const id = (await as("select public.install_create_workspace('Made', 'made-one', 'Owner@Example.com', 'Owner Person') as id"))[0].id as string;
    const members = await db.sql("select email, name, role, user_id from public.members where workspace_id = $1", [id]);
    expect(members).toEqual([{ email: "owner@example.com", name: "Owner Person", role: "owner", user_id: null }]);
    const tasks = await db.sql("select count(*)::int as n from public.tasks where workspace_id = $1", [id]);
    expect(tasks[0].n).toBeGreaterThan(10);

    const list = await as("select * from public.install_workspaces()");
    expect(Object.keys(list[0]).sort()).toEqual(["created_at", "deletion_due_at", "entries", "id", "name", "people"]);
    expect(list.map((w) => w.name)).toEqual(["Made", "Workspace A", "Workspace B"]);

    await as("select public.install_remove_creator('new@example.com')");
    const after = (await as("select public.install_overview() as o"))[0].o as Row;
    expect(after.creators).toEqual([]);
  });

  it("syncs the list from the server's variable with the secret key", async () => {
    await db.sql("set role service_role; select public.sync_install_admins(array['a@example.com', ' B@example.com ', 'not an email']); reset role;");
    const rows = await db.sql("select email from app.install_admins order by email");
    expect(rows.map((r) => r.email)).toEqual(["a@example.com", "b@example.com"]);
  });
});
