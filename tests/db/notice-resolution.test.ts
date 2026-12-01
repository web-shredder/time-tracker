// Resolved notices (migration 0031): a notice leaves the bell when its contract is renewed,
// ended or replaced, or when its dates change so the milestone no longer applies. The trigger on
// project_contracts sets and clears notices.resolved_at in the same transaction as the change.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("notice resolution", () => {
  let db: TestDb;
  let f: Fixture;
  let contractId: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    contractId = randomUUID();
    // Manual contract, ends 2027-03-31, 30 days' notice: deadline 2027-03-01, first milestone
    // (90 days before the deadline) on 2026-12-01.
    await db.sql(
      `insert into public.project_contracts (id, workspace_id, project_id, starts_on, ends_on, renewal, notice_days)
       values ($1, $2, $3, '2026-04-01', '2027-03-31', 'manual', 30)`,
      [contractId, f.a.workspaceId, f.a.assignedProjectId],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const run = (date: string, dry = false) =>
    db.sql("select * from public.run_contract_notices($1, $2, $3)", [f.a.workspaceId, date, dry]);
  const notices = () =>
    db.sql(`select kind, milestone, due_on::text as due_on, resolved_at is not null as resolved from public.notices order by created_at, due_on`);
  /** What the bell reads for the owner: not dismissed and not resolved. */
  const bell = () =>
    db.asUser(f.a.users.owner, (sql) =>
      sql(
        `select n.title from public.notice_reads r join public.notices n on n.id = r.notice_id
         where r.dismissed_at is null and n.resolved_at is null`,
      ),
    );

  it("resolves the open notices when the contract is renewed", async () => {
    await run("2026-12-01");
    expect(await bell()).toEqual([{ title: "Notice due by March 1, 2027" }]);
    await db.sql(
      `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on, renewal, notice_days, renewed_from)
       values ($1, $2, '2027-04-01', '2028-03-31', 'manual', 30, $3)`,
      [f.a.workspaceId, f.a.assignedProjectId, contractId],
    );
    expect(await notices()).toEqual([{ kind: "contract_notice_deadline", milestone: 90, due_on: "2027-03-01", resolved: true }]);
    expect(await bell()).toEqual([]);
  });

  it("resolves the deadline notice when the contract is ended, and clears it when that is undone", async () => {
    await run("2026-12-01");
    await db.sql(`update public.project_contracts set ends_on = '2026-12-15', renewal = 'none' where id = $1`, [contractId]);
    expect((await notices())[0].resolved).toBe(true);
    expect(await bell()).toEqual([]);
    await db.sql(`update public.project_contracts set ends_on = '2027-03-31', renewal = 'manual' where id = $1`, [contractId]);
    expect((await notices())[0].resolved).toBe(false);
    expect(await bell()).toHaveLength(1);
  });

  it("resolves a notice whose dates moved, and the job adds one for the new dates", async () => {
    await run("2026-12-01");
    // Ten more days of notice: the deadline moves to 2027-02-19.
    await db.sql(`update public.project_contracts set notice_days = 40 where id = $1`, [contractId]);
    expect((await notices())[0].resolved).toBe(true);
    const dry = await run("2026-12-01", true);
    expect(dry.map((r) => new Date(r.due_on as string).toISOString().slice(0, 10))).toEqual(["2027-02-19"]);
    await run("2026-12-01");
    expect(await notices()).toEqual([
      { kind: "contract_notice_deadline", milestone: 90, due_on: "2027-03-01", resolved: true },
      { kind: "contract_notice_deadline", milestone: 90, due_on: "2027-02-19", resolved: false },
    ]);
    expect(await bell()).toEqual([{ title: "Notice due by February 19, 2027" }]);
  });

  it("resolves an auto contract's notices when the job renews it", async () => {
    await db.sql(`update public.project_contracts set renewal = 'auto', renewal_term_months = 12 where id = $1`, [contractId]);
    await run("2026-12-01");
    expect(await bell()).toEqual([{ title: "Notice due by March 1, 2027" }]);
    await run("2027-04-01");
    const rows = await notices();
    expect(rows.find((r) => r.kind === "contract_notice_deadline")?.resolved).toBe(true);
    expect(rows.find((r) => r.kind === "contract_auto_renewed")?.resolved).toBe(false);
    expect((await bell()).map((r) => r.title)).toEqual(["Contract renewed to March 31, 2028"]);
  });

  it("keeps a notice open when an unrelated field changes", async () => {
    await run("2026-12-01");
    await db.sql(`update public.project_contracts set notes = 'Call in January' where id = $1`, [contractId]);
    expect((await notices())[0].resolved).toBe(false);
  });

  it("does not let a person set resolved_at", async () => {
    await run("2026-12-01");
    await expect(
      db.asUser(f.a.users.owner, (sql) => sql(`update public.notices set resolved_at = now()`)),
    ).rejects.toThrow(/permission denied/);
  });
});
