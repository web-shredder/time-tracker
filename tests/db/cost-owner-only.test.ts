// Cost rates are salary-derived, so only an owner may read or write anything that reveals one:
// member_rates rows of kind 'cost', the per-entry cost rate (time_entry_costs), and every figure
// computed from cost (cost, margin, margin per hour, over-allotment cost). An admin keeps billable
// rates, fees and billable amounts. Migration 0012.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { costVisibleTo } from "../../src/domain/reports/cost";
import { monthEndOf } from "../../src/domain/reports/dates";
import { buildEfficiencyReport, type EfficiencyProjectSql } from "../../src/domain/reports/efficiency";
import { buildRetainersReport, historyStart, retainerHistories, type RetainerMonthSql } from "../../src/domain/reports/retainers";
import { timeEntriesCsv, toTimeEntryRow, type TimeEntrySql } from "../../src/domain/reports/time";
import { makeDb, type Row, type TestDb } from "./harness";
import { callAs, seedReports, TODAY, type ReportFixture } from "./reports-fixture";

const REFUSED = /row-level security|permission denied/;
const NON_OWNERS = ["admin", "manager", "member"] as const;
type Who = "owner" | (typeof NON_OWNERS)[number];

class Rollback extends Error {}

describe("cost is owner only", () => {
  let db: TestDb;
  let f: ReportFixture;
  let entryCount: number;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
    const rows = await db.sql("select count(*)::int as n from public.time_entries where workspace_id = $1", [f.ws]);
    entryCount = rows[0].n as number;
  });
  afterAll(async () => {
    await db.close();
  });

  const as = (who: Who, query: string, params: unknown[] = []) => db.asUser(f.users[who], (sql) => sql(query, params));

  /** Runs query as who inside a transaction that is always rolled back, and returns its rows. */
  const tryAs = async (who: Who, query: string, params: unknown[] = []): Promise<Row[]> => {
    let out: Row[] = [];
    try {
      await db.asUser(f.users[who], async (sql) => {
        out = await sql(query, params);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    return out;
  };

  const n = async (who: Who, from: string) => (await as(who, `select count(*)::int as n from ${from}`, [f.ws]))[0].n as number;

  const range = { p_from: "2026-08-01", p_to: "2026-10-31" };

  const efficiencyRows = (who: Who) =>
    callAs<EfficiencyProjectSql>(db, f.users[who], "report_efficiency_projects", { p_ws: f.ws, ...range });
  const retainerRows = (who: Who, from = range.p_from) =>
    callAs<RetainerMonthSql>(db, f.users[who], "report_retainer_months", { p_ws: f.ws, p_from: from, p_to: range.p_to });

  const efficiency = async (who: Who, costVisible: boolean) =>
    buildEfficiencyReport({
      fromMonth: "2026-08-01",
      toMonth: "2026-10-01",
      projects: await efficiencyRows(who),
      histories: retainerHistories(await retainerRows(who, historyStart("2026-08-01"))),
      costVisible,
    });
  const retainers = async (who: Who) =>
    buildRetainersReport(
      await callAs<RetainerMonthSql>(db, f.users[who], "report_retainer_months", {
        p_ws: f.ws,
        p_from: historyStart("2026-10-01"),
        p_to: monthEndOf("2026-10-01"),
      }),
      "2026-10-01",
      TODAY,
    );

  describe("member_rates of kind cost", () => {
    it("an owner reads them", async () => {
      expect(await n("owner", "public.member_rates where workspace_id = $1 and kind = 'cost'")).toBe(5);
    });

    for (const who of NON_OWNERS) {
      it(`a ${who} selects zero`, async () => {
        expect(await n(who, "public.member_rates where workspace_id = $1 and kind = 'cost'")).toBe(0);
      });

      it(`a ${who} cannot insert one`, async () => {
        await expect(
          tryAs(
            who,
            `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
             values ($1, $2, 'cost', 1, '2030-01-01')`,
            [f.ws, f.people.mia],
          ),
        ).rejects.toThrow(REFUSED);
      });

      it(`a ${who} cannot update or delete one`, async () => {
        expect(await tryAs(who, "update public.member_rates set cents = 1 where kind = 'cost' returning id")).toEqual([]);
        expect(await tryAs(who, "delete from public.member_rates where kind = 'cost' returning id")).toEqual([]);
      });
    }

    it("an admin cannot turn a billable rate into a cost rate", async () => {
      await expect(
        tryAs("admin", "update public.member_rates set kind = 'cost', effective_from = '2030-01-01' where kind = 'billable' returning id"),
      ).rejects.toThrow(REFUSED);
    });

    it("an owner inserts, updates and deletes one", async () => {
      const rows = await tryAs(
        "owner",
        `with i as (
           insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
           values ($1, $2, 'cost', 1, '2030-01-01') returning id
         ),
         u as (update public.member_rates set cents = 2 where kind = 'cost' and member_id = $2 returning id),
         d as (delete from public.member_rates where kind = 'cost' and member_id = $3 returning id)
         select (select count(*) from i)::int as i, (select count(*) from u)::int as u, (select count(*) from d)::int as d`,
        [f.ws, f.people.mia, f.people.arlo],
      );
      expect(rows[0]).toEqual({ i: 1, u: 1, d: 1 });
    });
  });

  describe("cost rate per entry", () => {
    it("an owner reads every entry's cost rate", async () => {
      expect(await n("owner", "public.time_entry_costs where workspace_id = $1")).toBe(entryCount);
    });

    for (const who of NON_OWNERS) {
      it(`a ${who} selects zero rows from time_entry_costs`, async () => {
        expect(await n(who, "public.time_entry_costs where workspace_id = $1")).toBe(0);
      });
    }

    for (const who of ["owner", ...NON_OWNERS] as const) {
      it(`time_entry_money holds no cost column for a ${who}`, async () => {
        await expect(as(who, "select cost_rate_cents from public.time_entry_money")).rejects.toThrow(/does not exist/);
      });
    }

    it("nobody signed in writes time_entry_costs directly", async () => {
      for (const who of ["owner", "admin"] as const) {
        await expect(tryAs(who, "update public.time_entry_costs set cost_rate_cents = 1")).rejects.toThrow(REFUSED);
        await expect(tryAs(who, "delete from public.time_entry_costs")).rejects.toThrow(REFUSED);
      }
    });
  });

  describe("report functions", () => {
    it("only an owner is shown cost", () => {
      expect(costVisibleTo("owner")).toBe(true);
      for (const who of NON_OWNERS) expect(costVisibleTo(who)).toBe(false);
    });

    it("give an owner cost, margin and margin per hour", async () => {
      expect((await efficiencyRows("owner")).every((r) => typeof r.cost_cent_minutes === "number")).toBe(true);
      expect((await retainerRows("owner")).every((r) => typeof r.cost_cent_minutes === "number")).toBe(true);
      const e = await efficiency("owner", costVisibleTo("owner"));
      expect(e.clients.length).toBeGreaterThan(0);
      for (const c of e.clients) {
        expect(typeof c.costCents).toBe("number");
        expect(typeof c.marginCents).toBe("number");
        expect(typeof c.marginPerHourCents).toBe("number");
        expect(typeof c.overAllotmentCostCents).toBe("number");
      }
      const r = await retainers("owner");
      expect(r.rows.every((row) => typeof row.costCents === "number" && typeof row.marginCents === "number")).toBe(true);
    });

    for (const who of NON_OWNERS) {
      it(`return null cost, margin and margin per hour to a ${who}`, async () => {
        for (const r of await efficiencyRows(who)) expect(r.cost_cent_minutes).toBeNull();
        for (const r of await retainerRows(who)) expect(r.cost_cent_minutes).toBeNull();
        const entries = await as(
          who,
          "select cost_rate_cents from app.report_entries($1, '2026-08-01', '2026-10-31')",
          [f.ws],
        );
        for (const r of entries) expect(r.cost_rate_cents).toBeNull();
        // Null even if the screen asked for cost: the figures come from the database.
        for (const visible of [costVisibleTo(who), true]) {
          for (const c of (await efficiency(who, visible)).clients) {
            expect([c.costCents, c.marginCents, c.marginPerHourCents, c.overAllotmentCostCents]).toEqual([null, null, null, null]);
          }
        }
        for (const row of (await retainers(who)).rows) {
          expect([row.costCents, row.marginCents]).toEqual([null, null]);
        }
      });
    }

    it("sort clients by fee per hour for a non-owner", async () => {
      const clients = (await efficiency("admin", costVisibleTo("admin"))).clients;
      const rates = clients.map((c) => c.effectiveHourlyRateCents ?? Infinity);
      expect(rates).toEqual([...rates].sort((a, b) => a - b));
    });

    for (const who of ["owner", ...NON_OWNERS] as const) {
      it(`give the Time report and its export no cost column for a ${who}`, async () => {
        const rows = await callAs<TimeEntrySql>(db, f.users[who], "report_time_entries", { p_ws: f.ws, ...range });
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) expect(Object.keys(r).filter((k) => /cost|margin/i.test(k))).toEqual([]);
        const groups = await callAs<Row>(db, f.users[who], "report_time_groups", { p_ws: f.ws, ...range, p_group1: "client" });
        for (const g of groups) expect(Object.keys(g).filter((k) => /cost|margin/i.test(k))).toEqual([]);
        const csv = timeEntriesCsv(rows.map(toTimeEntryRow), who !== "member");
        expect(csv.split("\r\n")[0]).not.toMatch(/cost|margin/i);
      });
    }
  });

  describe("an admin keeps billable money", () => {
    it("reads billable member rates and every entry's billable rate", async () => {
      expect(await n("admin", "public.member_rates where workspace_id = $1 and kind = 'billable'")).toBe(4);
      const money = await as(
        "admin",
        "select count(*)::int as n, sum(billable_rate_cents)::int as total from public.time_entry_money where workspace_id = $1",
        [f.ws],
      );
      expect(money[0].n).toBe(entryCount);
      expect(money[0].total).toBeGreaterThan(0);
    });

    it("adds a billable rate", async () => {
      const rows = await tryAs(
        "admin",
        `insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
         values ($1, $2, 'billable', 1, '2030-01-01') returning id`,
        [f.ws, f.people.mia],
      );
      expect(rows).toHaveLength(1);
    });

    it("gets the owner's fees and billable amounts", async () => {
      const pick = (rows: Row[], cols: string[]) => rows.map((r) => cols.map((c) => r[c]));
      const eff = ["project_id", "minutes", "billable_minutes", "billable_cent_minutes"];
      expect(pick(await callAs(db, f.users.admin, "report_efficiency_projects", { p_ws: f.ws, ...range }), eff)).toEqual(
        pick(await callAs(db, f.users.owner, "report_efficiency_projects", { p_ws: f.ws, ...range }), eff),
      );
      const ret = ["project_id", "month", "monthly_fee_cents", "minutes"];
      expect(pick(await callAs(db, f.users.admin, "report_retainer_months", { p_ws: f.ws, ...range }), ret)).toEqual(
        pick(await callAs(db, f.users.owner, "report_retainer_months", { p_ws: f.ws, ...range }), ret),
      );
      const entries = await callAs<TimeEntrySql>(db, f.users.admin, "report_time_entries", { p_ws: f.ws, ...range });
      expect(entries.every((r) => typeof r.billable_rate_cents === "number")).toBe(true);
      const e = await efficiency("admin", costVisibleTo("admin"));
      expect(e.clients.every((c) => c.feeCents > 0)).toBe(true);
    });
  });

  describe("policies and grants", () => {
    const policies = async (table: string) =>
      db.sql(
        `select policyname, cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') as text
         from pg_policies where schemaname = 'public' and tablename = $1`,
        [table],
      );

    it("no policy on time_entry_costs admits anyone but an owner", async () => {
      const rows = await policies("time_entry_costs");
      expect(rows.map((r) => r.cmd)).toEqual(["SELECT"]);
      for (const r of rows) {
        expect(r.text).toMatch(/'owner'/);
        expect(r.text).not.toMatch(/admin|manager|member_in|manages_project/);
      }
    });

    it("every member_rates policy that admits an admin or manager is limited to billable rows", async () => {
      const rows = await policies("member_rates");
      expect(rows.length).toBe(4);
      for (const r of rows) {
        const text = r.text as string;
        if (/admin|manager/.test(text)) expect(text, r.policyname as string).toMatch(/kind = 'billable'/);
      }
    });

    it("the only columns holding cost are time_entry_costs.cost_rate_cents and usage_entry_costs.cost_cents", async () => {
      const rows = await db.sql(
        `select table_name || '.' || column_name as col from information_schema.columns
         where table_schema = 'public' and column_name ilike '%cost%' order by 1`,
      );
      expect(rows.map((r) => r.col)).toEqual(["time_entry_costs.cost_rate_cents", "usage_entry_costs.cost_cents"]);
    });

    it("authenticated may only select time_entry_costs, and anon nothing", async () => {
      const rows = await db.sql(
        `select p, has_table_privilege('authenticated', 'public.time_entry_costs', p) as auth,
           has_table_privilege('anon', 'public.time_entry_costs', p) as anon
         from unnest(array['select', 'insert', 'update', 'delete']) p`,
      );
      expect(rows).toEqual([
        { p: "select", auth: true, anon: false },
        { p: "insert", auth: false, anon: false },
        { p: "update", auth: false, anon: false },
        { p: "delete", auth: false, anon: false },
      ]);
    });
  });
});
