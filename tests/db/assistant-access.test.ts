// What the Ask agent's tools can send to the model, by role. The tools call the report loaders
// with the person's own session; the loaders call these SQL functions and the builders in
// src/domain/reports, and the tools shape the result with src/server/assistant/agents/ask-shape.
// The loaders need a request's cookies, so this test runs the same SQL functions as each person
// and passes the rows through the same builders and shapers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildEfficiencyReport, type EfficiencyProjectSql } from "../../src/domain/reports/efficiency";
import { buildRetainersReport, historyStart, retainerHistories, type RetainerMonthSql } from "../../src/domain/reports/retainers";
import { buildTimeGroups, toTimeEntryRow, type TimeEntrySql, type TimeGroupSql } from "../../src/domain/reports/time";
import { shapeEfficiency, shapeEntries, shapeRetainers, shapeTimeGroups } from "../../src/server/assistant/agents/ask-shape";
import { makeDb, type TestDb } from "./harness";
import { callAs, seedReports, TODAY, type ReportFixture } from "./reports-fixture";

const COST_KEYS = /"(cost|margin|marginPerHour|overAllotmentCost)"/;

describe("Ask tools by role", () => {
  let db: TestDb;
  let f: ReportFixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const range = { from: "2026-08-01", to: "2026-10-31" };
  const filter = { from: range.from, to: range.to };

  async function entriesFor(user: string) {
    const rows = await callAs<TimeEntrySql>(db, user, "report_time_entries", {
      p_ws: f.ws,
      p_from: range.from,
      p_to: range.to,
      p_sort: "date",
      p_desc: true,
      p_limit: 500,
      p_offset: 0,
    });
    return shapeEntries(
      "e2e",
      { rows: rows.map(toTimeEntryRow), total: rows.length ? Number(rows[0].total_count) : 0, totalMinutes: 0, offset: 0 },
      filter,
      "range",
    ) as { entries: { person: string }[] };
  }

  async function retainersFor(user: string) {
    const rows = await callAs<RetainerMonthSql>(db, user, "report_retainer_months", {
      p_ws: f.ws,
      p_from: historyStart("2026-10-01"),
      p_to: "2026-10-31",
    });
    return shapeRetainers("e2e", buildRetainersReport(rows, "2026-10-01", TODAY)) as { retainers: { project: string }[] };
  }

  it("gives a member only their own entries and no money", async () => {
    const shaped = await entriesFor(f.users.member);
    expect(shaped.entries.length).toBeGreaterThan(0);
    expect(new Set(shaped.entries.map((e) => e.person))).toEqual(new Set(["Mia"]));
    expect(JSON.stringify(shaped)).not.toMatch(/billableAmount|Rate|cost/i);

    const groups = await callAs<TimeGroupSql>(db, f.users.member, "report_time_groups", {
      p_ws: f.ws,
      p_from: range.from,
      p_to: range.to,
      p_group1: "person",
    });
    const byPerson = shapeTimeGroups("e2e", buildTimeGroups(groups, filter, "person", null, false), "range") as {
      groups: { person: string }[];
    };
    expect(byPerson.groups.map((g) => g.person)).toEqual(["Mia"]);
    expect(JSON.stringify(byPerson)).not.toMatch(/billableAmount|cost/i);
  });

  it("gives a member no retainer or efficiency rows", async () => {
    expect((await retainersFor(f.users.member)).retainers).toEqual([]);
    const eff = await callAs<EfficiencyProjectSql>(db, f.users.member, "report_efficiency_projects", {
      p_ws: f.ws,
      p_from: range.from,
      p_to: range.to,
    });
    expect(eff).toEqual([]);
  });

  it("gives a manager only the retainers they manage, without cost or margin", async () => {
    const shaped = await retainersFor(f.users.manager);
    expect(shaped.retainers.map((r) => r.project)).toEqual(["Acme retainer"]);
    expect(JSON.stringify(shaped)).not.toMatch(COST_KEYS);
  });

  it("gives a manager efficiency for managed projects only, without cost", async () => {
    const rows = await callAs<EfficiencyProjectSql>(db, f.users.manager, "report_efficiency_projects", {
      p_ws: f.ws,
      p_from: range.from,
      p_to: range.to,
    });
    const retainers = await callAs<RetainerMonthSql>(db, f.users.manager, "report_retainer_months", {
      p_ws: f.ws,
      p_from: historyStart(range.from),
      p_to: range.to,
    });
    const report = buildEfficiencyReport({
      fromMonth: "2026-08-01",
      toMonth: "2026-10-01",
      projects: rows,
      histories: retainerHistories(retainers),
      costVisible: false,
      allProjects: false,
    });
    const shaped = shapeEfficiency("e2e", report) as { clients: { client: string }[] };
    expect(shaped.clients.map((c) => c.client)).toEqual(["Acme"]);
    expect(JSON.stringify(shaped)).not.toMatch(COST_KEYS);
  });

  it("gives an admin every retainer without cost, and an owner cost and margin", async () => {
    const admin = await retainersFor(f.users.admin);
    expect(admin.retainers.length).toBe(2);
    expect(JSON.stringify(admin)).not.toMatch(COST_KEYS);
    const owner = await retainersFor(f.users.owner);
    expect(JSON.stringify(owner)).toMatch(/"cost":"\$/);
    expect(JSON.stringify(owner)).toMatch(/"margin":"/);
  });

  it("gives a person in another workspace nothing", async () => {
    expect((await entriesFor(f.users.outsider)).entries).toEqual([]);
    expect((await retainersFor(f.users.outsider)).retainers).toEqual([]);
  });
});
