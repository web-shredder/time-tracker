// The revenue rule on hand-computed examples, and the reports before and after a billed amount.
import { describe, expect, it } from "vitest";
import { buildAgencyHealth } from "../trends/agency";
import { monthRange } from "../trends/range";
import type { ProjectMonth } from "../trends/sql";
import { buildEfficiencyReport, type EfficiencyProjectSql } from "./efficiency";
import { buildRetainersReport, retainerHistories, type RetainerMonthSql } from "./retainers";
import { billingLookup, parsePastedAmounts, projectMonthFee, workFeeLines, type BillingInfo } from "./revenue";

describe("projectMonthFee", () => {
  it("takes a billed amount over a retainer's standing fee", () => {
    expect(projectMonthFee({ type: "retainer", billedCents: 450_000, standingFeeCents: 500_000 })).toEqual({ cents: 450_000, source: "billed" });
    expect(projectMonthFee({ type: "retainer", billedCents: null, standingFeeCents: 500_000 })).toEqual({ cents: 500_000, source: "standing" });
    expect(projectMonthFee({ type: "retainer", billedCents: null, standingFeeCents: null })).toEqual({ cents: null, source: "none" });
    // A billed $0 is a fee of $0, not "no fee".
    expect(projectMonthFee({ type: "retainer", billedCents: 0, standingFeeCents: 500_000 })).toEqual({ cents: 0, source: "billed" });
  });

  it("gives a fixed-fee project its billed amount and nothing without one", () => {
    expect(projectMonthFee({ type: "fixed_fee", billedCents: 1_200_000 })).toEqual({ cents: 1_200_000, source: "billed" });
    expect(projectMonthFee({ type: "fixed_fee", billedCents: null })).toEqual({ cents: null, source: "none" });
  });

  it("leaves an hourly project at rate unless it is billed", () => {
    // 90 minutes at $150 an hour: 90 x 15,000 = 1,350,000 cent-minutes, $225.
    expect(projectMonthFee({ type: "hourly", billedCents: null, billableCentMinutes: 1_350_000 })).toEqual({ cents: 22_500, source: "rate" });
    expect(projectMonthFee({ type: "hourly", billedCents: 20_000, billableCentMinutes: 1_350_000 })).toEqual({ cents: 20_000, source: "billed" });
    expect(projectMonthFee({ type: "internal", billedCents: null })).toEqual({ cents: null, source: "none" });
  });
});

const pm = (projectId: string, type: ProjectMonth["projectType"], month: string, minutes: number, centMinutes: number | null): ProjectMonth => ({
  projectId,
  projectName: projectId,
  projectType: type,
  clientId: `c-${projectId}`,
  clientName: `Client ${projectId}`,
  month,
  minutes,
  billableMinutes: minutes,
  billableCentMinutes: centMinutes,
  costCentMinutes: null,
  importedMinutes: 0,
});
const bill = (projectId: string, projectType: BillingInfo["projectType"], month: string, amountCents: number): BillingInfo => ({
  projectId,
  projectType,
  clientId: `c-${projectId}`,
  clientName: `Client ${projectId}`,
  month,
  amountCents,
});

describe("workFeeLines", () => {
  it("bills hourly months at rate or billed, and fixed-fee months only when billed", () => {
    const lines = workFeeLines(
      [pm("hr", "hourly", "2026-09-01", 600, 600 * 15_000), pm("hr", "hourly", "2026-10-01", 300, 300 * 15_000), pm("fx", "fixed_fee", "2026-10-01", 1200, null)],
      // October's hourly month billed $700; the fixed-fee project billed $5,000 in October and
      // $2,500 in November, a month with no time.
      [bill("hr", "hourly", "2026-10-01", 70_000), bill("fx", "fixed_fee", "2026-10-01", 500_000), bill("fx", "fixed_fee", "2026-11-01", 250_000)],
    );
    expect(lines.map((l) => [l.projectId, l.month, l.cents, l.source])).toEqual([
      ["hr", "2026-09-01", 150_000, "rate"],
      ["hr", "2026-10-01", 70_000, "billed"],
      ["fx", "2026-10-01", 500_000, "billed"],
      ["fx", "2026-11-01", 250_000, "billed"],
    ]);
  });
});

