// Contracts and renewal notices (migration 0015): who reads and writes contracts, the unique
// milestone key, per-person read state, the roll-forward of auto contracts, the daily job's
// idempotency, and the recipients of a notice.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDaysTo } from "../../src/domain/contracts";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

describe("contracts and notices", () => {
  let db: TestDb;
  let f: Fixture;
  let contractId: string;
  let bContractId: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    contractId = randomUUID();
    bContractId = randomUUID();
    // A: manual contract on the assigned retainer (managed by the manager). Deadline 2027-03-01.
    await db.sql(
      `insert into public.project_contracts (id, workspace_id, project_id, starts_on, ends_on, renewal, notice_days)
       values ($1, $2, $3, '2026-04-01', '2027-03-31', 'manual', 30)`,
      [contractId, f.a.workspaceId, f.a.assignedProjectId],
    );
    await db.sql(
      `insert into public.project_contracts (id, workspace_id, project_id, starts_on, ends_on, renewal, notice_days)
       values ($1, $2, $3, '2026-01-01', '2026-12-31', 'manual', 30)`,
      [bContractId, f.b.workspaceId, f.b.projectId],
    );
  });

  afterEach(async () => {
    await db.close();
  });

  const run = (date: string, dry = false, ws = f.a.workspaceId) =>
    db.sql("select * from public.run_contract_notices($1, $2, $3)", [ws, date, dry]);

  const contractsAs = (role: Role) =>
    db.asUser(f.a.users[role], (sql) => sql("select id, project_id from public.project_contracts order by starts_on"));

  describe("policies", () => {
    it("gives a member no access", async () => {
      expect(await contractsAs("member")).toEqual([]);
      await expect(
        db.asUser(f.a.users.member, (sql) =>
          sql(
            `insert into public.project_contracts (workspace_id, project_id, starts_on) values ($1, $2, '2026-01-01')`,
            [f.a.workspaceId, f.a.openProjectId],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it("gives a manager only the projects they manage", async () => {
      const other = randomUUID();
      await db.sql(
        `insert into public.project_contracts (id, workspace_id, project_id, starts_on) values ($1, $2, $3, '2026-01-01')`,
        [other, f.a.workspaceId, f.a.openProjectId],
      );
      expect((await contractsAs("manager")).map((r) => r.id)).toEqual([contractId]);
      await expect(
        db.asUser(f.a.users.manager, (sql) =>
          sql(
            `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on) values ($1, $2, '2025-01-01', '2025-06-30')`,
            [f.a.workspaceId, f.a.openProjectId],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      const updated = await db.asUser(f.a.users.manager, (sql) =>
        sql(`update public.project_contracts set notes = 'x' where id = $1 returning id`, [contractId]),
      );
      expect(updated).toHaveLength(1);
      const blocked = await db.asUser(f.a.users.manager, (sql) =>
        sql(`update public.project_contracts set notes = 'x' where id = $1 returning id`, [other]),
      );
      expect(blocked).toHaveLength(0);
    });

    it("gives admin and owner every contract in their workspace and nothing in another", async () => {
      for (const role of ["admin", "owner"] as const) {
        const rows = await contractsAs(role);
        expect(rows.map((r) => r.id)).toEqual([contractId]);
      }
      const inserted = await db.asUser(f.a.users.admin, (sql) =>
        sql(
          `insert into public.project_contracts (workspace_id, project_id, starts_on) values ($1, $2, '2026-01-01') returning id`,
          [f.a.workspaceId, f.a.openProjectId],
        ),
      );
      expect(inserted).toHaveLength(1);
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql(`insert into public.project_contracts (workspace_id, project_id, starts_on) values ($1, $2, '2027-06-01')`, [
            f.b.workspaceId,
            f.b.projectId,
          ]),
        ),
      ).rejects.toThrow(/row-level security/);
      const bRows = await db.asUser(f.b.userId, (sql) => sql("select id from public.project_contracts"));
      expect(bRows).toEqual([]);
    });

    it("refuses overlapping contracts on one project", async () => {
      await expect(
        db.sql(
          `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on) values ($1, $2, '2027-03-01', '2027-12-31')`,
          [f.a.workspaceId, f.a.assignedProjectId],
        ),
      ).rejects.toThrow(/overlap/);
    });
  });

  describe("renewal links", () => {
    const insertAs = (role: Role, project: string, start: string, renewedFrom: string, ws = f.a.workspaceId) =>
      db.asUser(f.a.users[role], (sql) =>
        sql(
          `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on, renewed_from)
           values ($1, $2, $3, null, $4) returning id`,
          [ws, project, start, renewedFrom],
        ),
      );

    it("refuses a predecessor in another workspace", async () => {
      await expect(insertAs("owner", f.a.openProjectId, "2027-01-01", bContractId)).rejects.toThrow(/same project|foreign key/);
    });

    it("refuses a predecessor on another project", async () => {
      await expect(insertAs("owner", f.a.openProjectId, "2027-06-01", contractId)).rejects.toThrow(/same project/);
    });

    it("refuses a predecessor that is not the project's latest contract", async () => {
      await db.sql(
        `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on) values ($1, $2, '2027-04-01', '2027-12-31')`,
        [f.a.workspaceId, f.a.assignedProjectId],
      );
      await expect(insertAs("owner", f.a.assignedProjectId, "2028-01-01", contractId)).rejects.toThrow(/current contract/);
    });

    it("refuses a change of renewed_from on update", async () => {
      const [r] = await insertAs("admin", f.a.assignedProjectId, "2027-04-01", contractId);
      const other = randomUUID();
      await db.sql(
        `insert into public.project_contracts (id, workspace_id, project_id, starts_on, ends_on) values ($1, $2, $3, '2020-01-01', '2020-12-31')`,
        [other, f.a.workspaceId, f.a.assignedProjectId],
      );
      await expect(
        db.asUser(f.a.users.admin, (sql) => sql("update public.project_contracts set renewed_from = $1 where id = $2", [other, r.id])),
      ).rejects.toThrow(/cannot be changed/);
    });

    it("lets a managing manager renew the current contract", async () => {
      const rows = await insertAs("manager", f.a.assignedProjectId, "2027-04-01", contractId);
      expect(rows).toHaveLength(1);
    });

    it("refuses moving a renewal's start to on or before its predecessor", async () => {
      const [r] = await insertAs("admin", f.a.assignedProjectId, "2027-04-01", contractId);
      await db.sql("update public.project_contracts set ends_on = '2026-06-30' where id = $1", [contractId]);
      await expect(
        db.asUser(f.a.users.admin, (sql) => sql("update public.project_contracts set starts_on = '2026-03-01' where id = $1", [r.id])),
      ).rejects.toThrow(/earlier contract of the same project/);
      // Nor may the predecessor move after its renewal.
      await expect(
        db.asUser(f.a.users.admin, (sql) => sql("update public.project_contracts set starts_on = '2027-05-01', ends_on = null where id = $1", [contractId])),
      ).rejects.toThrow(/renewal of this contract starts before it|overlap/);
    });

    it("refuses moving a contract to another project", async () => {
      await expect(
        db.asUser(f.a.users.owner, (sql) =>
          sql("update public.project_contracts set project_id = $1 where id = $2", [f.a.openProjectId, contractId]),
        ),
      ).rejects.toThrow(/cannot move to another project/);
    });

    it("reports a broken contract and still processes the others", async () => {
      const okId = randomUUID();
      await db.sql(
        `insert into public.project_contracts (id, workspace_id, project_id, starts_on, ends_on, renewal, renewal_term_months)
         values ($1, $2, $3, '2026-03-01', '2027-02-28', 'auto', 12)`,
        [okId, f.a.workspaceId, f.a.openProjectId],
      );
      await db.sql(
        "update public.project_contracts set renewal = 'auto', renewal_term_months = 12, ends_on = '2027-02-28' where id = $1",
        [contractId],
      );
      // Broken: its responsible person is in another workspace, which the trigger refuses on the renewal.
      await db.sql(`
        set session_replication_role = replica;
        update public.project_contracts set owner_member_id = '${f.b.memberId}' where id = '${contractId}';
        set session_replication_role = origin;
      `);
      const out = await run("2027-03-01");
      const failed = out.filter((r) => r.action === "failed");
      expect(failed.map((r) => r.contract_id)).toEqual([contractId]);
      expect(failed[0].title).toMatch(/responsible person/);
      expect(out.filter((r) => r.action === "renewed").map((r) => r.project_id)).toEqual([f.a.openProjectId]);
      const audit = await db.sql("select entity_id::text as id from public.audit_log where action = 'contract_renewal_failed'");
      expect(audit).toEqual([{ id: contractId }]);
    });

    it("rolls a contract forward even when a row of another project claimed it before the fix", async () => {
      await db.sql(
        "update public.project_contracts set renewal = 'auto', renewal_term_months = 12, ends_on = '2027-02-28' where id = $1",
        [contractId],
      );
      // A claim written before migration 0016, with triggers off to get past today's checks.
      await db.sql(`
        set session_replication_role = replica;
        insert into public.project_contracts (workspace_id, project_id, starts_on, renewed_from)
          values ('${f.a.workspaceId}', '${f.a.openProjectId}', '2020-01-01', '${contractId}');
        set session_replication_role = origin;
      `);
      const out = await run("2027-03-01");
      expect(out.filter((r) => r.action === "renewed")).toHaveLength(1);
      const successor = await db.sql("select project_id::text as p from public.project_contracts where renewed_from = $1", [contractId]);
      expect(successor).toEqual([{ p: f.a.assignedProjectId }]);
    });
  });

  describe("notices", () => {
    it("creates one notice per contract, kind and milestone", async () => {
      await run("2026-12-01"); // 90 days before the deadline
      await expect(
        db.sql(
          `insert into public.notices (workspace_id, kind, milestone, project_id, contract_id, due_on, title)
           values ($1, 'contract_notice_deadline', 90, $2, $3, '2027-03-01', 'again')`,
          [f.a.workspaceId, f.a.assignedProjectId, contractId],
        ),
      ).rejects.toThrow(/duplicate key/);
    });

    it("keeps read state per person", async () => {
      const [n] = await run("2026-12-01");
      const id = n.notice_id as string;
      await db.asUser(f.a.users.owner, (sql) =>
        sql("update public.notice_reads set read_at = now(), dismissed_at = now() where notice_id = $1", [id]),
      );
      const admin = await db.asUser(f.a.users.admin, (sql) =>
        sql("select read_at, dismissed_at from public.notice_reads where notice_id = $1", [id]),
      );
      expect(admin).toEqual([{ read_at: null, dismissed_at: null }]);
      const owner = await db.asUser(f.a.users.owner, (sql) =>
        sql("select read_at, dismissed_at from public.notice_reads where notice_id = $1", [id]),
      );
      expect(owner[0].read_at).not.toBeNull();
      // An admin cannot change the owner's row, and nobody changes email_status.
      const changed = await db.asUser(f.a.users.admin, (sql) =>
        sql("update public.notice_reads set read_at = null where notice_id = $1 and member_id = $2 returning 1", [
          id,
          f.a.members.owner,
        ]),
      );
      expect(changed).toEqual([]);
      await expect(
        db.asUser(f.a.users.admin, (sql) => sql("update public.notice_reads set email_status = 'sent' where notice_id = $1", [id])),
      ).rejects.toThrow(/permission denied/);
    });

    it("shows a notice only to its recipients", async () => {
      const [n] = await run("2026-12-01");
      const seen = async (user: string) =>
        (await db.asUser(user, (sql) => sql("select id from public.notices where id = $1", [n.notice_id]))).length;
      expect(await seen(f.a.users.owner)).toBe(1);
      expect(await seen(f.a.users.admin)).toBe(1);
      expect(await seen(f.a.users.manager)).toBe(0);
      expect(await seen(f.a.users.member)).toBe(0);
      expect(await seen(f.b.userId)).toBe(0);
    });
  });

  describe("recipients", () => {
    const recipients = async () =>
      (await db.sql("select r::text as id from app.notice_recipients($1) r order by 1", [contractId])).map((r) => r.id);

    it("are the active owners and admins", async () => {
      expect(await recipients()).toEqual([f.a.members.owner, f.a.members.admin].sort());
    });

    it("add the responsible person and leave out archived people", async () => {
      await db.sql("update public.project_contracts set owner_member_id = $1 where id = $2", [f.a.members.member, contractId]);
      await db.sql("update public.members set archived_at = now() where id = $1", [f.a.members.admin]);
      expect(await recipients()).toEqual([f.a.members.owner, f.a.members.member].sort());
    });

    it("add managers of the project when the setting is on", async () => {
      await db.sql("update public.workspaces set notice_managers = true where id = $1", [f.a.workspaceId]);
      expect(await recipients()).toEqual([f.a.members.owner, f.a.members.admin, f.a.members.manager].sort());
    });
  });

  describe("the daily job", () => {
    const notices = () =>
      db.sql("select kind, milestone, due_on::text as due_on from public.notices where workspace_id = $1 order by created_at, kind, milestone", [
        f.a.workspaceId,
      ]);

    it("creates nothing new when run twice on the same date", async () => {
      const first = await run("2027-02-25");
      expect(first.map((r) => [r.kind, r.milestone])).toEqual([["contract_notice_deadline", 7]]);
      expect(first[0].recipients).toBe(2);
      expect(await run("2027-02-25")).toEqual([]);
      expect(await notices()).toHaveLength(1);
      const reads = await db.sql("select count(*)::int as n from public.notice_reads");
      expect(reads[0].n).toBe(2);
    });

    it("creates each milestone once over consecutive days", async () => {
      let day = "2026-11-15";
      while (day <= "2027-04-20") {
        await run(day);
        await run(day);
        day = addDaysTo(day, 1);
      }
      const rows = (await notices()).map((r: Row) => `${r.kind}:${r.milestone}:${r.due_on}`);
      expect(rows).toEqual([
        "contract_notice_deadline:90:2027-03-01",
        "contract_notice_deadline:60:2027-03-01",
        "contract_notice_deadline:30:2027-03-01",
        "contract_notice_deadline:14:2027-03-01",
        "contract_notice_deadline:7:2027-03-01",
        // The deadline day is also 30 days before the end; both are created that day.
        "contract_ending:30:2027-03-31",
        "contract_notice_deadline:0:2027-03-01",
        "contract_ending:7:2027-03-31",
        "contract_expired:1:2027-03-31",
      ]);
    });

    it("skips milestones that are switched off", async () => {
      await db.sql("update public.workspaces set notice_deadline_days = '{14}', notice_end_days = '{}', notice_on_expiry = false where id = $1", [
        f.a.workspaceId,
      ]);
      let day = "2026-11-15";
      while (day <= "2027-04-20") {
        await run(day);
        day = addDaysTo(day, 1);
      }
      expect((await notices()).map((r: Row) => `${r.kind}:${r.milestone}`)).toEqual(["contract_notice_deadline:14"]);
    });

    it("writes nothing on a dry run", async () => {
      const rows = await run("2027-02-25", true);
      expect(rows).toHaveLength(1);
      expect(rows[0].notice_id).toBeNull();
      expect(await notices()).toEqual([]);
    });

    it("rolls an auto contract forward once, the day after it ends", async () => {
      await db.sql(
        "update public.project_contracts set renewal = 'auto', renewal_term_months = 12, ends_on = '2027-02-28', owner_member_id = $2 where id = $1",
        [contractId, f.a.members.member],
      );
      expect((await run("2027-02-28")).filter((r) => r.action === "renewed")).toEqual([]);
      const out = await run("2027-03-01");
      expect(out.filter((r) => r.action === "renewed").map((r) => r.due_on)).toHaveLength(1);
      expect(out.filter((r) => r.kind === "contract_auto_renewed")[0].recipients).toBe(3);
      await run("2027-03-01");
      await run("2027-03-02");
      const rows = await db.sql(
        "select starts_on::text as s, ends_on::text as e, renewal, renewed_from::text as from_id, owner_member_id::text as owner from public.project_contracts where project_id = $1 order by starts_on",
        [f.a.assignedProjectId],
      );
      expect(rows).toEqual([
        { s: "2026-04-01", e: "2027-02-28", renewal: "auto", from_id: null, owner: f.a.members.member },
        { s: "2027-03-01", e: "2028-02-29", renewal: "auto", from_id: contractId, owner: f.a.members.member },
      ]);
      const renewed = await db.sql("select count(*)::int as n from public.notices where kind = 'contract_auto_renewed'");
      expect(renewed[0].n).toBe(1);
    });

    it("catches up an auto contract after missed runs", async () => {
      await db.sql(
        "update public.project_contracts set renewal = 'auto', renewal_term_months = 1, ends_on = '2026-04-30' where id = $1",
        [contractId],
      );
      await run("2026-07-15");
      const rows = await db.sql("select starts_on::text as s, ends_on::text as e from public.project_contracts where project_id = $1 order by starts_on", [
        f.a.assignedProjectId,
      ]);
      expect(rows.map((r) => `${r.s}/${r.e}`)).toEqual([
        "2026-04-01/2026-04-30",
        "2026-05-01/2026-05-31",
        "2026-06-01/2026-06-30",
        "2026-07-01/2026-07-31",
      ]);
      const renewed = await db.sql("select count(*)::int as n from public.notices where kind = 'contract_auto_renewed'");
      expect(renewed[0].n).toBe(1);
    });

    it("processes one workspace and refuses API callers", async () => {
      await run("2026-12-01", false, f.b.workspaceId);
      const a = await db.sql("select count(*)::int as n from public.notices where workspace_id = $1", [f.a.workspaceId]);
      expect(a[0].n).toBe(0);
      await expect(
        db.asUser(f.a.users.owner, (sql) => sql("select * from public.run_contract_notices($1, '2026-12-01', false)", [f.a.workspaceId])),
      ).rejects.toThrow(/permission denied/);
    });
  });
});
