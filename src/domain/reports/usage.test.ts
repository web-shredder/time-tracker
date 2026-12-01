import { describe, expect, it } from "vitest";
import { buildEfficiencyReport, type EfficiencyProjectSql } from "./efficiency";
import { projectMonthFee, workFeeLines } from "./revenue";
import { sumUsage, usageMonths, type UsageRowLike } from "./usage";

const row = (over: Partial<UsageRowLike>): UsageRowLike => ({
  entryDate: "2026-09-10",
  projectId: "h",
  projectType: "hourly",
  clientId: "c1",
  clientName: "Acme",
  model: "m",
  inputTokens: 1000,
  outputTokens: 100,
  cachedInputTokens: 500,
  requests: 1,
  costCents: 250,
  billableCents: 300,
  ...over,
});

describe("usageMonths", () => {
  it("sums per project and month, tokens in with cached, and keeps cost null when it is hidden", () => {
    const m = usageMonths([row({}), row({ entryDate: "2026-09-20", costCents: 50.5, billableCents: null }), row({ entryDate: "2026-10-01" })]);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ month: "2026-09-01", requests: 2, tokensIn: 3000, tokensOut: 200, costCents: 300.5, billableCents: 300 });
    const hidden = usageMonths([row({ costCents: null, billableCents: null })]);
    expect(hidden[0].costCents).toBeNull();
    expect(sumUsage(hidden, false).costCents).toBeNull();
    expect(sumUsage(m, true)).toMatchObject({ requests: 3, costCents: 550.5 });
  });
});

describe("the revenue rule with AI usage", () => {
  it("adds an hourly month's AI billable amount to hours at rate, never to a billed month or a retainer", () => {
    // 120 minutes at $150/h = $300.00, plus $12.34 of AI billable.
    expect(projectMonthFee({ type: "hourly", billedCents: null, billableCentMinutes: 1_800_000, usageBillableCents: 1234 })).toEqual({ cents: 31_234, source: "rate" });
    expect(projectMonthFee({ type: "hourly", billedCents: 50_000, billableCentMinutes: 1_800_000, usageBillableCents: 1234 })).toEqual({ cents: 50_000, source: "billed" });
    expect(projectMonthFee({ type: "retainer", billedCents: null, standingFeeCents: 100_000, usageBillableCents: 1234 })).toEqual({ cents: 100_000, source: "standing" });
    expect(projectMonthFee({ type: "hourly", billedCents: null, billableCentMinutes: null, usageBillableCents: 500 })).toEqual({ cents: 500, source: "rate" });
    const lines = workFeeLines(
      [{ projectId: "h", projectType: "hourly", clientId: "c1", clientName: "Acme", month: "2026-09-01", billableCentMinutes: 1_800_000, usageBillableCents: 1234 }],
      [],
    );
    expect(lines[0].cents).toBe(31_234);
  });
});

describe("Efficiency with AI usage", () => {
  const projects: EfficiencyProjectSql[] = [
    {
      project_id: "h",
      project_name: "Site",
      project_type: "hourly",
      client_id: "c1",
      client_name: "Acme",
      minutes: 120,
      billable_minutes: 120,
      billable_cent_minutes: 1_800_000,
      cost_cent_minutes: 720_000,
    },
  ];
  // September: AI cost $25.00 and billable $30.00 on the hourly project.
  const usage = usageMonths([row({ costCents: 2500, billableCents: 3000, requests: 4 })]);

  it("splits cost into people and AI for an owner, and subtracts both from the fees", () => {
    const r = buildEfficiencyReport({ fromMonth: "2026-09-01", toMonth: "2026-09-01", projects, histories: [], costVisible: true, usage });
    const c = r.clients[0];
    // Fees: $300 at rate + $30 AI billable = $330. People $120 + AI $25 = $145. Margin $185.
    expect(c.feeCents).toBe(33_000);
    expect(c.peopleCostCents).toBe(12_000);
    expect(c.aiCostCents).toBe(2_500);
    expect(c.costCents).toBe(14_500);
    expect(c.marginCents).toBe(18_500);
    expect(c.aiRequests).toBe(4);
    expect(c.marginPerHourCents).toBe(9_250);
  });

  it("shows an admin the AI requests and fees but no cost or margin", () => {
    const hidden = usageMonths([row({ costCents: null, billableCents: 3000, requests: 4 })]);
    const r = buildEfficiencyReport({
      fromMonth: "2026-09-01",
      toMonth: "2026-09-01",
      projects: projects.map((p) => ({ ...p, cost_cent_minutes: null })),
      histories: [],
      costVisible: false,
      allProjects: true,
      usage: hidden,
    });
    const c = r.clients[0];
    expect([c.costCents, c.aiCostCents, c.peopleCostCents, c.marginCents]).toEqual([null, null, null, null]);
    expect(c.aiRequests).toBe(4);
    expect(c.feeCents).toBe(33_000);
  });

  it("does not count AI billable on a billed hourly month", () => {
    const r = buildEfficiencyReport({
      fromMonth: "2026-09-01",
      toMonth: "2026-09-01",
      projects,
      histories: [],
      costVisible: true,
      usage,
      billings: [{ projectId: "h", projectType: "hourly", clientId: "c1", clientName: "Acme", month: "2026-09-01", amountCents: 40_000 }],
      hourlyMonths: [{ projectId: "h", month: "2026-09-01", billableCentMinutes: 1_800_000 }],
    });
    expect(r.clients[0].feeCents).toBe(40_000);
    expect(r.clients[0].marginCents).toBe(40_000 - 14_500);
  });
});

describe("Retainers with AI usage", () => {
  it("shows the month's AI usage on the row and subtracts AI cost from an owner's margin", async () => {
    const { buildRetainersReport } = await import("./retainers");
    const rows = [
      {
        project_id: "r",
        project_name: "Retainer",
        client_id: "c1",
        client_name: "Acme",
        archived_on: null,
        month: "2026-09-01",
        terms_from: "2026-01-01",
        monthly_minutes: 600,
        monthly_fee_cents: 100_000,
        rollover_months: 0,
        minutes: 600,
        billable_minutes: 600,
        cost_cent_minutes: 3_600_000,
      },
    ];
    const usage = usageMonths([row({ projectId: "r", projectType: "retainer", costCents: 2_500, billableCents: null, requests: 3 })]);
    const owner = buildRetainersReport(rows, "2026-09-01", "2026-10-15", new Map(), usage, true).rows[0];
    // $1,000 fee - $600 people - $25 AI.
    expect(owner.marginCents).toBe(37_500);
    expect(owner.ai).toMatchObject({ requests: 3, costCents: 2_500 });
    const admin = buildRetainersReport(
      rows.map((r) => ({ ...r, cost_cent_minutes: null })),
      "2026-09-01",
      "2026-10-15",
      new Map(),
      usageMonths([row({ projectId: "r", projectType: "retainer", costCents: null, billableCents: null, requests: 3 })]),
      false,
    ).rows[0];
    expect(admin.marginCents).toBeNull();
    expect(admin.ai).toMatchObject({ requests: 3, costCents: null });
  });
});
