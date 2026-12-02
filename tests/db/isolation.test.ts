import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { ROLES, seedTwoWorkspaces, type Fixture } from "./fixtures";

const WORKSPACE_TABLES = [
  "workspace_domains",
  "members",
  "clients",
  "projects",
  "project_rates",
  "tasks",
  "project_tasks",
  "project_members",
  "project_member_rates",
  "member_rates",
  "retainer_terms",
  "time_entries",
  "time_entry_money",
  "time_entry_costs",
  "timers",
  "month_locks",
  "project_billings",
  "audit_log",
  "calendar_connections",
  "calendar_events",
  "calendar_rules",
  "api_ids",
];

describe("workspace isolation", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it("seeds a row for B in every workspace table", async () => {
    for (const table of WORKSPACE_TABLES) {
      const rows = await db.sql(
        `select count(*)::int as n from public.${table} where workspace_id = $1`,
        [f.b.workspaceId],
      );
      expect(rows[0].n, table).toBeGreaterThan(0);
    }
  });

  it.each(ROLES)("an A %s selects zero rows from each B table", async (role) => {
    await db.asUser(f.a.users[role], async (sql) => {
      const ws = await sql(
        "select count(*)::int as n from public.workspaces where id = $1",
        [f.b.workspaceId],
      );
      expect(ws[0].n).toBe(0);
      for (const table of WORKSPACE_TABLES) {
        const rows = await sql(
          `select count(*)::int as n from public.${table} where workspace_id = $1`,
          [f.b.workspaceId],
        );
        expect(rows[0].n, table).toBe(0);
      }
    });
  });

  it("refuses an insert into A's clients with B's workspace_id", async () => {
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql("insert into public.clients (workspace_id, name) values ($1, 'x')", [
          f.b.workspaceId,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("refuses an A entry that points at B's project", async () => {
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql(
          `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes)
           values ($1, $2, $3, $4, '2026-03-02', 30)`,
          [f.a.workspaceId, f.a.members.owner, f.b.projectId, f.a.taskIds[0]],
        ),
      ),
    ).rejects.toThrow();
  });

  it("refuses moving an A row into B by updating workspace_id", async () => {
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql("update public.clients set workspace_id = $1 where id = $2", [
          f.b.workspaceId,
          f.a.clientId,
        ]),
      ),
    ).rejects.toThrow(/row-level security|cannot move to another workspace/);
  });

  it("enables row-level security on every public table", async () => {
    const rows = await db.sql(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
    );
    expect(rows).toEqual([]);
  });

  it("grants anon nothing on public tables", async () => {
    const rows = await db.sql(
      `select table_name, privilege_type from information_schema.role_table_grants
       where grantee = 'anon' and table_schema = 'public'`,
    );
    expect(rows).toEqual([]);
  });
});
