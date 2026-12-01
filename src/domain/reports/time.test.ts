import { describe, expect, it } from "vitest";
import { filterFromSearchParams, filterToSearchParams, type EntryFilter } from "./filter";
import { buildTimeGroups, csvCell, timeEntriesCsv, toTimeEntryRow, type TimeEntrySql } from "./time";

describe("csvCell", () => {
  it.each([
    ["plain", "plain"],
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1", "'+1"],
    ["-2", "'-2"],
    ["@cmd", "'@cmd"],
    ["\tx", "'\tx"],
    ["\rx", "\"'\rx\""],
    ["a,b", '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ["two\nlines", '"two\nlines"'],
    [" padded", '" padded"'],
    ["=a,b", "\"'=a,b\""],
  ])("writes %j as %j", (input, output) => {
    expect(csvCell(input)).toBe(output);
  });

  it("writes empty values as empty fields", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(90)).toBe("90");
  });
});

const entry = (over: Partial<TimeEntrySql> = {}): TimeEntrySql => ({
  id: "e1",
  entry_date: "2026-10-05",
  member_id: "m",
  member_name: "Olive",
  client_id: "c",
  client_name: "Acme, Inc.",
  project_id: "p",
  project_name: "Retainer",
  project_type: "retainer",
  task_id: "t",
  task_name: "Work",
  note: "=HYPERLINK(\"x\")",
  minutes: 90,
  billable: true,
  billable_rate_cents: 15_001,
  total_count: 1,
  total_minutes: 90,
  ...over,
});

describe("time entries", () => {
  it("prices each entry and rounds once", () => {
    // 90 x 15,001 / 60 = 22,501.5
    expect(toTimeEntryRow(entry()).billableAmountCents).toBe(22_502);
    expect(toTimeEntryRow(entry({ billable_rate_cents: null })).billableAmountCents).toBeNull();
  });

  it("exports CSV with money only when visible", () => {
    const rows = [toTimeEntryRow(entry())];
    expect(timeEntriesCsv(rows, true)).toBe(
      "Date,Client,Project,Task,Task group,Person,Notes,Asana task,Hours,Minutes,Billable,Billable rate,Billable amount\r\n" +
        '2026-10-05,"Acme, Inc.",Retainer,Work,,Olive,"\'=HYPERLINK(""x"")",,1.50,90,Yes,150.01,225.02\r\n',
    );
    expect(timeEntriesCsv(rows, false).split("\r\n")[0]).toBe("Date,Client,Project,Task,Task group,Person,Notes,Asana task,Hours,Minutes,Billable");
  });

  it("exports the task group and the Asana task of each entry", () => {
    const rows = [
      toTimeEntryRow(entry({ asana_task_gid: "1205", asana_task_name: "Draft, then review" })),
      toTimeEntryRow(entry({ id: "e2", task_id: "other", asana_task_gid: null, asana_task_name: null })),
    ];
    const lines = timeEntriesCsv(rows, false, (taskId) => (taskId === "t" ? "Create" : null)).split("\r\n");
    expect(lines[1]).toBe('2026-10-05,"Acme, Inc.",Retainer,Work,Create,Olive,"\'=HYPERLINK(""x"")","Draft, then review",1.50,90,Yes');
    expect(lines[2]).toBe('2026-10-05,"Acme, Inc.",Retainer,Work,,Olive,"\'=HYPERLINK(""x"")",,1.50,90,Yes');
  });
});

describe("buildTimeGroups", () => {
  const base: EntryFilter = { from: "2026-10-01", to: "2026-10-31", billable: true };
  const rows = [
    { key1: "c1", label1: "Acme", key2: "p1", label2: "Retainer", minutes: 90, billable_minutes: 90, billable_cent_minutes: 1_000_010 },
    { key1: "c1", label1: "Acme", key2: "p2", label2: "Site", minutes: 30, billable_minutes: 0, billable_cent_minutes: 20 },
    { key1: "c2", label1: "Birch", key2: "p3", label2: "Launch", minutes: 60, billable_minutes: 60, billable_cent_minutes: 600_000 },
  ];

  it("nests the second level and sums amounts before rounding", () => {
    const out = buildTimeGroups(rows, base, "client", "project", true);
    expect(out.groups.map((g) => [g.label, g.minutes, g.billableMinutes, g.billableAmountCents])).toEqual([
      ["Acme", 120, 90, 16_667], // (1,000,010 + 20) / 60 = 16,667.17
      ["Birch", 60, 60, 10_000],
    ]);
    expect(out.groups[0].children.map((c) => c.billableAmountCents)).toEqual([16_667, 0]);
    expect(out.totals).toMatchObject({ minutes: 180, billableMinutes: 150, billableAmountCents: 26_667 });
    expect(out.groups[0].children[1].filter).toEqual({ ...base, clientIds: ["c1"], projectIds: ["p2"] });
    expect(out.groups[0].billableFilter).toEqual({ ...base, clientIds: ["c1"], billable: true });
  });

  it("hides amounts from a member", () => {
    const hidden = rows.map((r) => ({ ...r, billable_cent_minutes: null }));
    const out = buildTimeGroups(hidden, base, "client", null, false);
    expect(out.groups.map((g) => g.billableAmountCents)).toEqual([null, null]);
    expect(out.groups[0].children).toEqual([]);
    expect(out.totals.billableAmountCents).toBeNull();
  });
});

describe("entry filter in a URL", () => {
  it("round-trips", () => {
    const filter: EntryFilter = {
      from: "2026-10-01",
      to: "2026-10-31",
      clientIds: ["a", "b"],
      memberIds: ["m"],
      billable: false,
      projectTypes: ["time_off"],
    };
    const params = filterToSearchParams(filter);
    expect(params.toString()).toBe("from=2026-10-01&to=2026-10-31&client=a&client=b&person=m&billable=no&type=time_off");
    expect(filterFromSearchParams(params)).toEqual(filter);
  });
});