describe("reports before and after a billed amount", () => {
  const retainerRow = (month: string, over: Partial<RetainerMonthSql> = {}): RetainerMonthSql => ({
    project_id: "ret",
    project_name: "Retainer",
    client_id: "c-ret",
    client_name: "Client ret",
    archived_on: null,
    month,
    terms_from: "2026-01-01",
    monthly_minutes: 600,
    monthly_fee_cents: 300_000,
    rollover_months: 0,
    minutes: 600,
    billable_minutes: 600,
    cost_cent_minutes: null,
    ...over,
  });

  it("Retainers: the billed amount replaces the standing fee and sets fee per hour", () => {
    const rows = [retainerRow("2026-10-01")];
    const before = buildRetainersReport(rows, "2026-10-01", "2026-10-31").rows[0];
    // $3,000 over 10 hours: $300 an hour.
    expect(before).toMatchObject({ monthlyFeeCents: 300_000, standingFeeCents: 300_000, feeSource: "standing", effectiveHourlyRateCents: 30_000 });
    const after = buildRetainersReport(rows, "2026-10-01", "2026-10-31", billingLookup([{ projectId: "ret", month: "2026-10-01", amountCents: 360_000 }])).rows[0];
    // Billed $3,600 over 10 hours: $360 an hour.
    expect(after).toMatchObject({ monthlyFeeCents: 360_000, standingFeeCents: 300_000, feeSource: "billed", effectiveHourlyRateCents: 36_000 });
  });

  it("Efficiency: billed months change fees by client; an hourly month's billed amount replaces its amount at rate", () => {
    const projects: EfficiencyProjectSql[] = [
      // 900 minutes over September and October at $150: $2,250 at rate.
      { project_id: "hr", project_name: "Hourly", project_type: "hourly", client_id: "c-hr", client_name: "Client hr", minutes: 900, billable_minutes: 900, billable_cent_minutes: 900 * 15_000, cost_cent_minutes: null },
      { project_id: "fx", project_name: "Fixed", project_type: "fixed_fee", client_id: "c-fx", client_name: "Client fx", minutes: 1200, billable_minutes: 1200, billable_cent_minutes: 0, cost_cent_minutes: null },
    ];
    const hourlyMonths = [
      { projectId: "hr", month: "2026-09-01", billableCentMinutes: 600 * 15_000 },
      { projectId: "hr", month: "2026-10-01", billableCentMinutes: 300 * 15_000 },
    ];
    const run = (billings: BillingInfo[]) =>
      buildEfficiencyReport({ fromMonth: "2026-09-01", toMonth: "2026-10-01", projects, histories: [], costVisible: false, billings, hourlyMonths }).clients;
    const before = run([]);
    expect(before.find((c) => c.clientId === "c-hr")).toMatchObject({ feeCents: 225_000, feeSources: { billed: 0, standing: 0, rate: 225_000 } });
    expect(before.find((c) => c.clientId === "c-fx")).toMatchObject({ feeCents: 0 });
    const after = run([bill("hr", "hourly", "2026-10-01", 70_000), bill("fx", "fixed_fee", "2026-10-01", 500_000)]);
    // September at rate ($1,500) plus October billed ($700): $2,200, at 15 hours $146.67 an hour.
    expect(after.find((c) => c.clientId === "c-hr")).toMatchObject({
      feeCents: 220_000,
      hourlyBillableCents: 220_000,
      feeSources: { billed: 70_000, standing: 0, rate: 150_000 },
      effectiveHourlyRateCents: 14_667,
    });
    // $5,000 over 20 hours: $250 an hour.
    expect(after.find((c) => c.clientId === "c-fx")).toMatchObject({ feeCents: 500_000, fixedFeeCents: 500_000, effectiveHourlyRateCents: 25_000 });
  });

  it("Agency health: a billed month changes the month's fees; hourly is unaffected unless billed", () => {
    const today = "2026-11-15";
    const range = monthRange("3", today);
    const projectMonths = [pm("hr", "hourly", "2026-10-01", 300, 300 * 15_000), pm("fx", "fixed_fee", "2026-10-01", 600, null), pm("ret", "retainer", "2026-10-01", 600, 0)];
    const histories = retainerHistories([retainerRow("2026-10-01")]);
    const october = (billings: BillingInfo[], h = histories) =>
      buildAgencyHealth({ range, today, projectMonths, capacity: null, histories: h, billings, targetPct: 75, costVisible: false }).months.find(
        (m) => m.month === "2026-10-01",
      )!;
    // Retainer $3,000 + hourly $750 at rate; the fixed-fee project has no billed amount.
    expect(october([])).toMatchObject({ retainerFeeCents: 300_000, hourlyFeeCents: 75_000, fixedFeeCents: 0, feeCents: 375_000 });
    // Billing only the fixed-fee project: $1,000 added, hourly unchanged.
    expect(october([bill("fx", "fixed_fee", "2026-10-01", 100_000)])).toMatchObject({ hourlyFeeCents: 75_000, fixedFeeCents: 100_000, feeCents: 475_000 });
    // The retainer billed $2,800: through its history.
    const billedRetainer = retainerHistories([retainerRow("2026-10-01")], billingLookup([{ projectId: "ret", month: "2026-10-01", amountCents: 280_000 }]));
    expect(october([], billedRetainer)).toMatchObject({ retainerFeeCents: 280_000, feeCents: 355_000 });
  });
});

describe("parsePastedAmounts", () => {
  it("reads a column copied from a spreadsheet", () => {
    expect(parsePastedAmounts("$1,250.00\n€980\n\n  4500.5 \n1,000,000\n")).toEqual([
      { ok: true, cents: 125_000 },
      { ok: true, cents: 98_000 },
      { ok: true, cents: null },
      { ok: true, cents: 450_050 },
      { ok: true, cents: 100_000_000 },
    ]);
  });

  it("takes the first cell of a row, keeps blanks, and refuses negatives and words", () => {
    expect(parsePastedAmounts("300\tnote\r\n-\r\n(50)\r\n-20\r\nabc\r\n1.234")).toEqual([
      { ok: true, cents: 30_000 },
      { ok: true, cents: null },
      { ok: false, error: '"(50)" is negative. Enter amounts of 0 or more.' },
      { ok: false, error: '"-20" is negative. Enter amounts of 0 or more.' },
      { ok: false, error: '"abc" is not an amount.' },
      { ok: false, error: '"1.234" is not an amount.' },
    ]);
  });
});
