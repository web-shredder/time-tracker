import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importSteps, READ_PHASES, runImport, WRITE_PHASES, type HarvestSource, type ImportDb, type ImportPhase, type ImportResult } from "../../src/server/harvest/import";
import { placeholderEmail } from "../../src/server/harvest/map";
import type { Plan } from "../../src/domain/tasks/plan";
import { standardizeTasks } from "../../src/server/task-standardize";
import { harvestFixture } from "../fixtures/harvest";
import { makeDb, type TestDb } from "./harness";

type Fixture = ReturnType<typeof harvestFixture>;

const TABLES = [
  "clients",
  "tasks",
  "members",
  "projects",
  "retainer_terms",
  "project_rates",
  "project_tasks",
  "project_members",
  "project_member_rates",
  "member_rates",
  "time_entries",
  "time_entry_money",
  "time_entry_costs",
  "audit_log",
] as const;

function sourceOf(f: Fixture): HarvestSource {
  return {
    clients: f.clients,
    tasks: f.tasks,
    users: f.users,
    projects: f.projects,
    taskAssignments: f.taskAssignments,
    userAssignments: f.userAssignments,
    timeEntries: f.timeEntries,
  };
}

describe("runImport", () => {
  let db: TestDb;
  let ws: string;
  let ownerId: string;

  beforeEach(async () => {
    db = await makeDb();
    ws = randomUUID();
    ownerId = randomUUID();
    const userId = randomUUID();
    await db.sql(`
      insert into auth.users (id, email) values ('${userId}', 'owner@example.com');
      insert into public.workspaces (id, name, slug) values ('${ws}', 'Import Workspace', 'import');
      insert into public.members (id, workspace_id, user_id, email, name, role)
        values ('${ownerId}', '${ws}', '${userId}', 'owner@example.com', 'Workspace Owner', 'owner');
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const run = (f: Fixture, dryRun = false, extra: { reconcile?: boolean; batchSize?: number } = {}) =>
    runImport({ query: db.sql }, ws, sourceOf(f), { dryRun, actorMemberId: ownerId, ...extra });

  const rowCounts = async () => {
    const out: Record<string, number> = {};
    for (const t of TABLES) {
      const rows = await db.sql(`select count(*)::int as n from public.${t} where workspace_id = $1`, [ws]);
      out[t] = rows[0].n as number;
    }
    return out;
  };

  const inserted = (r: ImportResult) =>
    Object.fromEntries(Object.entries(r.tables).map(([k, v]) => [k, v.inserted]));

  const moneyByHarvestId = async () => {
    const rows = await db.sql(
      `select e.harvest_id::int as h, m.billable_rate_cents as b, c.cost_rate_cents as c
       from public.time_entries e
       join public.time_entry_money m on m.entry_id = e.id
       join public.time_entry_costs c on c.entry_id = e.id
       where e.workspace_id = $1 order by e.harvest_id`,
      [ws],
    );
    return rows.map((r) => [r.h, r.b, r.c]);
  };

  const expectedMoney = (f: Fixture, skip: number[] = []) =>
    f.timeEntries
      .filter((e) => !skip.includes(e.id))
      .map((e) => [e.id, Math.round((e.billable_rate ?? 0) * 100), Math.round((e.cost_rate ?? 0) * 100)]);

  it("inserts every record on the first run", async () => {
    const f = harvestFixture();
    const result = await run(f);
    expect(inserted(result)).toEqual({
      clients: 2,
      tasks: 3,
      members: 2,
      projects: 4,
      retainer_terms: 1,
      project_rates: 2,
      project_tasks: 7,
      project_members: 8,
      project_member_rates: 2,
      member_rates: 6,
      time_entries: 12,
      time_entry_money: 12,
      time_entry_costs: 12,
    });
    expect(result.tables.members.updated).toBe(1);
    expect(result.skippedLocked).toBe(0);

    const members = await db.sql(
      `select email::text, name, role, user_id, weekly_capacity_minutes as cap, archived_at is not null as archived, harvest_id::int as h
       from public.members where workspace_id = $1 order by harvest_id`,
      [ws],
    );
    expect(members).toEqual([
      { email: "owner@example.com", name: "Workspace Owner", role: "owner", user_id: expect.any(String), cap: 2400 * 1, archived: false, h: 301 },
      { email: "blair@example.com", name: "Blair Example", role: "member", user_id: null, cap: 1800, archived: false, h: 302 },
      { email: "casey@example.com", name: "Casey Example", role: "member", user_id: null, cap: 1200, archived: true, h: 303 },
    ]);

    const projects = await db.sql(
      `select harvest_id::int as h, type::text, budget_minutes, budget_cents::int as cents, archived_at is not null as archived
       from public.projects where workspace_id = $1 order by harvest_id`,
      [ws],
    );
    expect(projects).toEqual([
      { h: 401, type: "retainer", budget_minutes: null, cents: null, archived: false },
      { h: 402, type: "internal", budget_minutes: null, cents: null, archived: false },
      { h: 403, type: "fixed_fee", budget_minutes: null, cents: 1000000, archived: false },
      { h: 404, type: "hourly", budget_minutes: 3000, cents: null, archived: true },
    ]);

    const terms = await db.sql(
      `select effective_from::text as d, monthly_minutes as m, monthly_fee_cents as fee from public.retainer_terms where workspace_id = $1`,
      [ws],
    );
    expect(terms).toEqual([{ d: "2026-01-01", m: 1200, fee: null }]);

    const rates = await db.sql(
      `select m.harvest_id::int as h, r.kind::text, r.cents, r.effective_from::text as d
       from public.member_rates r join public.members m on m.id = r.member_id
       where r.workspace_id = $1 order by m.harvest_id, r.kind`,
      [ws],
    );
    expect(rates).toEqual([
      { h: 301, kind: "billable", cents: 15000, d: "2026-02-02" },
      { h: 301, kind: "cost", cents: 5000, d: "2026-02-02" },
      { h: 302, kind: "billable", cents: 12000, d: "2026-02-03" },
      { h: 302, kind: "cost", cents: 4000, d: "2026-02-03" },
      { h: 303, kind: "billable", cents: 10000, d: "2025-06-01" },
      { h: 303, kind: "cost", cents: 3000, d: "2025-06-01" },
    ]);

    const entry = await db.sql(
      `select minutes, note, source::text, starts_at, ends_at, billable from public.time_entries
       where workspace_id = $1 and harvest_id in (503, 510) order by harvest_id`,
      [ws],
    );
    expect(entry).toEqual([
      { minutes: 6, note: "Quick edit", source: "import", starts_at: null, ends_at: null, billable: true },
      { minutes: 30, note: "", source: "import", starts_at: null, ends_at: null, billable: true },
    ]);

    expect(await moneyByHarvestId()).toEqual(expectedMoney(f));

    const audit = await db.sql(
      `select action, actor_member_id, detail from public.audit_log where workspace_id = $1`,
      [ws],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].action).toBe("harvest_import");
    expect(audit[0].actor_member_id).toBe(ownerId);
    expect((audit[0].detail as { tables: Record<string, { inserted: number }> }).tables.time_entries.inserted).toBe(12);
  });

  it("reports zero inserts and keeps row counts on a second run of the same data", async () => {
    const f = harvestFixture();
    await run(f);
    const before = await rowCounts();
    const second = await run(f);
    for (const [table, c] of Object.entries(second.tables)) {
      expect({ table, inserted: c.inserted, updated: c.updated }).toEqual({ table, inserted: 0, updated: 0 });
    }
    const after = await rowCounts();
    expect(after).toEqual({ ...before, audit_log: before.audit_log + 1 });
    expect(await moneyByHarvestId()).toEqual(expectedMoney(f));
  });

  it("updates a changed entry in place on a second run", async () => {
    const f = harvestFixture();
    await run(f);
    const [{ id: entryId }] = await db.sql(
      `select id from public.time_entries where workspace_id = $1 and harvest_id = 507`,
      [ws],
    );
    const changed = harvestFixture();
    const e = changed.timeEntries.find((x) => x.id === 507)!;
    e.hours = 3.5;
    e.notes = "Page copy, second draft";

    const second = await run(changed);
    expect(second.tables.time_entries).toEqual({ inserted: 0, updated: 1, skipped: 0 });
    const rows = await db.sql(
      `select id, minutes, note from public.time_entries where workspace_id = $1 and harvest_id = 507`,
      [ws],
    );
    expect(rows).toEqual([{ id: entryId, minutes: 210, note: "Page copy, second draft" }]);
    expect((await rowCounts()).time_entries).toBe(12);
    expect(await moneyByHarvestId()).toEqual(expectedMoney(f));
  });

  it("skips and counts an entry dated in a locked month", async () => {
    await db.sql(`insert into public.month_locks (workspace_id, month) values ('${ws}', '2026-03-01')`);
    const f = harvestFixture();
    const result = await run(f);
    expect(result.skippedLocked).toBe(1);
    expect(result.tables.time_entries).toEqual({ inserted: 11, updated: 0, skipped: 1 });
    expect((await rowCounts()).time_entries).toBe(11);
    expect(await moneyByHarvestId()).toEqual(expectedMoney(f, [508]));
  });

  it("skips and counts a zero-hour entry", async () => {
    const f = harvestFixture();
    f.timeEntries[0].hours = 0;
    const result = await run(f);
    expect(result.skippedZeroHours).toBe(1);
    expect(result.tables.time_entries).toEqual({ inserted: 11, updated: 0, skipped: 1 });
  });

  it("changes no table on a dry run", async () => {
    const before = await rowCounts();
    const result = await run(harvestFixture(), true);
    expect(result.dryRun).toBe(true);
    expect(result.tables.time_entries.inserted).toBe(12);
    expect(await rowCounts()).toEqual(before);
  });

  it("sends one statement per batch, not one per record", async () => {
    const f = harvestFixture();
    const result = await run(f);
    const small = await (async () => {
      const other = await makeDb();
      try {
        await other.sql(`
          insert into public.workspaces (id, name, slug) values ('${ws}', 'Import Workspace', 'import');
        `);
        return await runImport({ query: other.sql }, ws, sourceOf(harvestFixture()), { dryRun: false, batchSize: 5 });
      } finally {
        await other.close();
      }
    })();
    // In batches of 5, 12 entries, their 12 money rows and their 12 cost rows take 3 statements
    // each instead of 1, and 7 project tasks, 8 project members and 6 member rates take 2 each
    // instead of 1.
    expect(small.statements - result.statements).toBe(2 + 2 + 2 + 1 + 1 + 1);
    // 42 before the read of merged tasks (migration 0021) was added; one more for the workspace
    // import lock (migration 0041).
    expect(result.statements).toBeLessThan(44);
    expect(small.tables.time_entries.inserted).toBe(12);
    expect(small.tables.time_entry_money.inserted).toBe(12);
    expect(small.tables.time_entry_costs.inserted).toBe(12);
  });

  it("imports an entry over 24 hours whole, and skips one over a week", async () => {
    const f = harvestFixture();
    f.timeEntries[0].hours = 35;
    f.timeEntries[1].hours = 170;
    const result = await run(f);
    expect(result.overOneDay).toBe(1);
    expect(result.tables.time_entries).toEqual({ inserted: 11, updated: 0, skipped: 1 });
    expect(result.skipped).toEqual([{ table: "time_entries", harvest_id: 502, reason: "over_one_week", hours: 170, date: "2026-02-03" }]);
    const rows = await db.sql(`select minutes from public.time_entries where workspace_id = $1 and harvest_id = 501`, [ws]);
    expect(rows).toEqual([{ minutes: 2100 }]);
  });

  it("still refuses an entry over 24 hours that a person enters", async () => {
    const [{ id: memberId }] = await db.sql(`select id from public.members where workspace_id = $1`, [ws]);
    await run(harvestFixture());
    const [{ project_id, task_id }] = await db.sql(
      `select project_id, task_id from public.time_entries where workspace_id = $1 limit 1`,
      [ws],
    );
    await expect(
      db.sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, billable)
         values ($1, $2, $3, $4, '2026-05-01', 1441, true)`,
        [ws, memberId, project_id, task_id],
      ),
    ).rejects.toThrow(/time_entries_minutes_check/);
  });

  it("skips and lists a running timer", async () => {
    const f = harvestFixture();
    f.timeEntries[2].is_running = true;
    const result = await run(f);
    expect(result.skippedRunning).toBe(1);
    expect(result.skipped.map((s) => [s.harvest_id, s.reason])).toEqual([[503, "running_timer"]]);
  });

  it("imports entries by deactivated people and on archived projects and tasks, and Harvest-locked entries", async () => {
    const f = harvestFixture();
    f.tasks[1].is_active = false;
    for (const e of f.timeEntries) e.is_locked = true;
    const result = await run(f);
    // Project 404 is archived; person 303 is deactivated; task 202 is archived.
    expect(result.tables.time_entries.inserted).toBe(12);
    const archived = await db.sql(
      `select count(*)::int as n from public.time_entries e join public.projects p on p.id = e.project_id
       where e.workspace_id = $1 and p.archived_at is not null`,
      [ws],
    );
    expect(archived[0].n).toBe(2);
    expect((await db.sql(`select count(*)::int as n from public.month_locks where workspace_id = $1`, [ws]))[0].n).toBe(0);
  });

  it("keeps the entry's billable flag when the task assignment says otherwise", async () => {
    const f = harvestFixture();
    f.timeEntries[0].billable = false; // task 201 on project 401 is billable
    await run(f);
    const rows = await db.sql(`select billable from public.time_entries where workspace_id = $1 and harvest_id = 501`, [ws]);
    expect(rows).toEqual([{ billable: false }]);
  });

  it("gives people with no email or a shared email their own member with a placeholder address", async () => {
    const f = harvestFixture();
    f.users[2].email = "blair@example.com"; // inactive, shares an email with active person 302
    f.users.push({ ...f.users[1], id: 304, first_name: "Drew", email: "" });
    f.timeEntries.push({ ...f.timeEntries[3], id: 513, user: { id: 304, name: "" } });
    const result = await run(f);
    expect(result.tables.members.skipped).toBe(0);
    const members = await db.sql(
      `select harvest_id::int as h, email::text from public.members where workspace_id = $1 and harvest_id is not null order by harvest_id`,
      [ws],
    );
    expect(members).toEqual([
      { h: 301, email: "owner@example.com" },
      { h: 302, email: "blair@example.com" },
      { h: 303, email: placeholderEmail(303) },
      { h: 304, email: placeholderEmail(304) },
    ]);
    expect(result.tables.time_entries.inserted).toBe(13);
    const second = await run(f);
    expect(second.tables.members).toEqual({ inserted: 0, updated: 0, skipped: 0 });
  });

  it("aborts and writes nothing when the connection loses the transaction", async () => {
    let statements = 0;
    const flaky: ImportDb = {
      query: async (query, params) => {
        statements++;
        // After a few statements the session is replaced: the open transaction and its
        // app.importing setting are gone, and later statements run on their own.
        if (statements === 8) await db.sql("rollback");
        return db.sql(query, params);
      },
    };
    await expect(runImport(flaky, ws, sourceOf(harvestFixture()), { dryRun: false })).rejects.toThrow(/connection changed/);
    const counts = await rowCounts();
    expect(counts.clients + counts.tasks + counts.projects + counts.time_entries).toBe(0);
  });

  it("reconciles every Harvest entry with the database, in minutes", async () => {
    const f = harvestFixture();
    f.timeEntries[0].hours = 0;
    f.timeEntries[1].hours = 1.01; // 60.6 minutes, stored as 61
    const result = await run(f, true, { reconcile: true });
    const rec = result.reconciliation!;
    expect(rec.counts.find((c) => c.table === "time_entries")).toEqual({ table: "time_entries", harvest: 12, database: 11 });
    expect(rec.missing).toEqual([{ table: "time_entries", harvest_id: 501, reason: "zero_hours", hours: 0, date: "2026-02-02" }]);
    const harvestMinutes = f.timeEntries.reduce((s, e) => s + e.hours * 60, 0);
    expect(rec.total.harvest / 10).toBeCloseTo(harvestMinutes, 6);
    expect(rec.total.rounding).toBe(4); // 0.4 minutes
    expect(rec.total.missing).toBe(0);
    expect(rec.total.unexplained).toBe(0);
    expect(rec.total.database - rec.total.harvest).toBe(rec.total.rounding - rec.total.missing + rec.total.unexplained);
    expect(rec.byYear.map((y) => y.key)).toEqual(["2026"]);
    expect(rec.byPerson.map((p) => p.key).sort()).toEqual(["301", "302"]);
    expect(rec.byClient.reduce((s, c) => s + c.harvest, 0)).toBe(rec.total.harvest);
    expect(rec.differing).toEqual([]);
    expect(rec.entriesWithoutMoney).toBe(0);
    // The dry run rolled back after reconciling.
    expect((await rowCounts()).time_entries).toBe(0);
  });

  it("keeps the standard tasks when it runs again after standardization", async () => {
    const f = harvestFixture();
    await run(f);
    const plan: Plan = {
      tasks: {
        Strategy: { client: "account-strategy", confidence: "clear" },
        Writing: { client: "content-writing", confidence: "clear" },
        Admin: { client: "project-management", internal: "admin-and-operations", confidence: "clear" },
      },
      fallback: { client: "project-management", internal: "admin-and-operations", time_off: "vacation" },
    };
    await standardizeTasks({ query: db.sql }, { workspaceId: ws, plan, dryRun: false });
    const tasksOf = () =>
      db.sql(
        `select e.harvest_id::int as h, t.name, o.name as original from public.time_entries e
         join public.tasks t on t.id = e.task_id left join public.tasks o on o.id = e.original_task_id
         where e.workspace_id = $1 order by e.harvest_id`,
        [ws],
      );
    const before = await tasksOf();
    expect(before.every((r) => r.original !== null)).toBe(true);

    // A new entry on an old task, and a changed note on an existing one.
    const extra = structuredClone(f.timeEntries[0]);
    extra.id = 999;
    f.timeEntries.push(extra);
    f.timeEntries[1].notes = "Changed in Harvest";
    await run(f);

    const after = await tasksOf();
    expect(after.filter((r) => r.h !== 999)).toEqual(before);
    const added = after.find((r) => r.h === 999)!;
    expect(added.name).toBe(before.find((r) => r.h === f.timeEntries[0].id)!.name);
    expect(added.original).not.toBeNull();
    const oldTasks = await db.sql(
      "select count(*)::int as n from public.tasks where workspace_id = $1 and harvest_id is not null and archived_at is null",
      [ws],
    );
    expect(oldTasks).toEqual([{ n: 0 }]);
    const oldLinks = await db.sql(
      `select count(*)::int as n from public.project_tasks pt join public.tasks t on t.id = pt.task_id
       join public.projects p on p.id = pt.project_id
       where pt.workspace_id = $1 and not t.is_standard and p.archived_at is null`,
      [ws],
    );
    expect(oldLinks).toEqual([{ n: 0 }]);
  });
});

