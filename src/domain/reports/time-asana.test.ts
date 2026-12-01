import { describe, expect, it } from "vitest";
import { filterFromSearchParams, filterToSearchParams, type EntryFilter } from "./filter";
import {
  buildTimeGroups,
  buildUsageGroups,
  groupEntryRows,
  narrowFilter,
  NO_ASANA_TASK,
  sortEntryRows,
  usageMatches,
  type TimeEntrySql,
  type UsageRowSql,
} from "./time";

const base: EntryFilter = { from: "2026-11-01", to: "2026-11-30" };

const entry = (over: Partial<TimeEntrySql>): TimeEntrySql => ({
  id: "e",
  entry_date: "2026-11-03",
  member_id: "m1",
  member_name: "Casey Example",
  client_id: "c1",
  client_name: "Example Client A",
  project_id: "p1",
  project_name: "Retainer",
  project_type: "retainer",
  task_id: "t1",
  task_name: "Content writing",
  note: "",
  minutes: 60,
  billable: true,
  billable_rate_cents: 15000,
  total_count: 0,
  total_minutes: 0,
  asana_task_gid: null,
  asana_task_name: null,
  ...over,
});

describe("Asana task in the Time report", () => {
  const rows = [
    entry({ id: "a", minutes: 90, asana_task_gid: "301", asana_task_name: "Write the brief" }),
    entry({ id: "b", minutes: 30, asana_task_gid: "301", asana_task_name: "Write the brief", billable: false, billable_rate_cents: 0 }),
    entry({ id: "c", minutes: 45, asana_task_gid: "302", asana_task_name: "Audit title tags", member_id: "m2", member_name: "Jordan Example" }),
    entry({ id: "d", minutes: 120 }),
  ];

  it("groups minutes, billable minutes and cent-minutes by Asana task, with no task last", () => {
    const sql = groupEntryRows(rows, "asana_task", null);
    expect(sql.map((r) => [r.key1, r.label1, r.minutes, r.billable_minutes, r.billable_cent_minutes])).toEqual([
      ["302", "Audit title tags", 45, 45, 45 * 15000],
      ["301", "Write the brief", 120, 90, 90 * 15000],
      [NO_ASANA_TASK, "No Asana task", 120, 120, 120 * 15000],
    ]);
    const groups = buildTimeGroups(sql, base, "asana_task", null, true);
    expect(groups.totals.minutes).toBe(285);
    expect(groups.groups[1].filter).toEqual({ ...base, asanaTaskGids: ["301"] });
    expect(groups.groups[2].filter).toEqual({ ...base, asana: "without" });
  });

  it("groups by a second level and keeps a member's amounts null", () => {
    const sql = groupEntryRows(rows.map((r) => ({ ...r, billable_rate_cents: null })), "person", "asana_task");
    expect(sql.map((r) => [r.label1, r.label2, r.minutes, r.billable_cent_minutes])).toEqual([
      ["Casey Example", "Write the brief", 120, null],
      ["Casey Example", "No Asana task", 120, null],
      ["Jordan Example", "Audit title tags", 45, null],
    ]);
  });

  it("narrows a filter to the entries without a task, dropping any task gids", () => {
    expect(narrowFilter({ ...base, asanaTaskGids: ["1"] }, "asana_task", NO_ASANA_TASK)).toEqual({ ...base, asana: "without" });
  });

  it("writes and reads the Asana keys in the URL", () => {
    const f: EntryFilter = { ...base, asana: "with", asanaTaskGids: ["301"] };
    expect(filterFromSearchParams(filterToSearchParams(f))).toEqual(f);
  });

  it("sorts entries like the entry list: the sort, then newest date", () => {
    const sorted = sortEntryRows(
      [entry({ id: "x", minutes: 30, entry_date: "2026-11-02" }), entry({ id: "y", minutes: 30, entry_date: "2026-11-05" }), entry({ id: "z", minutes: 90 })],
      "minutes",
      true,
    );
    expect(sorted.map((r) => r.id)).toEqual(["z", "y", "x"]);
  });
});

describe("AI usage in the Time report", () => {
  const usage = (over: Partial<UsageRowSql>): UsageRowSql => ({
    id: "u",
    entry_date: "2026-11-03",
    project_id: "p1",
    project_name: "Retainer",
    project_type: "retainer",
    client_id: "c1",
    client_name: "Example Client A",
    task_id: "t1",
    task_name: "Content writing",
    member_id: "m1",
    member_name: "Casey Example",
    model: "example-model",
    input_tokens: "1000000",
    output_tokens: "100000",
    cached_input_tokens: "0",
    requests: 3,
    billable: true,
    asana_task_gid: null,
    asana_task_name: null,
    cost_cents: "450.0000",
    ...over,
  });
  const rows = [
    usage({ id: "1" }),
    usage({ id: "2", client_id: "c2", client_name: "Example Client B", project_id: "p2", input_tokens: "10", output_tokens: "5", requests: 1, cost_cents: "0.1234" }),
    usage({ id: "3", entry_date: "2026-12-01" }),
    usage({ id: "4", member_id: null, member_name: null, requests: 2, cost_cents: "10.5000", asana_task_gid: "301", asana_task_name: "Write the brief" }),
  ];

  it("groups requests and tokens the same ways as hours, most tokens first, inside the range", () => {
    const g = buildUsageGroups(rows, base, "client", null, true);
    expect(g.groups.map((x) => [x.label, x.requests, x.inputTokens, x.outputTokens, x.costCents])).toEqual([
      ["Example Client A", 5, 2_000_000, 200_000, 461],
      ["Example Client B", 1, 10, 5, 0],
    ]);
    expect(g.totals.costCents).toBe(461);
    expect(g.groups[0].link).toEqual({ from: base.from, to: base.to, client: "c1" });
  });

  it("hides cost from everyone but an owner", () => {
    const g = buildUsageGroups(rows, base, "person", "asana_task", false);
    expect(g.totals.costCents).toBeNull();
    expect(g.groups.map((x) => x.label)).toEqual(["Casey Example", "No person"]);
    expect(g.groups[1].children.map((c) => [c.label, c.link.asanatask])).toEqual([["Write the brief", "301"]]);
  });

  it("applies the report's filters, the Asana ones included", () => {
    expect(usageMatches(rows[3], { ...base, asana: "with" })).toBe(true);
    expect(usageMatches(rows[0], { ...base, asana: "with" })).toBe(false);
    expect(usageMatches(rows[0], { ...base, memberIds: ["m1"] })).toBe(true);
    expect(usageMatches(rows[3], { ...base, memberIds: ["m1"] })).toBe(false);
  });
});
