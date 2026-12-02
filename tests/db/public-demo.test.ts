// The public demo (migration 0057): a workspace of sample data that the server reads with its
// owner's sign-in (the demo identity) and that nobody changes with a person's session. These tests
// run every write path we can name as the demo identity, check that it reads nothing outside the
// demo, and check that other workspaces behave as before.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type Row, type TestDb } from "./harness";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";

const READ_ONLY = /The demo is read-only/;

class Rollback extends Error {}

describe("public demo", () => {
  let db: TestDb;
  let f: Fixture;
  const admin = randomUUID();
  const demo = () => f.a.users.owner;

  /** Runs fn as user in a transaction that always rolls back; returns its result or its error. */
  const attempt = async (user: string, query: string, params: unknown[] = []): Promise<{ rows: Row[] } | { error: string }> => {
    let rows: Row[] = [];
    try {
      await db.asUser(user, async (sql) => {
        rows = await sql(query, params);
        throw new Rollback();
      });
    } catch (error) {
      if (error instanceof Rollback) return { rows };
      return { error: (error as Error).message };
    }
    return { rows };
  };

  const setDemo = (ws: string, enabled: boolean) =>
    db.asUser(admin, (sql) => sql("select public.install_set_public_demo($1, $2)", [ws, enabled]));

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(`
      insert into auth.users (id, email, email_confirmed_at) values ('${admin}', 'admin@install.example.com', now());
      insert into app.install_admins (email) values ('admin@install.example.com');
      update auth.users set email_confirmed_at = now();
      insert into public.api_tokens (workspace_id, name, token_hash, created_by)
        values ('${f.a.workspaceId}', 'Old token', repeat('a', 64), '${f.a.members.owner}');
    `);
    // The notice the demo shows, with its read row.
    await db.sql(`
      insert into public.notices (id, workspace_id, kind, milestone, project_id, due_on, title, body)
        values ('11111111-1111-4111-8111-111111111111', '${f.a.workspaceId}', 'project_budget_80', 80, '${f.a.openProjectId}', '2026-03-01', 'Budget', '');
      insert into public.notice_reads (notice_id, member_id, workspace_id)
        values ('11111111-1111-4111-8111-111111111111', '${f.a.members.owner}', '${f.a.workspaceId}');
    `);
  });
  afterAll(async () => {
    await db.close();
  });

  describe("the flag", () => {
    it("is off everywhere by default and nobody but an installation administrator can set it", async () => {
      expect(await db.sql("select count(*)::int as n from public.workspaces where public_demo")).toEqual([{ n: 0 }]);
      const direct = await attempt(f.a.users.owner, "update public.workspaces set public_demo = true where id = $1 returning id", [f.a.workspaceId]);
      expect("error" in direct ? direct.error : "updated").toMatch(/Only an installation administrator/);
      const viaFunction = await attempt(f.a.users.owner, "select public.install_set_public_demo($1, true)", [f.a.workspaceId]);
      expect("error" in viaFunction ? viaFunction.error : "set").toMatch(/Only an installation administrator/);
      await expect(db.asService((sql) => sql("update public.workspaces set public_demo = true where id = $1", [f.a.workspaceId]))).rejects.toThrow(
        /Only an installation administrator/,
      );
    });

    it("refuses a workspace where anyone who can sign in has a real address", async () => {
      await db.sql(`update auth.users set email = 'person@agency.test' where id = '${f.a.users.admin}'`);
      await expect(setDemo(f.a.workspaceId, true)).rejects.toThrow(/Only a workspace of sample data/);
      await db.sql(`update auth.users set email = 'admin@a.example.com' where id = '${f.a.users.admin}'`);
      // A workspace without an owner linked to a sign-in has no demo identity.
      await expect(setDemo(f.b.workspaceId, true)).rejects.toThrow(/needs an owner/);
    });

    it("turns on for one workspace, revokes its API tokens and names it to anyone", async () => {
      await setDemo(f.a.workspaceId, true);
      const ws = await db.sql("select public_demo from public.workspaces where id = $1", [f.a.workspaceId]);
      expect(ws[0].public_demo).toBe(true);
      const tokens = await db.sql("select revoked_at from public.api_tokens where workspace_id = $1", [f.a.workspaceId]);
      expect(tokens.every((t) => t.revoked_at !== null)).toBe(true);
      const slug = await db.sql("set local role anon; select public.public_demo_slug() as slug; ");
      expect(slug[0].slug).toBe("a");
      await db.sql("reset role");
      await expect(db.asUser(f.b.userId, (sql) => sql("select * from public.public_demo_identity()"))).rejects.toThrow(/permission denied/);
      const identity = await db.asService((sql) => sql("select * from public.public_demo_identity()"));
      expect(identity[0].user_id).toBe(f.a.users.owner);
    });
  });

  describe("the demo identity", () => {
    beforeAll(async () => {
      await setDemo(f.a.workspaceId, true);
    });

    it("reads the demo workspace as an owner, cost included", async () => {
      await db.sql(`
        insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
          values ('${f.a.workspaceId}', '${f.a.members.member}', 'cost', 5000, '2026-01-01')
        on conflict do nothing`);
      const out = await attempt(demo(), "select count(*)::int as n from public.member_rates where workspace_id = $1 and kind = 'cost'", [f.a.workspaceId]);
      expect("rows" in out && out.rows[0].n).toBeGreaterThan(0);
    });

    it("reads nothing in any other workspace", async () => {
      const tables = await db.sql(`
        select c.table_name as t from information_schema.columns c
          join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
         where c.table_schema = 'public' and c.column_name = 'workspace_id' and tb.table_type = 'BASE TABLE'
         order by 1`);
      expect(tables.length).toBeGreaterThan(30);
      for (const { t } of tables) {
        const out = await attempt(demo(), `select count(*)::int as n from public.${t} where workspace_id = $1`, [f.b.workspaceId]);
        // A table the API role may not read at all is refused; any other returns no row of B.
        if ("rows" in out) expect(out.rows[0].n, String(t)).toBe(0);
        else expect(out.error, String(t)).toMatch(/permission denied/);
      }
      const ws = await attempt(demo(), "select count(*)::int as n from public.workspaces where id = $1", [f.b.workspaceId]);
      expect("rows" in ws && ws.rows[0].n).toBe(0);
    });

    it("changes no row of any workspace table, as any role in the demo", async () => {
      const tables = await db.sql(`
        select c.table_name as t from information_schema.columns c
          join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
         where c.table_schema = 'public' and c.column_name = 'workspace_id' and tb.table_type = 'BASE TABLE'
         order by 1`);
      for (const role of ["owner", "admin", "manager", "member"] as const) {
        for (const { t } of tables) {
          for (const query of [
            `with u as (update public.${t} set workspace_id = workspace_id where workspace_id = $1 returning 1) select count(*)::int as n from u`,
            `with d as (delete from public.${t} where workspace_id = $1 returning 1) select count(*)::int as n from d`,
          ]) {
            const out = await attempt(f.a.users[role], query, [f.a.workspaceId]);
            if ("rows" in out) expect(out.rows[0].n, `${role} ${query}`).toBe(0);
            else expect(out.error, `${role} ${query}`).toMatch(/read-only|permission denied|row-level security/);
          }
        }
      }
    });

    it("refuses every named write path", async () => {
      const a = f.a;
      const ws = a.workspaceId;
      const [task] = a.taskIds;
      const paths: [string, string, unknown[]][] = [
        ["entry", "insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes) values ($1, $2, $3, $4, '2026-03-02', 60) returning id", [ws, a.members.owner, a.openProjectId, task]],
        ["timer", "insert into public.timers (member_id, workspace_id, project_id, task_id, started_at) values ($2, $1, $3, $4, now()) returning member_id", [ws, a.members.owner, a.openProjectId, task]],
        ["project", "insert into public.projects (workspace_id, client_id, name, type) values ($1, $2, 'New', 'hourly') returning id", [ws, a.clientId]],
        ["project change", "update public.projects set name = 'Changed' where id = $1 returning id", [a.openProjectId]],
        ["project delete", "delete from public.projects where id = $1 returning id", [a.openProjectId]],
        ["client", "insert into public.clients (workspace_id, name) values ($1, 'New client') returning id", [ws]],
        ["client logo", "update public.clients set logo_path = 'x/y.png' where id = $1 returning id", [a.clientId]],
        ["task", "insert into public.tasks (workspace_id, name) values ($1, 'New task') returning id", [ws]],
        ["task group", "insert into public.task_groups (workspace_id, name) values ($1, 'New group') returning id", [ws]],
        ["team", "insert into public.teams (workspace_id, name) values ($1, 'New team') returning id", [ws]],
        ["project group", "insert into public.project_groups (workspace_id, name) values ($1, 'New group') returning id", [ws]],
        ["rate", "insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'billable', 1, '2026-02-01') returning id", [ws, a.members.member]],
        ["project rate", "insert into public.project_rates (project_id, workspace_id, rate_cents) values ($2, $1, 100) returning project_id", [ws, a.openProjectId]],
        ["terms", "insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes) values ($1, $2, '2026-02-01', 60) returning id", [ws, a.assignedProjectId]],
        ["budget", "select public.set_project_budget($1, 6000, 'set', 100000, null, null, 'note')", [a.openProjectId]],
        ["billing", "insert into public.project_billings (workspace_id, project_id, month, amount_cents) values ($1, $2, '2026-02-01', 100) returning project_id", [ws, a.openProjectId]],
        ["settings", "update public.workspaces set name = 'Changed' where id = $1 returning id", [ws]],
        ["workspace logo", "update public.workspaces set logo_path = 'x/y.png' where id = $1 returning id", [ws]],
        ["month lock", "insert into public.month_locks (workspace_id, month, locked_by, locked_at) values ($1, '2026-01-01', $2, now()) returning month", [ws, a.members.owner]],
        ["notice read", "update public.notice_reads set read_at = now() where member_id = $1 returning notice_id", [a.members.owner]],
        ["invitation", "insert into public.members (workspace_id, email, name, role) values ($1, 'new@a.example.com', 'New', 'member') returning id", [ws]],
        ["role change", "update public.members set role = 'admin' where id = $1 returning id", [a.members.member]],
        ["domain", "select public.add_workspace_domain($1)", [ws]],
        ["api token", "insert into public.api_tokens (workspace_id, name, token_hash, created_by) values ($1, 'T', repeat('b', 64), $2) returning id", [ws, a.members.owner]],
        // The API role has no insert on calendar connections or assistant usage (server code writes them
        // with the secret key, which is refused below).
        ["calendar", "insert into public.calendar_connections (member_id, workspace_id, refresh_token_ciphertext) values ($2, $1, 'v1.iv.ct.tag') returning member_id", [ws, a.members.owner]],
        ["calendar rule", "insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value, project_id, task_id) values ($2, $1, 'title', 'x', $3, $4) returning id", [ws, a.members.owner, a.openProjectId, task]],
        ["ai usage", "insert into public.usage_entries (workspace_id, project_id, task_id, entry_date, model) values ($1, $2, $3, '2026-03-02', 'model-x') returning id", [ws, a.openProjectId, task]],
        ["assistant spend", "insert into public.assistant_usage (workspace_id, member_id, agent) values ($1, $2, 'request') returning id", [ws, a.members.owner]],
        ["preferences", "insert into public.member_prefs (member_id) values ($1) returning member_id", [a.members.owner]],
        ["column widths", "insert into public.member_table_prefs (member_id, table_key) values ($1, 'time') returning member_id", [a.members.owner]],
        ["workspace deletion", "select public.request_workspace_deletion($1, 'Workspace A')", [ws]],
        // As the demo's member-role person, whom no owner rule stops first.
        ["account deletion", "select public.request_account_deletion('delete my account')", []],
        ["workspace creation", "select public.create_workspace('Another', 'another-ws')", []],
      ];
      const recent = { amr: [{ method: "oauth", timestamp: Math.floor(Date.now() / 1000) }] };
      for (const [name, query, params] of paths) {
        let message = "";
        try {
          await db.asUser(
            name === "account deletion" ? a.users.member : demo(),
            async (sql) => {
              const rows = await sql(query, params);
              message = `changed: ${JSON.stringify(rows)}`;
              throw new Rollback();
            },
            recent,
          );
        } catch (error) {
          if (!(error instanceof Rollback)) message = (error as Error).message;
        }
        expect(message, name).toMatch(name === "calendar" || name === "assistant spend" ? /read-only|permission denied/ : READ_ONLY);
      }
      // A domain join into B that the demo identity would otherwise get.
      await db.sql(`insert into public.workspace_domains (workspace_id, domain) values ('${f.b.workspaceId}', 'a.example.com')`);
      const claim = await attempt(demo(), "select public.claim_memberships()");
      expect("error" in claim ? claim.error : "joined").toMatch(READ_ONLY);
      // Nothing was added to B by the domain.
      const joined = await db.sql("select count(*)::int as n from public.members where workspace_id = $1 and user_id = $2", [f.b.workspaceId, demo()]);
      expect(joined[0].n).toBe(0);
    });

    it("leaves the notice unemailed", async () => {
      const rows = await db.sql("select email_status from public.notice_reads where workspace_id = $1", [f.a.workspaceId]);
      // Existing rows are untouched until they change; a new row is skipped.
      await db.asService((sql) =>
        sql(`insert into public.notice_reads (notice_id, member_id, workspace_id, email_status) values ('11111111-1111-4111-8111-111111111111', $1, $2, 'pending')`, [f.a.members.admin, f.a.workspaceId]),
      );
      const added = await db.sql("select email_status from public.notice_reads where member_id = $1", [f.a.members.admin]);
      expect(added[0].email_status).toBe("skipped");
      expect(rows.length).toBe(1);
    });
  });

  describe("everyone else", () => {
    beforeAll(async () => {
      await setDemo(f.a.workspaceId, true);
    });

    it("a person of another workspace writes there as before", async () => {
      const out = await attempt(f.b.userId, "update public.time_entries set note = 'Changed' where id = $1 returning id", [f.b.entryId]);
      expect("rows" in out && out.rows.length).toBe(1);
    });

    it("an installation administrator reads and writes nothing in the demo", async () => {
      const read = await attempt(admin, "select count(*)::int as n from public.time_entries where workspace_id = $1", [f.a.workspaceId]);
      expect("rows" in read && read.rows[0].n).toBe(0);
      const write = await attempt(admin, "update public.workspaces set name = 'x' where id = $1 returning id", [f.a.workspaceId]);
      expect("rows" in write ? write.rows.length : write.error).toBe(0);
    });

    it("cost and fee visibility per role is unchanged in a workspace without the flag", async () => {
      await db.sql(`
        insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
          values ('${f.b.workspaceId}', '${f.b.memberId}', 'cost', 4000, '2026-02-01')`);
      const asMember = await attempt(f.b.userId, "select count(*)::int as n from public.member_rates where workspace_id = $1 and kind = 'cost'", [f.b.workspaceId]);
      expect("rows" in asMember && asMember.rows[0].n).toBe(0);
      const costs = await attempt(f.b.userId, "select count(*)::int as n from public.time_entry_costs where workspace_id = $1", [f.b.workspaceId]);
      expect("rows" in costs ? costs.rows[0].n : 0).toBe(0);
    });

    it("the server (secret key) refreshes the demo, but spends nothing in it", async () => {
      await db.asService((sql) => sql("update public.clients set name = 'Refreshed' where id = $1", [f.a.clientId]));
      for (const query of [
        "insert into public.assistant_usage (workspace_id, member_id, agent) values ($1, $2, 'request')",
        "insert into public.invitation_sends (workspace_id, member_id, email, status, idempotency_key) values ($1, $2, 'x@a.example.com', 'sending', 'k')",
        "insert into public.api_tokens (workspace_id, name, token_hash, created_by) values ($1, 'T', repeat('c', 64), $2)",
        "insert into public.calendar_connections (member_id, workspace_id, refresh_token_ciphertext) values ($2, $1, 'v1.iv.ct.tag')",
      ]) {
        await expect(db.asService((sql) => sql(query, [f.a.workspaceId, f.a.members.owner])), query).rejects.toThrow(READ_ONLY);
      }
    });

    it("turning it off gives the workspace back to its people", async () => {
      await setDemo(f.a.workspaceId, false);
      const out = await attempt(f.a.users.owner, "update public.clients set name = 'Mine again' where id = $1 returning id", [f.a.clientId]);
      expect("rows" in out && out.rows.length).toBe(1);
      expect(await db.sql("select public.public_demo_slug() as slug")).toEqual([{ slug: null }]);
    });
  });
});