describe("runImport progress", () => {
  it("reports each Harvest list and each table, in order, with counts", async () => {
    const db = await makeDb();
    const ws = randomUUID();
    await db.sql(`insert into public.workspaces (id, name, slug) values ('${ws}', 'Progress Workspace', 'progress')`);
    const phases: ImportPhase[] = [];
    const importDb: ImportDb = { query: (sql, params) => db.sql(sql, params ?? []) };
    // The real source pages through Harvest; async lists make runImport read them as it would.
    async function* paged<T>(items: T[]) {
      yield* items;
    }
    const lists = sourceOf(harvestFixture()) as unknown as Record<string, unknown[]>;
    const source = Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, paged(v)])) as unknown as HarvestSource;
    await runImport(importDb, ws, source, { dryRun: true, onPhase: (p) => void phases.push(p) });
    const steps = importSteps({ readsHarvest: true });
    expect(phases).toHaveLength(steps);
    expect(phases.map((p) => p.step)).toEqual(Array.from({ length: steps }, (_, i) => i + 1));
    expect(phases.slice(0, READ_PHASES.length).map((p) => p.name)).toEqual([...READ_PHASES]);
    expect(phases.slice(READ_PHASES.length).map((p) => p.name)).toEqual([...WRITE_PHASES]);
    const entries = phases.find((p) => p.kind === "write" && p.name === "time_entries");
    expect(entries?.kind === "write" && entries.counts && entries.counts.inserted).toBeGreaterThan(0);
    const read = phases.find((p) => p.kind === "read" && p.name === "timeEntries");
    expect(read?.kind === "read" && read.records).toBe(harvestFixture().timeEntries.length);
    await db.close();
  });
});
