// Project budgets (migration 0049): the source of an hours budget, the budget change history and
// its policies, the standard hourly rate for estimates, the Projects report function's roles
// (cost for an owner only, a member gets nothing) and the budget and end date notices.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { insertEntry, seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

const REFUSED = /row-level security|permission denied/;

describe("project budgets", () => {
  let db: TestDb;
  let f: Fixture;
  /** A's fixed-fee project, managed by the manager, with the member assigned. */
  let fixed: string;
  /** A's hourly project, open to all, with no manager. */
  let hourly: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    fixed = f.a.assignedProjectId;
    hourly = f.a.openProjectId;
    const a = f.a;
    await db.sql(`update public.projects set type = 'fixed_fee' where id = '${fixed}'`);
    await db.sql(
      `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
       select $1, m.id, k.kind::public.rate_kind, k.cents, '2026-01-01'
       from public.members m cross join (values ('billable', 15000), ('cost', 6000)) k(kind, cents)
       where m.workspace_id = $1`,
      [a.workspaceId],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const as = <T>(role: Role, fn: (sql: (q: string, p?: unknown[]) => Promise<Row[]>) => Promise<T>) => db.asUser(f.a.users[role], fn);
  const changes = (project: string) =>
    db.sql(`select budget_minutes, budget_minutes_source, budget_cents, ends_on::text, note, changed_by from public.project_budget_changes where project_id = $1 order by changed_at, id`, [project]);

  describe("budget source and history", () => {
    it("marks a budget without a source as set, clears the source with the budget, and refuses a mismatch", async () => {
      await db.sql(`update public.projects set budget_minutes = 4800 where id = '${fixed}'`);
      expect((await db.sql(`select budget_minutes_source from public.projects where id = '${fixed}'`))[0].budget_minutes_source).toBe("set");
      await db.sql(`update public.projects set budget_minutes_source = 'estimated' where id = '${fixed}'`);
      await db.sql(`update public.projects set budget_minutes = null where id = '${fixed}'`);
      expect((await db.sql(`select budget_minutes_source from public.projects where id = '${fixed}'`))[0].budget_minutes_source).toBeNull();
      await expect(db.sql(`update public.projects set budget_minutes = 60, budget_minutes_source = 'guess' where id = '${fixed}'`)).rejects.toThrow(/check/);
    });

    it("writes a history row for each change of a budget field, with the person and the note, and none for other changes", async () => {
      await as("manager", (sql) =>
        sql(`select public.set_project_budget($1, 4800, 'estimated', 1200000, '2026-10-01', '2026-12-31', 'From the signed estimate') as ok`, [fixed]),
      );
      await as("manager", (sql) => sql(`select public.set_project_budget($1, 6600, 'set', 1200000, '2026-10-01', '2027-01-15', 'Scope added') as ok`, [fixed]));
      await db.sql(`update public.projects set name = 'Renamed' where id = '${fixed}'`);
      const rows = await changes(fixed);
      expect(rows.map((r) => [r.budget_minutes, r.budget_minutes_source, r.ends_on, r.note])).toEqual([
        [4800, "estimated", "2026-12-31", "From the signed estimate"],
        [6600, "set", "2027-01-15", "Scope added"],
      ]);
      expect(rows.every((r) => r.changed_by === f.a.members.manager)).toBe(true);
      // A direct write keeps no note, and the note does not leak into the next statement.
      await db.sql(`update public.projects set budget_cents = 1300000 where id = '${fixed}'`);
      expect((await changes(fixed)).at(-1)).toMatchObject({ budget_cents: 1300000, note: "", changed_by: null });
    });

    it("records a new project created with a budget", async () => {
      const rows = await db.sql(
        `insert into public.projects (workspace_id, client_id, name, type, budget_minutes, ends_on) values ($1, $2, 'Launch', 'hourly', 600, '2026-12-31') returning id`,
        [f.a.workspaceId, f.a.clientId],
      );
      expect(await changes(rows[0].id as string)).toEqual([
        { budget_minutes: 600, budget_minutes_source: "set", budget_cents: null, ends_on: "2026-12-31", note: "", changed_by: null },
      ]);
    });

    it("lets an owner, an admin and the managing manager set a budget, and nobody else", async () => {
      const set = (role: Role, project: string) =>
        as(role, (sql) => sql(`select public.set_project_budget($1, 600, null, null, null, null) as ok`, [project]));
      expect((await set("owner", fixed))[0].ok).toBe(true);
      expect((await set("admin", hourly))[0].ok).toBe(true);
      expect((await set("manager", fixed))[0].ok).toBe(true);
      // The manager does not manage the hourly project; the member manages nothing.
      expect((await set("manager", hourly))[0].ok).toBe(false);
      expect((await set("member", fixed))[0].ok).toBe(false);
      await db.sql(`update public.projects set type = 'retainer', budget_minutes = null where id = '${hourly}'`);
      await expect(set("owner", hourly)).rejects.toThrow(/Only fixed-fee and hourly projects/);
    });

    it("shows the history to owner, admin and a managing manager, never to a member, and takes no direct writes", async () => {
      await db.sql(`update public.projects set budget_minutes = 600 where id in ('${fixed}', '${hourly}')`);
      const seen = (role: Role) => as(role, (sql) => sql(`select project_id from public.project_budget_changes order by project_id`));
      expect(await seen("owner")).toHaveLength(2);
      expect(await seen("admin")).toHaveLength(2);
      expect((await seen("manager")).map((r) => r.project_id)).toEqual([fixed]);
      expect(await seen("member")).toEqual([]);
      await expect(
        as("owner", (sql) => sql(`insert into public.project_budget_changes (workspace_id, project_id, note) values ($1, $2, 'x')`, [f.a.workspaceId, fixed])),
      ).rejects.toThrow(REFUSED);
      await expect(as("owner", (sql) => sql(`update public.project_budget_changes set note = 'x' returning id`))).rejects.toThrow(REFUSED);
    });

    it("keeps workspaces apart and rows in their workspace", async () => {
      await db.sql(`update public.projects set type = 'hourly', budget_minutes = 600 where id = '${f.b.projectId}'`);
      expect(await as("owner", (sql) => sql(`select 1 from public.project_budget_changes where workspace_id = $1`, [f.b.workspaceId]))).toEqual([]);
      expect((await as("owner", (sql) => sql(`select public.set_project_budget($1, 60, null, null, null, null) as ok`, [f.b.projectId])))[0].ok).toBe(false);
      await expect(db.sql(`update public.project_budget_changes set workspace_id = $1 where project_id = $2`, [f.a.workspaceId, f.b.projectId])).rejects.toThrow(
        /cannot move to another workspace/,
      );
    });
  });

  describe("standard hourly rate for estimates", () => {
    it("is written by owner and admin, read by managers, and hidden from members", async () => {
      await as("admin", (sql) => sql(`insert into public.workspace_rate_settings (workspace_id, estimate_rate_cents) values ($1, 15000)`, [f.a.workspaceId]));
      await as("owner", (sql) => sql(`update public.workspace_rate_settings set estimate_rate_cents = 16000 where workspace_id = $1`, [f.a.workspaceId]));
      expect(await as("manager", (sql) => sql(`select estimate_rate_cents from public.workspace_rate_settings`))).toEqual([{ estimate_rate_cents: 16000 }]);
      expect(await as("member", (sql) => sql(`select estimate_rate_cents from public.workspace_rate_settings`))).toEqual([]);
      expect(await as("manager", (sql) => sql(`update public.workspace_rate_settings set estimate_rate_cents = 1 returning 1`))).toEqual([]);
      await expect(
        db.asUser(f.b.userId, (sql) => sql(`insert into public.workspace_rate_settings (workspace_id, estimate_rate_cents) values ($1, 1)`, [f.a.workspaceId])),
      ).rejects.toThrow(REFUSED);
    });
  });

  describe("report_project_budgets", () => {
    beforeEach(async () => {
      const a = f.a;
      await db.sql(`update public.projects set budget_minutes = 600, budget_cents = 300000, starts_on = '2026-10-01', ends_on = '2026-12-31' where id = '${fixed}'`);
      await db.sql(`update public.projects set budget_minutes = 1200, budget_cents = 500000 where id = '${hourly}'`);
      const [billable] = a.taskIds;
      await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: fixed, taskId: billable, date: "2026-10-05", minutes: 300 });
      await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.manager, projectId: fixed, taskId: billable, date: "2026-11-02", minutes: 120 });
      await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.admin, projectId: hourly, taskId: billable, date: "2026-11-03", minutes: 60 });
      // After today: not counted.
      await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: fixed, taskId: billable, date: "2026-12-01", minutes: 60 });
      await db.sql(`insert into public.project_billings (workspace_id, project_id, month, amount_cents) values ($1, $2, '2026-10-01', 150000)`, [a.workspaceId, fixed]);
    });

    const report = (role: Role) => as(role, (sql) => sql(`select * from public.report_project_budgets($1, '2026-11-20')`, [f.a.workspaceId]));

    it("returns every active fixed-fee and hourly project to owner and admin, the managed ones to a manager, nothing to a member", async () => {
      expect((await report("owner")).map((r) => r.project_name)).toEqual(["A assigned", "A open"]);
      expect((await report("admin")).map((r) => r.project_name)).toEqual(["A assigned", "A open"]);
      expect((await report("manager")).map((r) => r.project_name)).toEqual(["A assigned"]);
      expect(await report("member")).toEqual([]);
      expect(await db.asUser(f.b.userId, (sql) => sql(`select * from public.report_project_budgets($1, '2026-11-20')`, [f.a.workspaceId]))).toEqual([]);
    });

    it("sums minutes to today by month, with the billed amount, and cost for an owner only", async () => {
      const [owner] = await report("owner");
      expect(Number(owner.minutes)).toBe(420);
      expect(Number(owner.minutes_last_28)).toBe(120);
      expect(owner.first_entry_on).toEqual(new Date("2026-10-05T00:00:00Z"));
      expect(owner.last_entry_on).toEqual(new Date("2026-11-02T00:00:00Z"));
      const months = owner.months as Record<string, unknown>[];
      expect(months.map((m) => [m.month, m.minutes, m.billable_cent_minutes, m.cost_cent_minutes, m.billed_cents])).toEqual([
        ["2026-10-01", 300, 300 * 15000, 300 * 6000, 150000],
        ["2026-11-01", 120, 120 * 15000, 120 * 6000, null],
      ]);
      for (const role of ["admin", "manager"] as const) {
        const [row] = await report(role);
        const m = row.months as Record<string, unknown>[];
        expect(m.map((x) => x.cost_cent_minutes)).toEqual([null, null]);
        // Fees stay: the billable money and the billed amount.
        expect(m.map((x) => x.billable_cent_minutes)).toEqual([300 * 15000, 120 * 15000]);
        expect(Number(row.budget_cents)).toBe(300000);
      }
    });

    it("gives a member-role person with the manager flag no fee, no rate and no budget history", async () => {
      await db.sql(`update public.project_members set is_manager = true where project_id = $1 and member_id = $2`, [fixed, f.a.members.member]);
      await db.sql(`insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 15000)`, [fixed, f.a.workspaceId]);
      await db.sql(`insert into public.workspace_rate_settings (workspace_id, estimate_rate_cents) values ($1, 15000)`, [f.a.workspaceId]);
      expect(await report("member")).toEqual([]);
      expect(await as("member", (sql) => sql(`select budget_cents from public.project_budget_changes`))).toEqual([]);
      expect(await as("member", (sql) => sql(`select rate_cents from public.project_rates`))).toEqual([]);
      expect(await as("member", (sql) => sql(`select estimate_rate_cents from public.workspace_rate_settings`))).toEqual([]);
      expect(await as("member", (sql) => sql(`select cents from public.member_rates`))).toEqual([]);
      expect((await as("member", (sql) => sql(`select public.set_project_budget($1, 60, null, 1, null, null) as ok`, [fixed])))[0].ok).toBe(false);
      // The Projects list: the fee comes to the client only where sees_all is true (src/server/lists.ts).
      const listed = await as("member", (sql) => sql(`select sees_all from public.project_list($1, '2026-11-20') where id = $2`, [f.a.workspaceId, fixed]));
      expect(listed).toEqual([{ sees_all: false }]);
    });

    it("leaves out archived projects", async () => {
      await db.sql(`update public.projects set archived_at = now() where id = '${hourly}'`);
      expect((await report("owner")).map((r) => r.project_name)).toEqual(["A assigned"]);
    });
  });

  describe("fee and rate columns (migration 0051)", () => {
    beforeEach(async () => {
      await db.sql(`update public.projects set budget_cents = 300000 where id in ('${fixed}', '${hourly}')`);
      await db.sql(`insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 15000), ($3, $2, 14000)`, [fixed, f.a.workspaceId, hourly]);
    });

    const roles: Role[] = ["owner", "admin", "manager", "member"];
    const fees = (role: Role) => as(role, (sql) => sql(`select project_id from public.project_fees($1) order by project_id`, [f.a.workspaceId]));
    const listFee = (role: Role, id: string) =>
      as(role, (sql) => sql(`select budget_cents::int as cents from public.project_list($1, '2026-11-20') where id = $2`, [f.a.workspaceId, id]));
    const rates = (role: Role) => as(role, (sql) => sql(`select project_id from public.project_rates order by project_id`));

    it("refuses budget_cents straight from projects to every role, and keeps the other columns", async () => {
      for (const role of roles) {
        await expect(as(role, (sql) => sql(`select budget_cents from public.projects`))).rejects.toThrow(/permission denied/);
        expect((await as(role, (sql) => sql(`select id, name, budget_minutes from public.projects where id = $1`, [fixed]))).length).toBe(1);
      }
      // Writes still work for the roles that may edit.
      expect((await as("manager", (sql) => sql(`update public.projects set budget_cents = 1 where id = $1 returning id`, [fixed]))).length).toBe(1);
    });

    it("returns fees to owner and admin, the managing manager for their project, and never a member", async () => {
      const both = [fixed, hourly].sort();
      expect((await fees("owner")).map((r) => r.project_id)).toEqual(both);
      expect((await fees("admin")).map((r) => r.project_id)).toEqual(both);
      expect((await fees("manager")).map((r) => r.project_id)).toEqual([fixed]);
      expect(await fees("member")).toEqual([]);
      expect(await listFee("owner", hourly)).toEqual([{ cents: 300000 }]);
      expect(await listFee("manager", fixed)).toEqual([{ cents: 300000 }]);
      expect(await listFee("manager", hourly)).toEqual([{ cents: null }]);
      expect(await listFee("member", fixed)).toEqual([{ cents: null }]);
    });

    it("shows project rates to owner, admin and the managing manager only", async () => {
      expect(await rates("owner")).toHaveLength(2);
      expect(await rates("admin")).toHaveLength(2);
      expect((await rates("manager")).map((r) => r.project_id)).toEqual([fixed]);
      expect(await rates("member")).toEqual([]);
    });

    it("gives a member-role person with the manager flag no fee and no rate", async () => {
      await db.sql(`update public.project_members set is_manager = true where project_id = $1 and member_id = $2`, [fixed, f.a.members.member]);
      expect(await fees("member")).toEqual([]);
      expect(await listFee("member", fixed)).toEqual([{ cents: null }]);
      expect(await rates("member")).toEqual([]);
      expect(await as("member", (sql) => sql(`select rate_cents from public.project_member_rates`))).toEqual([]);
      await expect(as("member", (sql) => sql(`select budget_cents from public.projects`))).rejects.toThrow(/permission denied/);
    });
  });

  describe("budget and end date notices", () => {
    const run = (today: string) => db.asService((sql) => sql(`select * from public.run_project_budget_notices($1, $2)`, [f.a.workspaceId, today]));
    let day = 0;
    /** Logs minutes in entries of at most 8 hours, one per day from November 2. */
    const log = async (minutes: number) => {
      for (let left = minutes; left > 0; left -= 480) {
        const date = new Date(Date.UTC(2026, 10, 2 + day++)).toISOString().slice(0, 10);
        await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: fixed, taskId: f.a.taskIds[0], date, minutes: Math.min(480, left) });
      }
    };
    const openNotices = () =>
      db.sql(`select kind, budget_minutes, due_on::text, title, body from public.notices where project_id = $1 and resolved_at is null order by created_at, kind`, [fixed]);

    beforeEach(async () => {
      day = 0;
      await db.sql(`update public.projects set budget_minutes = 6000 where id = '${fixed}'`);
    });

    it("fires at 80 percent once, then over budget once, to owners, admins and the project's managers", async () => {
      await log(4700);
      expect(await run("2026-11-20")).toEqual([]);
      await log(100);
      const first = await run("2026-11-20");
      expect(first.map((r) => [r.kind, r.recipients])).toEqual([["project_budget_80", 3]]);
      expect(first[0].title).toBe("80% of the hours budget used: A client, A assigned");
      const readers = await db.sql(`select m.role, r.email_status from public.notice_reads r join public.members m on m.id = r.member_id where r.notice_id = $1 order by m.role`, [
        first[0].notice_id,
      ]);
      // Email is off by default: the bell only.
      expect(readers).toEqual([
        { role: "owner", email_status: "skipped" },
        { role: "admin", email_status: "skipped" },
        { role: "manager", email_status: "skipped" },
      ]);
      expect(await run("2026-11-21")).toEqual([]);
      await log(1300);
      const over = await run("2026-11-22");
      expect(over.map((r) => r.kind)).toEqual(["project_over_budget"]);
      expect((await openNotices()).find((n) => n.kind === "project_over_budget")?.body).toBe("101.67 of 100 hours used, 1.67 over the hours budget.");
      expect(await run("2026-11-23")).toEqual([]);
    });

    it("fires again only after the budget is raised and passed again, and resolves the notices a raise outdates", async () => {
      await log(6100);
      expect((await run("2026-11-20")).map((r) => r.kind)).toEqual(["project_over_budget"]);
      // Lowered: nothing new.
      await db.sql(`update public.projects set budget_minutes = 5000 where id = '${fixed}'`);
      expect(await run("2026-11-21")).toEqual([]);
      // Raised to 120 hours: the over budget notice no longer applies; 6100 of 7200 is 84%.
      await db.sql(`update public.projects set budget_minutes = 7200 where id = '${fixed}'`);
      expect(await openNotices()).toEqual([]);
      expect((await run("2026-11-22")).map((r) => r.kind)).toEqual(["project_budget_80"]);
      await log(1200);
      expect((await run("2026-11-23")).map((r) => r.kind)).toEqual(["project_over_budget"]);
    });

    it("emails budget notices only when the workspace turns them on", async () => {
      await db.sql(`update public.workspaces set notice_budget_email = true where id = $1`, [f.a.workspaceId]);
      await log(5000);
      const [n] = await run("2026-11-20");
      const reads = await db.sql(`select email_status from public.notice_reads where notice_id = $1`, [n.notice_id]);
      expect(reads.every((r) => r.email_status === null)).toBe(true);
    });

    it("gives the end date notice 7 days before the end date, once, and again after the date moves", async () => {
      await db.sql(`update public.projects set ends_on = '2026-12-15' where id = '${fixed}'`);
      expect(await run("2026-12-07")).toEqual([]);
      const due = await run("2026-12-08");
      expect(due.map((r) => [r.kind, (r.due_on as Date).toISOString().slice(0, 10), r.title])).toEqual([["project_end_date", "2026-12-15", "Ends on December 15, 2026: A client, A assigned"]]);
      expect(await run("2026-12-09")).toEqual([]);
      await db.sql(`update public.projects set ends_on = '2026-12-18' where id = '${fixed}'`);
      expect(await openNotices()).toEqual([]);
      expect((await run("2026-12-11")).map((r) => (r.due_on as Date).toISOString().slice(0, 10))).toEqual(["2026-12-18"]);
    });

    it("is for the job only", async () => {
      await expect(as("owner", (sql) => sql(`select * from public.run_project_budget_notices($1)`, [f.a.workspaceId]))).rejects.toThrow(/permission denied/);
    });
  });
});
