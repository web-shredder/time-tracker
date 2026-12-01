// The assistant's usage table and spend limit (migration 0013). A person reads their own usage
// rows, owner and admin read the workspace's, and nobody writes through the API. The limit check
// sums the current calendar month in the workspace's time zone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

const REFUSED = /row-level security|permission denied/;

describe("assistant usage and limit", () => {
  let db: TestDb;
  let f: Fixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    const { workspaceId: ws, members } = f.a;
    // This month: owner 1200 cents, member 300 cents, manager 100 cents. Last month: 9999 cents.
    await db.sql(`
      insert into public.assistant_usage (workspace_id, member_id, agent, model, input_tokens, output_tokens, spend_cents, created_at) values
        ('${ws}', '${members.owner}', 'ask', 'anthropic/claude-sonnet-5.5', 1000, 200, 1200, now()),
        ('${ws}', '${members.member}', 'log', 'anthropic/claude-sonnet-5.5', 500, 100, 300, now()),
        ('${ws}', '${members.manager}', 'router', 'anthropic/claude-haiku-5.5', 50, 5, 100, now()),
        ('${ws}', '${members.owner}', 'ask', 'anthropic/claude-sonnet-5.5', 1, 1, 9999, now() - interval '62 days'),
        ('${f.b.workspaceId}', '${f.b.memberId}', 'ask', 'anthropic/claude-sonnet-5.5', 1, 1, 50, now());
    `);
  });
  afterAll(async () => {
    await db.close();
  });

  const count = (user: string, ws: string) =>
    db.asUser(user, async (sql) => (await sql("select count(*)::int as n from public.assistant_usage where workspace_id = $1", [ws]))[0].n);

  it("a member and a manager read only their own rows", async () => {
    expect(await count(f.a.users.member, f.a.workspaceId)).toBe(1);
    expect(await count(f.a.users.manager, f.a.workspaceId)).toBe(1);
  });

  it("owner and admin read every row in their workspace", async () => {
    expect(await count(f.a.users.owner, f.a.workspaceId)).toBe(4);
    expect(await count(f.a.users.admin, f.a.workspaceId)).toBe(4);
  });

  it("nobody reads another workspace's rows", async () => {
    expect(await count(f.a.users.owner, f.b.workspaceId)).toBe(0);
    expect(await count(f.b.userId, f.a.workspaceId)).toBe(0);
  });

  it("nobody inserts, updates or deletes through the API, not even an owner", async () => {
    for (const user of [f.a.users.owner, f.a.users.member]) {
      await expect(
        db.asUser(user, (sql) =>
          sql(
            "insert into public.assistant_usage (workspace_id, member_id, agent, model, spend_cents) values ($1, $2, 'ask', 'x', 0)",
            [f.a.workspaceId, f.a.members.owner],
          ),
        ),
      ).rejects.toThrow(REFUSED);
    }
    const updated = await db.asUser(f.a.users.owner, (sql) =>
      sql("update public.assistant_usage set spend_cents = 0 where workspace_id = $1 returning id", [f.a.workspaceId]),
    ).catch((e: Error) => e);
    expect(updated instanceof Error ? updated.message : (updated as unknown[]).length).toMatch(REFUSED);
    const deleted = await db.asUser(f.a.users.owner, (sql) =>
      sql("delete from public.assistant_usage where workspace_id = $1 returning id", [f.a.workspaceId]),
    ).catch((e: Error) => e);
    expect(deleted instanceof Error ? deleted.message : (deleted as unknown[]).length).toMatch(REFUSED);
  });

  it("sums only the current month and only this workspace", async () => {
    const rows = await db.asUser(f.a.users.owner, (sql) => sql("select * from public.assistant_month_spend($1)", [f.a.workspaceId]));
    expect(Number(rows[0].spent_cents)).toBe(1600);
    expect(rows[0].limit_cents).toBe(5000);
  });

  it("shows the month's spend to owner and admin only", async () => {
    await expect(
      db.asUser(f.a.users.admin, (sql) => sql("select * from public.assistant_month_spend($1)", [f.a.workspaceId])),
    ).resolves.toHaveLength(1);
    for (const user of [f.a.users.manager, f.a.users.member, f.b.userId]) {
      await expect(
        db.asUser(user, (sql) => sql("select * from public.assistant_month_spend($1)", [f.a.workspaceId])),
      ).rejects.toThrow(/Only owners and admins/);
    }
  });

  describe("reservations", () => {
    // Workspace A has 1600 cents settled this month (and 9999 last month, which does not count).
    const ws = () => f.a.workspaceId;
    const setLimit = (cents: number) => db.sql(`update public.workspaces set assistant_monthly_limit_cents = ${cents} where id = '${ws()}'`);
    const reserve = async (cents: number, member = f.a.members.member) =>
      (await db.sql("select public.assistant_reserve($1, $2, $3) as id", [ws(), member, cents]))[0].id as string | null;
    const committed = async () => Number((await db.sql(`select app.assistant_month_committed('${ws()}') as c`))[0].c);
    const clearPending = () => db.sql(`delete from public.assistant_usage where workspace_id = '${ws()}' and status = 'pending'`);

    it("reserves only while the month stays at or under the limit", async () => {
      await setLimit(1700);
      expect(await reserve(100)).not.toBeNull();
      expect(await reserve(1)).toBeNull();
      await clearPending();
    });

    it("lets only one of two concurrent reservations through when only one fits", async () => {
      await setLimit(1800);
      const ids = await Promise.all([reserve(150), reserve(150)]);
      expect(ids.filter((id) => id !== null)).toHaveLength(1);
      expect(await committed()).toBe(1750);
      await clearPending();
    });

    it("settles a reservation down to the real spend, once", async () => {
      await setLimit(1800);
      const id = await reserve(150);
      expect(await committed()).toBe(1750);
      const settle = (spend: number) =>
        db.sql("select public.assistant_settle($1, 'ask', 'anthropic/claude-sonnet-5.5', 900, 120, 0, $2) as ok", [id, spend]);
      expect((await settle(3.25))[0].ok).toBe(true);
      expect(await committed()).toBeCloseTo(1603.25);
      const rows = await db.sql("select status, reserved_cents, spend_cents, agent from public.assistant_usage where id = $1", [id]);
      expect(rows[0]).toMatchObject({ status: "settled", agent: "ask" });
      expect(Number(rows[0].reserved_cents)).toBe(0);
      expect((await settle(100))[0].ok).toBeNull();
      expect(await committed()).toBeCloseTo(1603.25);
      // With the reservation settled lower, the next request fits again.
      expect(await reserve(150)).not.toBeNull();
      await clearPending();
      await db.sql("delete from public.assistant_usage where id = $1", [id]);
    });

    it("settles a failed request to zero", async () => {
      await setLimit(1800);
      const id = await reserve(150);
      await db.sql("select public.assistant_settle($1, 'log', 'anthropic/claude-sonnet-5.5', 0, 0, 0, 0)", [id]);
      expect(await committed()).toBe(1600);
      await db.sql("delete from public.assistant_usage where id = $1", [id]);
    });

    it("counts a pending reservation in full until it is settled, whatever its age", async () => {
      await setLimit(1700);
      await db.sql(
        `insert into public.assistant_usage (workspace_id, member_id, agent, status, reserved_cents, created_at)
         values ('${ws()}', '${f.a.members.member}', 'request', 'pending', 50, now() - interval '12 minutes')`,
      );
      expect(await committed()).toBe(1650);
      expect(await reserve(51)).toBeNull();
      expect(await reserve(50)).not.toBeNull();
      await clearPending();
    });

    it("settles a pending row older than 15 minutes at its reserved amount when the next request reserves", async () => {
      await setLimit(1800);
      const rows = await db.sql(
        `insert into public.assistant_usage (workspace_id, member_id, agent, status, reserved_cents, created_at)
         values ('${ws()}', '${f.a.members.member}', 'request', 'pending', 120, now() - interval '16 minutes') returning id`,
      );
      expect(await reserve(80)).not.toBeNull();
      const swept = await db.sql("select status, spend_cents, reserved_cents from public.assistant_usage where id = $1", [rows[0].id]);
      expect(swept[0].status).toBe("settled");
      expect(Number(swept[0].spend_cents)).toBe(120);
      expect(Number(swept[0].reserved_cents)).toBe(0);
      // 1600 settled + 120 swept + 80 pending.
      expect(await committed()).toBe(1800);
      expect(await reserve(1)).toBeNull();
      await clearPending();
      await db.sql("delete from public.assistant_usage where id = $1", [rows[0].id]);
    });

    it("refuses a person outside the workspace and a negative amount", async () => {
      await setLimit(5000);
      await expect(reserve(10, f.b.memberId)).rejects.toThrow(/not an active member/);
      await expect(reserve(-1)).rejects.toThrow(/from 0 to 100000/);
    });

    it("cannot be called by a signed-in person", async () => {
      for (const user of [f.a.users.owner, f.a.users.member]) {
        await expect(
          db.asUser(user, (sql) => sql("select public.assistant_reserve($1, $2, 0)", [ws(), f.a.members.member])),
        ).rejects.toThrow(/permission denied/);
        await expect(
          db.asUser(user, (sql) => sql("select public.assistant_settle($1, 'ask', 'x', 0, 0, 0, 0)", [ws()])),
        ).rejects.toThrow(/permission denied/);
      }
    });
  });

  it("lets owner and admin change the limit and refuses a manager", async () => {
    await db.asUser(f.a.users.admin, (sql) =>
      sql("update public.workspaces set assistant_monthly_limit_cents = 2500 where id = $1", [f.a.workspaceId]),
    );
    const limit = await db.sql(`select assistant_monthly_limit_cents as l from public.workspaces where id = '${f.a.workspaceId}'`);
    expect(limit[0].l).toBe(2500);

    const changed = await db.asUser(f.a.users.manager, (sql) =>
      sql("update public.workspaces set assistant_monthly_limit_cents = 1 where id = $1 returning id", [f.a.workspaceId]),
    );
    expect(changed).toHaveLength(0);
    await expect(
      db.sql(`update public.workspaces set assistant_monthly_limit_cents = -1 where id = '${f.a.workspaceId}'`),
    ).rejects.toThrow(/workspaces_assistant_limit_check/);
  });

  it("starts the month at local midnight on the first in the workspace's time zone", async () => {
    await db.sql(`update public.workspaces set timezone = 'Pacific/Auckland' where id = '${f.b.workspaceId}'`);
    const rows = await db.sql(`
      select to_char(app.assistant_month_start('${f.b.workspaceId}') at time zone 'Pacific/Auckland', 'DD HH24:MI') as local_start,
             to_char(app.assistant_month_start('${f.b.workspaceId}') at time zone 'UTC', 'HH24:MI') as utc_start
    `);
    expect(rows[0].local_start).toBe("01 00:00");
    // Auckland is 12 or 13 hours ahead of UTC, so the month starts at 11:00 or 12:00 UTC the day before.
    expect(["11:00", "12:00"]).toContain(rows[0].utc_start);
  });
});
