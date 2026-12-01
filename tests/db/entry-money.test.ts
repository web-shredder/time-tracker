import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

describe("entry money snapshot", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  let member: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    member = f.a.members.member;
    await db.sql(`
      insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
        ('${ws}', '${member}', 'billable', 12000, '2026-01-01'),
        ('${ws}', '${member}', 'billable', 14000, '2026-07-01'),
        ('${ws}', '${member}', 'cost', 6000, '2026-01-01'),
        ('${ws}', '${member}', 'cost', 7000, '2026-07-01');
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const money = async (entryId: string) => {
    const rows = await db.sql(
      `select m.workspace_id, m.billable_rate_cents, c.cost_rate_cents
       from public.time_entry_money m join public.time_entry_costs c using (entry_id, workspace_id)
       where m.entry_id = $1`,
      [entryId],
    );
    return rows[0];
  };

  const entry = (
    projectId: string,
    date: string,
    opts: { taskId?: string; billable?: boolean | null } = {},
  ) =>
    insertEntry(db, {
      workspaceId: ws,
      memberId: member,
      projectId,
      taskId: opts.taskId ?? f.a.taskIds[0],
      date,
      billable: opts.billable,
    });

  it("uses the project member rate first", async () => {
    await db.sql(`
      insert into public.project_rates (project_id, workspace_id, rate_cents) values ('${f.a.assignedProjectId}', '${ws}', 13000);
      insert into public.project_member_rates (project_id, member_id, workspace_id, rate_cents)
        values ('${f.a.assignedProjectId}', '${member}', '${ws}', 15000);
    `);
    const id = await entry(f.a.assignedProjectId, "2026-03-02");
    expect(await money(id)).toEqual({ workspace_id: ws, billable_rate_cents: 15000, cost_rate_cents: 6000 });
  });

  it("uses the project rate when no member rate is set on the project", async () => {
    await db.sql(
      `insert into public.project_rates (project_id, workspace_id, rate_cents) values ('${f.a.openProjectId}', '${ws}', 13000)`,
    );
    const id = await entry(f.a.openProjectId, "2026-03-02");
    expect((await money(id)).billable_rate_cents).toBe(13000);
  });

  it("uses the member default rate in effect on the entry date", async () => {
    const june = await entry(f.a.openProjectId, "2026-06-30");
    const july = await entry(f.a.openProjectId, "2026-07-01");
    expect(await money(june)).toMatchObject({ billable_rate_cents: 12000, cost_rate_cents: 6000 });
    expect(await money(july)).toMatchObject({ billable_rate_cents: 14000, cost_rate_cents: 7000 });
  });

  it("stores 0 when no rate applies", async () => {
    const id = await entry(f.a.openProjectId, "2025-12-31");
    expect(await money(id)).toMatchObject({ billable_rate_cents: 0, cost_rate_cents: 0 });
  });

  it("stores a billable rate of 0 for a non-billable entry and keeps the cost rate", async () => {
    const id = await entry(f.a.openProjectId, "2026-03-02", { billable: false });
    expect(await money(id)).toMatchObject({ billable_rate_cents: 0, cost_rate_cents: 6000 });
  });

  it("takes billable from project_tasks when the entry leaves it null", async () => {
    const billable = await entry(f.a.openProjectId, "2026-03-02", { taskId: f.a.taskIds[0] });
    const nonBillable = await entry(f.a.openProjectId, "2026-03-02", { taskId: f.a.taskIds[1] });
    const rows = await db.sql(
      "select id, billable from public.time_entries where id = any($1)",
      [[billable, nonBillable]],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.billable]));
    expect(byId[billable]).toBe(true);
    expect(byId[nonBillable]).toBe(false);
    expect((await money(nonBillable)).billable_rate_cents).toBe(0);
  });

  it("recomputes money when an entry moves to another date", async () => {
    const id = await entry(f.a.openProjectId, "2026-06-30");
    await db.sql("update public.time_entries set entry_date = '2026-07-02' where id = $1", [id]);
    expect((await money(id)).billable_rate_cents).toBe(14000);
  });

  it("recomputes money when a member rate is added", async () => {
    const before = await entry(f.a.openProjectId, "2026-08-31");
    const after = await entry(f.a.openProjectId, "2026-09-01");
    await db.sql(
      `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
       values ('${ws}', '${member}', 'billable', 16000, '2026-09-01')`,
    );
    expect((await money(before)).billable_rate_cents).toBe(14000);
    expect((await money(after)).billable_rate_cents).toBe(16000);
  });

  it("recomputes money when a project or project member rate changes", async () => {
    const id = await entry(f.a.assignedProjectId, "2026-03-02");
    expect((await money(id)).billable_rate_cents).toBe(12000);
    await db.sql(
      `insert into public.project_rates (project_id, workspace_id, rate_cents) values ('${f.a.assignedProjectId}', '${ws}', 13000)`,
    );
    expect((await money(id)).billable_rate_cents).toBe(13000);
    await db.sql(
      `insert into public.project_member_rates (project_id, member_id, workspace_id, rate_cents)
       values ('${f.a.assignedProjectId}', '${member}', '${ws}', 15000)`,
    );
    expect((await money(id)).billable_rate_cents).toBe(15000);
    await db.sql("delete from public.project_member_rates where project_id = $1", [f.a.assignedProjectId]);
    expect((await money(id)).billable_rate_cents).toBe(13000);
  });

  it("writes money for an entry inserted by a member", async () => {
    const rows = await db.asUser(f.a.users.member, (sql) =>
      sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
         values ($1, $2, $3, $4, '2026-03-02', 45, 'x') returning id`,
        [ws, member, f.a.assignedProjectId, f.a.taskIds[0]],
      ),
    );
    expect(await money(rows[0].id as string)).toMatchObject({ billable_rate_cents: 12000, cost_rate_cents: 6000 });
  });
});
