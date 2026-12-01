// Group helpers of the reports: task group rows merged from task rows, and the Efficiency
// report's roll-up to parent clients.
import { describe, expect, it } from "vitest";
import { rollUpEfficiencyClients, type EfficiencyClientRow } from "./efficiency";
import { mergeTaskGroupRows, NO_TASK_GROUP, type TimeGroupSql } from "./time";

const row = (key1: string, label1: string, minutes: number, billable: number, cents: number | null, key2: string | null = null, label2: string | null = null): TimeGroupSql => ({
  key1,
  label1,
  key2,
  label2,
  minutes,
  billable_minutes: billable,
  billable_cent_minutes: cents,
});

const groupOf = new Map([
  ["t-write", { id: "g-create", name: "Create", sortOrder: 2 }],
  ["t-build", { id: "g-create", name: "Create", sortOrder: 2 }],
  ["t-plan", { id: "g-plan", name: "Plan", sortOrder: 1 }],
]);

describe("mergeTaskGroupRows", () => {
  it("sums task rows into their groups at the first level, in group order", () => {
    const merged = mergeTaskGroupRows(
      [row("t-build", "Website build", 60, 60, 600_000), row("t-plan", "Account strategy", 30, 30, 300_000), row("t-write", "Content writing", 90, 30, 900_000)],
      1,
      groupOf,
    );
    expect(merged.map((r) => [r.key1, r.label1, r.minutes, r.billable_minutes, r.billable_cent_minutes])).toEqual([
      ["g-plan", "Plan", 30, 30, 300_000],
      ["g-create", "Create", 150, 90, 1_500_000],
    ]);
  });

  it("keeps the amount null when a merged row has none, and puts tasks without a group last", () => {
    const merged = mergeTaskGroupRows([row("t-write", "Content writing", 60, 60, null), row("t-build", "Website build", 30, 30, 1), row("t-old", "Old", 15, 0, 0)], 1, groupOf);
    expect(merged.map((r) => [r.key1, r.minutes, r.billable_cent_minutes])).toEqual([
      ["g-create", 90, null],
      [NO_TASK_GROUP, 15, 0],
    ]);
  });

  it("merges the second level and keeps the first level's order", () => {
    const merged = mergeTaskGroupRows(
      [
        row("c-b", "Birch", 60, 60, 0, "t-write", "Content writing"),
        row("c-b", "Birch", 30, 0, 0, "t-plan", "Account strategy"),
        row("c-b", "Birch", 15, 15, 0, "t-build", "Website build"),
        row("c-a", "Acme", 45, 45, 0, "t-write", "Content writing"),
      ],
      2,
      groupOf,
    );
    expect(merged.map((r) => [r.key1, r.key2, r.minutes])).toEqual([
      ["c-b", "g-plan", 30],
      ["c-b", "g-create", 75],
      ["c-a", "g-create", 45],
    ]);
  });
});

const client = (id: string, name: string, minutes: number, fee: number, cost: number | null, over = 0): EfficiencyClientRow => ({
  clientId: id,
  clientName: name,
  peopleCostCents: cost,
  aiCostCents: cost === null ? null : 0,
  aiRequests: 0,
  aiTokensIn: 0,
  aiTokensOut: 0,
  minutes,
  billableMinutes: minutes,
  retainerFeeCents: fee,
  hourlyBillableCents: 0,
  fixedFeeCents: 0,
  feeCents: fee,
  feeSources: { billed: 0, standing: fee, rate: 0 },
  costCents: cost,
  marginCents: cost === null ? null : fee - cost,
  marginPerHourCents: cost === null || minutes === 0 ? null : Math.round(((fee - cost) * 60) / minutes),
  effectiveHourlyRateCents: minutes === 0 ? null : Math.round((fee * 60) / minutes),
  overAllotmentMinutes: over,
  overAllotmentCostCents: cost === null ? null : 0,
  filters: { minutes: { from: "2026-10-01", to: "2026-10-31", projectIds: [`p-${id}`] }, hourly: null },
});

describe("rollUpEfficiencyClients", () => {
  const rows = [client("agency", "Agency", 60, 10_000, 4_000), client("a", "Brand A", 120, 30_000, 9_000, 30), client("loose", "Loose", 60, 5_000, 6_000)];
  const parentOf = new Map([["a", "agency"]]);

  it("totals a parent with its children and recomputes its per-hour figures", () => {
    const rolled = rollUpEfficiencyClients(rows, parentOf, new Map([["agency", "Agency"]]), true);
    const agency = rolled.find((r) => r.row.clientId === "agency")!;
    expect(agency.row).toMatchObject({
      minutes: 180,
      feeCents: 40_000,
      costCents: 13_000,
      marginCents: 27_000,
      marginPerHourCents: 9_000,
      effectiveHourlyRateCents: 13_333,
      overAllotmentMinutes: 30,
    });
    expect(agency.row.filters.minutes.projectIds).toEqual(["p-agency", "p-a"]);
    expect(agency.children.map((c) => c.clientId)).toEqual(["agency", "a"]);
  });

  it("sorts by margin per hour, lowest first, and keeps clients without a parent as they are", () => {
    const rolled = rollUpEfficiencyClients(rows, parentOf, new Map(), true);
    expect(rolled.map((r) => [r.row.clientId, r.children.length])).toEqual([
      ["loose", 0],
      ["agency", 2],
    ]);
  });

  it("keeps cost null for a role that does not see it", () => {
    const noCost = rows.map((r) => ({ ...r, costCents: null, marginCents: null, marginPerHourCents: null, overAllotmentCostCents: null }));
    const rolled = rollUpEfficiencyClients(noCost, parentOf, new Map(), false);
    expect(rolled.find((r) => r.row.clientId === "agency")!.row).toMatchObject({ costCents: null, marginCents: null, marginPerHourCents: null });
  });
});
