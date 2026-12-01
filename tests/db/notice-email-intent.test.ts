// Notice email intent (migration 0032): the 'sending' and 'unconfirmed' states and the count
// owners and admins see in Settings.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("notice email intent", () => {
  let db: TestDb;
  let f: Fixture;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    await db.sql(
      `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on, renewal, notice_days)
       values ($1, $2, '2026-04-01', '2027-03-31', 'manual', 30)`,
      [f.a.workspaceId, f.a.assignedProjectId],
    );
    await db.sql("select * from public.run_contract_notices($1, '2026-12-01', false)", [f.a.workspaceId]);
  });

  afterEach(async () => {
    await db.close();
  });

  const count = (role: "owner" | "admin" | "manager" | "member") =>
    db.asUser(f.a.users[role], (sql) => sql("select public.notice_email_unconfirmed($1) as n", [f.a.workspaceId]));

  it("stores the idempotency key with a 'sending' row and counts 'unconfirmed' rows for owner and admin", async () => {
    await db.sql(
      `update public.notice_reads set email_status = 'sending', email_idempotency_key = 'notice-' || notice_id || '-' || member_id, email_at = now()`,
    );
    expect(await count("owner")).toEqual([{ n: 0 }]);
    await db.sql(`update public.notice_reads set email_status = 'unconfirmed'`);
    const recipients = (await db.sql("select count(*)::int as n from public.notice_reads"))[0].n;
    expect(await count("admin")).toEqual([{ n: recipients }]);
  });

  it("refuses the count to managers and members", async () => {
    await expect(count("manager")).rejects.toThrow(/Only owners and admins/);
    await expect(count("member")).rejects.toThrow(/Only owners and admins/);
  });

  it("refuses an unknown email status", async () => {
    await expect(db.sql(`update public.notice_reads set email_status = 'maybe'`)).rejects.toThrow(/email_status_check/);
  });
});
