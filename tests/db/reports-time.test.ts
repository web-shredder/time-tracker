import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EntryFilter } from "../../src/domain/reports/filter";
import {
  buildTimeGroups,
  timeEntriesCsv,
  toTimeEntryRow,
  type TimeEntrySql,
  type TimeGroupSql,
} from "../../src/domain/reports/time";
import { makeDb, type TestDb } from "./harness";
import { callAs, seedReports, type ReportFixture } from "./reports-fixture";

describe("Time report", () => {
  let db: TestDb;
  let f: ReportFixture;
  const range: EntryFilter = { from: "2026-08-01", to: "2026-10-31" };

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const args = (filter: EntryFilter) => ({
    p_ws: f.ws,
    p_from: filter.from,
    p_to: filter.to,
    p_client_ids: filter.clientIds ?? null,
    p_project_ids: filter.projectIds ?? null,
    p_task_ids: filter.taskIds ?? null,
    p_member_ids: filter.memberIds ?? null,
    p_billable: filter.billable ?? null,
    p_project_types: filter.projectTypes ?? null,
  });

  const groups = async (user: string, filter: EntryFilter, moneyVisible: boolean) => {
    const rows = await callAs<TimeGroupSql>(db, user, "report_time_groups", {
      ...args(filter),
      p_group1: "client",
      p_group2: "project",
    });
    return buildTimeGroups(rows, filter, "client", "project", moneyVisible);
  };

  const entries = (user: string, filter: EntryFilter, sort = "date", desc = true, limit = 100, offset = 0) =>
    callAs<TimeEntrySql>(db, user, "report_time_entries", {
      ...args(filter),
      p_sort: sort,
      p_desc: desc,
      p_limit: limit,
      p_offset: offset,
    });

  it("groups by client and project for the owner", async () => {
    const g = await groups(f.users.owner, range, true);
    expect(
      g.groups.map((c) => [c.label, c.minutes, c.billableMinutes, c.billableAmountCents, c.children.map((p) => [p.label, p.minutes, p.billableMinutes, p.billableAmountCents])]),
    ).toEqual([
      [
        "Acme",
        2820,
        2620,
        595_000,
        [
          // 700 x 15000 + 300 x 12000 + 900 x 15000 + 300 x 12000 = 31,200,000 cent-minutes
          ["Acme retainer", 2400, 2200, 520_000],
          // 240 x 10000 + 120 x 10000 + 60 x 15000 = 4,500,000
          ["Acme site build", 420, 420, 75_000],
        ],
      ],
      [
        "Birch",
        1540,
        1540,
        308_667, // 18,520,000 / 60 = 308,666.67
        [
          ["Birch launch", 600, 600, 150_000],
          ["Birch retainer", 940, 940, 158_667], // 880 x 10000 + 60 x 12000 = 9,520,000
        ],
      ],
      ["Example Agency", 820, 0, 0, [["Internal ops", 180, 0, 0], ["Time off", 640, 0, 0]]],
    ]);
    expect(g.totals).toMatchObject({ minutes: 5180, billableMinutes: 4160, billableAmountCents: 903_667 });
    expect(g.groups[0].children[1].filter).toEqual({
      ...range,
      clientIds: [f.clients.acme],
      projectIds: [f.projects.acmeSite],
    });
  });

  it("gives a manager amounts on the entries they can see", async () => {
    const g = await groups(f.users.manager, range, true);
    // Acme (both projects managed) is complete; elsewhere only Max's own entries.
    expect(g.groups.map((c) => [c.label, c.minutes, c.billableAmountCents])).toEqual([
      ["Acme", 2820, 595_000],
      ["Birch", 60, 12_000],
      ["Example Agency", 460, 0],
    ]);
  });

  it("gives a member their own entries without amounts", async () => {
    const g = await groups(f.users.member, range, false);
    expect(g.groups.map((c) => [c.label, c.minutes, c.billableMinutes, c.billableAmountCents])).toEqual([
      ["Acme", 120, 120, null],
      ["Birch", 880, 880, null],
      ["Example Agency", 240, 0, null],
    ]);
    const rows = await entries(f.users.member, range);
    expect(rows.every((r) => r.member_id === f.people.mia && r.billable_rate_cents === null)).toBe(true);
  });

  it("sorts and pages the entry list with totals before paging", async () => {
    const page = await entries(f.users.owner, range, "minutes", true, 3, 0);
    expect(page.map((r) => [r.entry_date, r.minutes])).toEqual([
      ["2026-10-05", 900],
      ["2026-08-04", 700],
      ["2026-09-15", 600],
    ]);
    expect([page[0].total_count, page[0].total_minutes]).toEqual([17, 5180]);
    const next = await entries(f.users.owner, range, "minutes", true, 3, 3);
    expect(next.map((r) => r.minutes)).toEqual([480, 400, 300]);
    const byPerson = await entries(f.users.owner, range, "person", false, 2, 0);
    expect(byPerson.map((r) => r.member_name)).toEqual(["Arlo", "Max"]);
  });

  it("filters by billable, project type, client and person", async () => {
    const nonBillable = await entries(f.users.owner, { ...range, billable: false });
    expect([nonBillable.length, nonBillable[0].total_minutes]).toEqual([5, 1020]);
    const timeOff = await entries(f.users.owner, { ...range, projectTypes: ["time_off"] });
    expect(timeOff.map((r) => r.minutes)).toEqual([400, 240]);
    const olive = await entries(f.users.owner, { ...range, clientIds: [f.clients.acme], memberIds: [f.people.olive] }, "date", false);
    expect(olive.map((r) => r.minutes)).toEqual([700, 200, 900, 60]);
    const task = await entries(f.users.owner, { ...range, taskIds: [f.tasks.admin] });
    expect(task.length).toBe(5);
  });

  it("exports CSV that a spreadsheet cannot run as formulas", async () => {
    const rows = await entries(f.users.owner, { ...range, projectIds: [f.projects.acmeSite] }, "date", false);
    expect(timeEntriesCsv(rows.map(toTimeEntryRow), true)).toBe(
      [
        "Date,Client,Project,Task,Task group,Person,Notes,Asana task,Hours,Minutes,Billable,Billable rate,Billable amount",
        "2026-08-06,Acme,Acme site build,Work,,Arlo,Work,,4.00,240,Yes,100.00,400.00",
        "2026-09-11,Acme,Acme site build,Work,,Mia,\"'-1 hour, fixed\",,2.00,120,Yes,100.00,200.00",
        "2026-10-08,Acme,Acme site build,Work,,Olive,'=1+1,,1.00,60,Yes,150.00,150.00",
        "",
      ].join("\r\n"),
    );
  });
});
