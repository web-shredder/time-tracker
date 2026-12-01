// Calendar data is personal: a person reads only their own connection status, cached events and
// remembered assignments. Owners, admins and managers of the same workspace read nothing of it,
// another workspace reads nothing, and the token columns are not readable through the API role
// at all, not even by the person.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { ROLES, seedTwoWorkspaces, type Fixture } from "./fixtures";

describe("calendar tables", () => {
  let db: TestDb;
  let f: Fixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    const ws = f.a.workspaceId;
    const me = f.a.members.member;
    await db.sql(
      `insert into public.calendar_connections (member_id, workspace_id, google_email, refresh_token_ciphertext, access_token_ciphertext)
         values ($1, $2, 'member@a.example.com', 'v1.iv.ct.tag', 'v1.iv.ct.tag')`,
      [me, ws],
    );
    await db.sql(
      `insert into public.calendar_events (member_id, workspace_id, calendar_id, google_event_id, title, starts_at, ends_at)
         values ($1, $2, 'primary', 'ev1', 'Example Client A weekly sync', '2026-11-30T16:00:00Z', '2026-11-30T16:30:00Z'),
                ($1, $2, 'primary', 'ev2', 'Example Client A weekly sync', '2026-12-07T16:00:00Z', '2026-12-07T16:30:00Z')`,
      [me, ws],
    );
    await db.sql(
      `insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value, project_id, task_id)
         values ($1, $2, 'title', 'example client a weekly sync', $3, $4)`,
      [me, ws, f.a.assignedProjectId, f.a.taskIds[0]],
    );
  });
  afterAll(async () => {
    await db.close();
  });

  const STATUS = "member_id, google_email, needs_reconnect, calendar_ids";

  it("lets the person read their own connection status, events and rules", async () => {
    await db.asUser(f.a.users.member, async (sql) => {
      expect(await sql(`select ${STATUS} from public.calendar_connections`)).toEqual([
        { member_id: f.a.members.member, google_email: "member@a.example.com", needs_reconnect: false, calendar_ids: ["primary"] },
      ]);
      expect(await sql("select google_event_id from public.calendar_events order by 1")).toEqual([{ google_event_id: "ev1" }, { google_event_id: "ev2" }]);
      expect(await sql("select match_value from public.calendar_rules")).toEqual([{ match_value: "example client a weekly sync" }]);
    });
  });

  it("refuses the token columns to everyone on the API role, the person included", async () => {
    for (const column of ["refresh_token_ciphertext", "access_token_ciphertext", "sync_state", "access_token_expires_at"]) {
      await expect(db.asUser(f.a.users.member, (sql) => sql(`select ${column} from public.calendar_connections`))).rejects.toThrow(/permission denied/);
    }
    await expect(db.asUser(f.a.users.member, (sql) => sql("select * from public.calendar_connections"))).rejects.toThrow(/permission denied/);
    await expect(db.asUser(f.a.users.owner, (sql) => sql("select * from public.calendar_connections"))).rejects.toThrow(/permission denied/);
  });

  it.each(["owner", "admin", "manager"] as const)("shows an A %s none of another person's calendar data", async (role) => {
    await db.asUser(f.a.users[role], async (sql) => {
      expect(await sql(`select ${STATUS} from public.calendar_connections`)).toEqual([]);
      expect(await sql("select * from public.calendar_events")).toEqual([]);
      expect(await sql("select * from public.calendar_rules")).toEqual([]);
    });
  });

  it("shows another workspace none of it", async () => {
    await db.asUser(f.b.userId, async (sql) => {
      const ws = [f.a.workspaceId];
      expect(await sql(`select ${STATUS} from public.calendar_connections where workspace_id = $1`, ws)).toEqual([]);
      expect(await sql("select * from public.calendar_events where workspace_id = $1", ws)).toEqual([]);
      expect(await sql("select * from public.calendar_rules where workspace_id = $1", ws)).toEqual([]);
    });
  });

  it("refuses anonymous reads", async () => {
    for (const table of ["calendar_connections", "calendar_events", "calendar_rules"]) {
      await expect(db.sql(`set role anon; select count(*) from public.${table}`)).rejects.toThrow(/permission denied/);
      await db.sql("reset role");
    }
  });

  it("lets only server code write connections and events", async () => {
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.calendar_connections (member_id, workspace_id, refresh_token_ciphertext) values ($1, $2, 'x')`,
          [f.a.members.member, f.a.workspaceId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.calendar_events (member_id, workspace_id, calendar_id, google_event_id, title, starts_at, ends_at)
             values ($1, $2, 'primary', 'x', 'x', now(), now() + interval '1 hour')`,
          [f.a.members.member, f.a.workspaceId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.asUser(f.a.users.member, (sql) => sql("update public.calendar_events set title = 'changed'")),
    ).rejects.toThrow(/permission denied/);
  });

  it("lets the person dismiss their own event and no one else's", async () => {
    const mine = await db.asUser(f.a.users.member, (sql) =>
      sql("update public.calendar_events set dismissed_at = now() where google_event_id = 'ev2' returning google_event_id"),
    );
    expect(mine).toEqual([{ google_event_id: "ev2" }]);
    const owners = await db.asUser(f.a.users.owner, (sql) =>
      sql("update public.calendar_events set dismissed_at = now() where google_event_id = 'ev1' returning 1"),
    );
    expect(owners).toEqual([]);
    await db.sql("update public.calendar_events set dismissed_at = null");
  });

  it("refuses a rule for another person, and a rule on another workspace's project", async () => {
    await expect(
      db.asUser(f.a.users.owner, (sql) =>
        sql(
          `insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value, project_id, task_id)
             values ($1, $2, 'title', 'x', $3, $4)`,
          [f.a.members.member, f.a.workspaceId, f.a.openProjectId, f.a.taskIds[0]],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value, project_id, task_id)
             values ($1, $2, 'title', 'y', $3, $4)`,
          [f.a.members.member, f.a.workspaceId, f.b.projectId, f.b.taskId],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
    const changed = await db.asUser(f.a.users.admin, (sql) => sql("delete from public.calendar_rules returning 1"));
    expect(changed).toEqual([]);
  });

  it("needs a project and task on a rule unless it hides the name", async () => {
    await db.asUser(f.a.users.member, (sql) =>
      sql(
        `insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value, hidden) values ($1, $2, 'title', 'example lunch', true)`,
        [f.a.members.member, f.a.workspaceId],
      ),
    );
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql(`insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value) values ($1, $2, 'title', 'example other')`, [
          f.a.members.member,
          f.a.workspaceId,
        ]),
      ),
    ).rejects.toThrow(/check/);
  });

  it("keeps a rule when its project is archived, so the app can ignore it and ask again", async () => {
    await db.sql("update public.projects set archived_at = now() where id = $1", [f.a.assignedProjectId]);
    const rows = await db.asUser(f.a.users.member, (sql) => sql("select project_id from public.calendar_rules where match_kind = 'title' and not hidden"));
    expect(rows).toEqual([{ project_id: f.a.assignedProjectId }]);
    // The entry rules still refuse new time on the archived project.
    await expect(
      db.asUser(f.a.users.member, (sql) =>
        sql(
          `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, source, calendar_id, calendar_event_id)
             values ($1, $2, $3, $4, '2099-01-05', 30, 'x', 'calendar', 'primary', 'ev1')`,
          [f.a.workspaceId, f.a.members.member, f.a.assignedProjectId, f.a.taskIds[0]],
        ),
      ),
    ).rejects.toThrow(/project_archived/);
    await db.sql("update public.projects set archived_at = null where id = $1", [f.a.assignedProjectId]);
  });

  it("links an entry to one event once, and frees the event when the entry is deleted", async () => {
    const insert = (sql: (q: string, p?: unknown[]) => Promise<unknown[]>) =>
      sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, source, calendar_id, calendar_event_id, calendar_starts_at, calendar_ends_at)
           values ($1, $2, $3, $4, '2026-11-30', 30, 'Example Client A weekly sync', 'calendar', 'primary', 'ev1', '2026-11-30T16:00:00Z', '2026-11-30T16:30:00Z') returning id`,
        [f.a.workspaceId, f.a.members.member, f.a.openProjectId, f.a.taskIds[0]],
      );
    const [row] = (await db.asUser(f.a.users.member, insert)) as { id: string }[];
    await expect(db.asUser(f.a.users.member, insert)).rejects.toThrow(/duplicate key/);
    await db.asUser(f.a.users.member, (sql) => sql("delete from public.time_entries where id = $1", [row.id]));
    expect(await db.asUser(f.a.users.member, insert)).toHaveLength(1);
  });

  it("needs both the calendar and the event id on a link", async () => {
    await expect(
      db.sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, calendar_event_id)
           values ($1, $2, $3, $4, '2026-11-30', 30, 'x', 'ev9')`,
        [f.a.workspaceId, f.a.members.member, f.a.openProjectId, f.a.taskIds[0]],
      ),
    ).rejects.toThrow(/time_entries_calendar_link/);
  });

  it("removes a person's calendar data with their membership", async () => {
    const cascade = await db.sql(
      `select count(*)::int as n from information_schema.referential_constraints rc
         join information_schema.table_constraints tc on tc.constraint_name = rc.constraint_name
        where tc.table_name in ('calendar_connections', 'calendar_events', 'calendar_rules') and rc.delete_rule = 'CASCADE'`,
    );
    expect(cascade[0].n).toBeGreaterThanOrEqual(6);
    expect(ROLES).toContain("member");
  });
});
