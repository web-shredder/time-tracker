import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

// With Invoices, Estimates and Expenses off (the default), every report and API function returns
// exactly what it returned before the invoicing migration: the same seeded workspace is read
// through each function on a database without the migration and on one with it, as each role,
// and the JSON must be identical. Typed billed amounts are written and changed through the app's
// own path (an insert and an update as an admin), since the migration adds a trigger there.

const MIGRATIONS = fileURLToPath(new URL("../../supabase/migrations", import.meta.url));

function migrationsWithout(word: string): string {
  const dir = mkdtempSync(join(tmpdir(), "tt-golden-"));
  for (const f of readdirSync(MIGRATIONS)) {
    if (f.endsWith(".sql") && !f.includes(word)) copyFileSync(join(MIGRATIONS, f), join(dir, f));
  }
  return dir;
}

async function seed(db: TestDb): Promise<Fixture> {
  const f = await seedTwoWorkspaces(db);
  const a = f.a;
  const [t1, t2] = a.taskIds;
  await db.sql(
    `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
       ($1, $2, 'billable', 15000, '2026-01-01'), ($1, $2, 'cost', 6000, '2026-01-01'),
       ($1, $3, 'billable', 12000, '2026-01-01'), ($1, $3, 'cost', 5000, '2026-01-01');
     insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents, rollover_months)
       values ($1, $4, '2026-01-01', 1200, 500000, 1);`.replace(/\$1/g, `'${a.workspaceId}'`).replace(/\$2/g, `'${a.members.member}'`)
      .replace(/\$3/g, `'${a.members.manager}'`).replace(/\$4/g, `'${a.assignedProjectId}'`),
  );
  const days = ["2026-09-03", "2026-09-17", "2026-10-02", "2026-10-21", "2026-11-04", "2026-11-18", "2026-11-25"];
  for (const [i, date] of days.entries()) {
    await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.member, projectId: a.assignedProjectId, taskId: i % 2 ? t1 : t2, date, minutes: 240 + i * 30 });
    await insertEntry(db, { workspaceId: a.workspaceId, memberId: a.members.manager, projectId: a.openProjectId, taskId: t1, date, minutes: 90 + i * 15 });
  }
  // Typed billed amounts through the app's path: an admin inserts two and changes one.
  await db.asUser(a.users.admin, (sql) =>
    sql(
      `insert into public.project_billings (workspace_id, project_id, month, amount_cents, note, created_by)
       values ($1, $2, '2026-10-01', 450000, 'Oct', $4), ($1, $3, '2026-11-01', 210000, 'Nov', $4)`,
      [a.workspaceId, a.assignedProjectId, a.openProjectId, a.members.admin],
    ),
  );
  await db.asUser(a.users.admin, (sql) =>
    sql("update public.project_billings set amount_cents = 460000 where project_id = $1 and month = '2026-10-01'", [a.assignedProjectId]),
  );
  return f;
}

const CALLS: [string, string][] = [
  ["report_retainer_months", "select to_jsonb(r) from public.report_retainer_months($1, '2026-01-01', '2026-12-31') r"],
  ["report_efficiency_projects", "select to_jsonb(r) from public.report_efficiency_projects($1, '2026-01-01', '2026-12-31') r"],
  ["report_capacity", "select to_jsonb(r) from public.report_capacity($1, '2026-09-01', '2026-11-30', 'month') r"],
  ["report_project_budgets", "select to_jsonb(r) from public.report_project_budgets($1, '2026-11-30') r"],
  ["report_budget_projects", "select to_jsonb(r) from public.report_budget_projects($1, '2026-01-01', '2026-12-31') r"],
  ["trend_project_months", "select to_jsonb(r) from public.trend_project_months($1, '2026-01-01', '2026-12-31') r"],
  ["trend_retainer_months", "select to_jsonb(r) from public.trend_retainer_months($1, '2026-01-01', '2026-12-31') r"],
  ["trend_member_months", "select to_jsonb(r) from public.trend_member_months($1, '2026-01-01', '2026-12-31') r"],
  ["trend_capacity", "select to_jsonb(r) from public.trend_capacity($1, '2026-09-01', '2026-11-30', 'month') r"],
  ["project_list", "select to_jsonb(r) from public.project_list($1, '2026-11-15') r"],
  ["project_billings", "select jsonb_build_object('p', project_id, 'm', month, 'a', amount_cents, 'n', note) from public.project_billings where workspace_id = $1 order by project_id, month"],
  ["time_entry_money", "select jsonb_build_object('e', e.entry_date, 'm', e.minutes, 'r', tm.billable_rate_cents, 'b', e.billable) from public.time_entries e left join public.time_entry_money tm on tm.entry_id = e.id where e.workspace_id = $1 order by e.entry_date, e.minutes"],
];

async function snapshot(db: TestDb, f: Fixture): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const role of ["owner", "admin", "manager", "member"] as const) {
    for (const [name, query] of CALLS) {
      try {
        const rows = await db.asUser(f.a.users[role], (sql) => sql(query, [f.a.workspaceId]));
        out[`${role}:${name}`] = rows.map((r) => Object.values(r)[0]);
      } catch (e) {
        out[`${role}:${name}`] = `error: ${(e as Error).message}`;
      }
    }
  }
  // The read API runs as the service role.
  for (const [name, query] of [
    ["api_project_billings", "select to_jsonb(r) from public.api_project_billings($1, '2026-01-01', '2026-12-31') r"],
    ["api_retainer_months", "select to_jsonb(r) from public.api_retainer_months($1, '2026-01-01', '2026-12-31') r"],
  ] as const) {
    const rows = await db.asService((sql) => sql(query, [f.a.workspaceId]));
    out[`service:${name}`] = rows.map((r) => Object.values(r)[0]);
  }
  return out;
}

/**
 * The fixture's ids are random per database, so each is replaced by a name; rows of functions
 * without an order are compared as sorted lists.
 */
function normalize(snap: Record<string, unknown>, f: Fixture): string {
  const ids: [string, string][] = [
    [f.a.workspaceId, "WS"], [f.a.clientId, "CLIENT"], [f.a.openProjectId, "OPEN"], [f.a.assignedProjectId, "RETAINER"],
    ...Object.entries(f.a.members).map(([r, id]) => [id, `M_${r}`] as [string, string]),
    ...f.a.taskIds.map((t, i) => [t, `T${i}`] as [string, string]),
  ];
  const named = (text: string) => ids.reduce((t, [id, name]) => t.split(id).join(name), text);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(snap)) {
    out[k] = Array.isArray(v) ? v.map((row) => named(JSON.stringify(row))).sort() : named(JSON.stringify(v));
  }
  return JSON.stringify(out);
}

describe("with every module off, reports match the app before invoicing", () => {
  // Every migration of this work has "invoic" in its name (0053_invoicing, 0055_invoice_send_recipients).
  const dir = migrationsWithout("invoic");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("returns identical results from each report and API function, for each role", async () => {
    const before = await makeDb({ migrationsDir: dir });
    const after = await makeDb();
    try {
      const fb = await seed(before);
      const fa = await seed(after);
      const sb = normalize(await snapshot(before, fb), fb);
      const sa = normalize(await snapshot(after, fa), fa);
      // The snapshot holds real rows, not only errors.
      expect(sa).toContain("460000");
      expect(sa).toContain("RETAINER");
      expect(sa).toBe(sb);
    } finally {
      await before.close();
      await after.close();
    }
  }, 120_000);
});
