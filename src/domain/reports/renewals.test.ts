import { describe, expect, it } from "vitest";
import { buildRenewalsReport, needsNoticeSoon, type ContractInputRow, type ProjectInfo } from "./renewals";

const project = (id: string, over: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id,
  name: `Project ${id}`,
  type: "retainer",
  clientId: `c${id}`,
  clientName: `Client ${id}`,
  clientLogoUrl: null,
  archived: false,
  ...over,
});

const contract = (id: string, projectId: string, over: Partial<ContractInputRow> = {}): ContractInputRow => ({
  id,
  projectId,
  startsOn: "2026-01-01",
  endsOn: "2026-12-31",
  renewal: "manual",
  renewalTermMonths: null,
  noticeDays: 30,
  ownerMemberId: null,
  ...over,
});

describe("buildRenewalsReport", () => {
  const today = "2026-11-30";
  const report = buildRenewalsReport({
    today,
    contracts: [
      contract("k1", "p1"), // deadline Dec 1: next 30
      contract("k2", "p2", { endsOn: "2026-12-15", noticeDays: 30 }), // deadline Nov 15: overdue
      contract("k3a", "p3", { startsOn: "2025-01-01", endsOn: "2025-12-31" }),
      contract("k3b", "p3", { startsOn: "2026-01-01", endsOn: null, ownerMemberId: "m1" }), // no end
      contract("k4", "p4", { endsOn: "2027-03-31" }), // deadline Mar 1: 91 days, later
      contract("k5", "p5", { endsOn: "2027-02-28" }), // deadline Jan 29: next 90
      contract("k6", "p6", { endsOn: "2026-12-10" }), // archived project
    ],
    projects: ["p1", "p2", "p3", "p4", "p5", "p7"].map((id) => project(id)).concat(project("p6", { archived: true }), project("p8", { type: "hourly" })),
    people: [{ id: "m1", name: "Casey", avatarUrl: null }],
    feeFor: (id) => (id === "p1" ? 500000 : null),
    editable: () => true,
  });

  it("orders groups and rows by the next decision date", () => {
    expect(report.groups.map((g) => [g.key, g.rows.map((r) => r.contractId)])).toEqual([
      ["overdue", ["k2"]],
      ["next_30", ["k1"]],
      ["next_90", ["k5"]],
      ["later", ["k4"]],
      ["no_end", ["k3b"]],
    ]);
  });

  it("uses each project's latest contract and fills fee and person", () => {
    const k3 = report.rows.find((r) => r.projectId === "p3")!;
    expect(k3.contractId).toBe("k3b");
    expect(k3.owner?.name).toBe("Casey");
    expect(report.rows.find((r) => r.projectId === "p1")!.monthlyFeeCents).toBe(500000);
  });

  it("lists retainers without a contract, leaving out other types", () => {
    expect(report.retainersWithoutContract.map((p) => p.id)).toEqual(["p7"]);
  });

  it("marks the contracts that need notice soon", () => {
    expect(report.rows.filter(needsNoticeSoon).map((r) => r.contractId)).toEqual(["k2", "k1"]);
  });
});
