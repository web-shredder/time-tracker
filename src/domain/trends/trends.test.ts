import { describe, expect, it } from "vitest";
import type { CapacitySql } from "../reports/capacity";
import { retainerHistories, type RetainerMonthSql } from "../reports/retainers";
import type { RenewalRow } from "../reports/renewals";
import { buildAgencyHealth, capacityByMonth, deliveryFor } from "./agency";
import { whatChanged } from "./changes";
import { buildClientHealth, contractFlag } from "./clients";
import { monthRange, priorRange, quarterOf, weekRange } from "./range";
import type { ProjectMonth } from "./sql";
import { buildTeamHealth, overRuns } from "./team";

// "Today" is Wednesday 2026-10-14. October is partial; July to September are complete.
const TODAY = "2026-10-14";

const pm = (month: string, projectId: string, type: ProjectMonth["projectType"], minutes: number, billable: number, extra: Partial<ProjectMonth> = {}): ProjectMonth => ({
  projectId,
  projectName: projectId,
  projectType: type,
  clientId: extra.clientId ?? `c-${projectId}`,
  clientName: extra.clientName ?? `Client ${projectId}`,
  month,
  minutes,
  billableMinutes: billable,
  billableCentMinutes: extra.billableCentMinutes ?? 0,
  costCentMinutes: extra.costCentMinutes ?? null,
  importedMinutes: extra.importedMinutes ?? 0,
});

const retainerRow = (month: string, minutes: number, over: Partial<RetainerMonthSql> = {}): RetainerMonthSql => ({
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
  minutes,
  billable_minutes: minutes,
  cost_cent_minutes: null,
  ...over,
});

describe("ranges", () => {
  it("ends with the current month and lists the complete months", () => {
    const r = monthRange("3", TODAY);
    expect(r).toMatchObject({ from: "2026-08-01", to: TODAY, months: ["2026-08-01", "2026-09-01", "2026-10-01"], complete: ["2026-08-01", "2026-09-01"] });
    expect(monthRange("ytd", TODAY).months).toHaveLength(10);
    expect(priorRange(r)).toEqual({ from: "2026-05-01", to: "2026-07-31", months: ["2026-05-01", "2026-06-01", "2026-07-01"] });
  });

  it("counts 13 weeks back from the current week and finds quarters", () => {
    const w = weekRange(TODAY, 1);
    expect(w.weeks).toHaveLength(13);
    expect(w.current).toBe("2026-10-12");
    expect(w.weeks[0]).toBe("2026-07-20");
    expect(quarterOf("2026-11-01")).toBe("2026-10-01");
    expect(quarterOf("2026-03-01")).toBe("2026-01-01");
  });
});

describe("agency health", () => {
  const range = monthRange("3", TODAY);
  const histories = retainerHistories([retainerRow("2026-08-01", 700), retainerRow("2026-09-01", 200), retainerRow("2026-10-01", 120)]);
  const rows: ProjectMonth[] = [
    // August: retainer 700 billable; hourly 300 billable at $100 (3,000,000 cent-minutes); ops 120 not billable.
    pm("2026-08-01", "ret", "retainer", 700, 700, { costCentMinutes: 4_200_000, importedMinutes: 700 }),
    pm("2026-08-01", "hr", "hourly", 300, 300, { billableCentMinutes: 3_000_000, costCentMinutes: 1_200_000 }),
    pm("2026-08-01", "ops", "internal", 120, 0, { clientId: "c-us", clientName: "Us" }),
    pm("2026-08-01", "off", "time_off", 480, 0, { clientId: "c-us", clientName: "Us" }),
    // September: retainer 200; hourly 600 at $100; ops 60.
    pm("2026-09-01", "ret", "retainer", 200, 200, { costCentMinutes: 1_000_000 }),
    pm("2026-09-01", "hr", "hourly", 600, 600, { billableCentMinutes: 6_000_000, costCentMinutes: 2_400_000 }),
    pm("2026-09-01", "ops", "internal", 60, 0, { clientId: "c-us", clientName: "Us" }),
    // October to date.
    pm("2026-10-01", "ret", "retainer", 120, 120),
  ];
  const capacity: CapacitySql[] = [
    // Weekly 2400 minutes: August has 21 weekdays (10,080 minutes), September 22 (10,560).
    { member_id: "p", member_name: "P", weekly_capacity_minutes: 2400, archived_on: null, period_start: "2026-08-01", logged_minutes: 1120, billable_minutes: 1000, time_off_minutes: 480, entry_count: 4 },
    { member_id: "p", member_name: "P", weekly_capacity_minutes: 2400, archived_on: null, period_start: "2026-09-01", logged_minutes: 860, billable_minutes: 800, time_off_minutes: 0, entry_count: 3 },
    // October 1 to 14: 10 weekdays, 4,800 minutes.
    { member_id: "p", member_name: "P", weekly_capacity_minutes: 2400, archived_on: null, period_start: "2026-10-01", logged_minutes: 120, billable_minutes: 120, time_off_minutes: 0, entry_count: 1 },
  ];
  const health = buildAgencyHealth({ range, today: TODAY, projectMonths: rows, capacity, histories, targetPct: 75, costVisible: true });

  it("adds AI usage: cost and its share of cost for an owner, margin subtracting it, and hourly AI billable as a fee", () => {
    // August AI: $100 cost on the hourly project with $120 billable, and $50 on the internal project.
    const usage = [
      { projectId: "hr", projectType: "hourly" as const, clientId: "c-hr", clientName: "Client hr", month: "2026-08-01", requests: 10, tokensIn: 5000, tokensOut: 500, costCents: 10_000, billableCents: 12_000 },
      { projectId: "ops", projectType: "internal" as const, clientId: "c-us", clientName: "Us", month: "2026-08-01", requests: 2, tokensIn: 100, tokensOut: 10, costCents: 5_000, billableCents: null },
    ];
    const withAi = buildAgencyHealth({ range, today: TODAY, projectMonths: rows, capacity, histories, targetPct: 75, costVisible: true, usage });
    const aug = withAi.months[0];
    // Fees 350,000 + 12,000 AI billable; people cost 90,000; client AI cost 10,000; margin 262,000.
    expect(aug).toMatchObject({ feeCents: 362_000, costCents: 90_000, aiCostCents: 15_000, aiRequests: 12, marginCents: 262_000 });
    expect(aug.aiCostShare).toBeCloseTo(10_000 / 100_000, 10);
    const admin = buildAgencyHealth({
      range,
      today: TODAY,
      projectMonths: rows.map((r) => ({ ...r, costCentMinutes: null })),
      capacity,
      histories,
      targetPct: 75,
      costVisible: false,
      usage: usage.map((u) => ({ ...u, costCents: null })),
    }).months[0];
    expect([admin.aiCostCents, admin.aiCostShare, admin.marginCents]).toEqual([null, null, null]);
    expect(admin.aiRequests).toBe(12);
  });

  it("sums hours, billable share, fees, fee per hour, cost and margin per month", () => {
    const [aug, sep, oct] = health.months;
    expect(aug).toMatchObject({
      loggedMinutes: 1120, // time off left out
      billableMinutes: 1000,
      nonBillableMinutes: 120,
      clientMinutes: 1000,
      retainerFeeCents: 300_000,
      hourlyFeeCents: 50_000, // 3,000,000 / 60
      feeCents: 350_000,
      feePerHourCents: 21_000, // 350,000 x 60 / 1000
      costCents: 90_000, // (4,200,000 + 1,200,000) / 60
      marginCents: 260_000,
      importedMinutes: 700,
    });
    expect(aug.billableShare).toBeCloseTo(1000 / 1120, 10);
    // Available: 10,080 - 480 time off = 9,600; utilization 1000 / 9600.
    expect(aug.availableMinutes).toBe(9600);
    expect(aug.utilization).toBeCloseTo(1000 / 9600, 10);
    expect(sep).toMatchObject({ feeCents: 400_000, feePerHourCents: 30_000, costCents: 56_667, marginCents: 343_333 });
    expect(oct).toMatchObject({ partial: true, availableMinutes: 4800, feePerHourCents: null, marginCents: null });
    expect(health.importedMonths).toEqual(["2026-08-01"]);
  });

  it("counts retainer delivery in complete months only", () => {
    expect(health.delivery.map((d) => [d.month, d.over, d.onTrack, d.under, d.overMinutes])).toEqual([
      ["2026-08-01", 1, 0, 0, 100],
      ["2026-09-01", 0, 0, 1, 0], // 200 is under half of 600
    ]);
    const noHours = deliveryFor(retainerHistories([retainerRow("2026-08-01", 305, { monthly_minutes: 0 })]), "2026-08-01");
    expect(noHours).toMatchObject({ over: 0, under: 0, onTrack: 0, noHours: 1, overMinutes: 0 });
  });

  it("finds the largest client's share of billable hours per quarter", () => {
    // Q3 (August and September): retainer client 900 billable, hourly client 900; fees 600,000 and 150,000.
    const q3 = health.quarters.find((q) => q.quarter === "2026-07-01")!;
    expect(q3.billableMinutes).toBe(1800);
    expect(q3.topShare).toBeCloseTo(0.5, 10);
    expect(q3.topFiveShare).toBeCloseTo(1, 10);
    expect(q3.topFeeShare).toBeCloseTo(600_000 / 750_000, 10);
    expect(health.quarters.find((q) => q.quarter === "2026-10-01")!.partial).toBe(true);
  });

  it("lists internal projects by non-billable hours", () => {
    expect(health.internal).toMatchObject([{ projectId: "ops", months: [120, 60, 0], totalMinutes: 180 }]);
  });

  it("states the largest changes in words", () => {
    const changes = whatChanged(health);
    // Fees +14% (0.14), fee per hour +43% (0.43), billable share 89% to 93% (4 points, 0.13),
    // utilization 10% to 8% (2 points, 0.07, not listed), hours logged -23% (0.23).
    expect(changes.map((c) => c.text)).toEqual([
      "Fee per hour worked rose from $210 in August to $300 in September.",
      "Hours logged fell from 19 in August to 14 in September.",
      "Fees rose from $3,500 in August to $4,000 in September.",
    ]);
  });
});

describe("client health", () => {
  const renewal = (over: Partial<RenewalRow>): RenewalRow => ({
    contractId: "k",
    projectId: "ret",
    projectName: "Retainer",
    projectType: "retainer",
    clientId: "c-ret",
    clientName: "Client ret",
    clientLogoUrl: null,
    startsOn: "2026-01-01",
    endsOn: "2026-11-23",
    renewal: "manual",
    renewalTermMonths: null,
    noticeDays: 30,
    noticeDeadline: "2026-10-24",
    nextDecision: "2026-10-24",
    status: "active",
    group: "next_30",
    monthlyFeeCents: null,
    owner: null,
    ...over,
  });

  it("flags a contract by its end or its notice deadline", () => {
    expect(contractFlag(renewal({}), TODAY)?.text).toBe("Contract ends in 40 days");
    expect(contractFlag(renewal({ endsOn: "2027-01-31" }), TODAY)).toBeNull();
    expect(contractFlag(renewal({ renewal: "auto", noticeDeadline: "2026-10-20" }), TODAY)?.text).toBe("Notice due in 6 days");
  });

  it("computes the figures and flags, most serious first", () => {
    const range = monthRange("6", TODAY); // May to October
    const months = ["2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01"];
    // The retainer client: 700 minutes a month against 600 from March to September, so all six
    // months of the window (April to September) are over. Fee $3,000 a month.
    const retRows = [...months, "2026-03-01"].map((m) => retainerRow(m, 700));
    const histories = retainerHistories(retRows);
    const projectMonths: ProjectMonth[] = [
      ...[...months, "2026-03-01"].map((m) => pm(m, "ret", "retainer", 700, 700)),
      // The quiet client: 1200 minutes a month in the prior period (November 2025 to April), nothing since mid April.
      ...["2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"].map((m) =>
        pm(m, "hr", "hourly", 1200, 1200, { billableCentMinutes: 1200 * 10_000 }),
      ),
    ];
    const prior = priorRange(range);
    const health = buildClientHealth({
      range,
      today: TODAY,
      projectMonths,
      priorFrom: prior.from,
      priorTo: prior.to,
      histories,
      lastEntries: new Map([
        ["c-ret", "2026-10-13"],
        ["c-hr", "2026-04-17"],
      ]),
      clients: [
        { id: "c-ret", name: "Client ret", inactive: false },
        { id: "c-hr", name: "Client hr", inactive: false },
        { id: "c-gone", name: "Gone", inactive: true },
      ],
      projects: [
        { id: "ret", clientId: "c-ret", name: "Retainer", type: "retainer", archived: false },
        { id: "hr", clientId: "c-hr", name: "Hourly", type: "hourly", archived: false },
      ],
      contracts: [renewal({})],
    });
    expect(health.rows.map((r) => r.clientName)).toEqual(["Client ret", "Client hr"]);
    const [ret, hr] = health.rows;
    expect(ret).toMatchObject({
      minutes: 700 * 5, // May to September; October has none
      priorMinutes: 700 * 2, // March and April
      monthsOver: 6,
      monthsWithAllotment: 6,
      feePerHourNowCents: 25_714, // 300,000 x 60 / 700
      feePerHourAverageCents: 25_714,
      daysSinceLastEntry: 1,
    });
    expect(ret.flags.map((f) => f.text)).toEqual(["Over hours 6 of the last 6 months", "Contract ends in 40 days"]);
    // Hours in only 2 of the 6 months before: no fair comparison, so no change.
    expect(ret.change).toBeNull();
    expect(ret.agencyShare).toBeCloseTo(1, 10);
    expect(hr).toMatchObject({ minutes: 0, priorMinutes: 7200, daysSinceLastEntry: 180, change: -1 });
    expect(hr.flags.map((f) => f.text)).toEqual(["No time logged in 180 days", "Hours down 100% against the prior period"]);
    expect(ret.months.find((m) => m.month === "2026-09-01")).toMatchObject({ minutes: 700, feeCents: 300_000, overUnderMinutes: 100 });
  });

  it("gives each client its AI share of work: of cost for an owner, requests for others", () => {
    const range = monthRange("3", TODAY); // August to October
    // September: people cost $600 (36,000 cent-minutes x 60) and AI cost $150 on the retainer.
    const projectMonths = [pm("2026-09-01", "ret", "retainer", 600, 600, { costCentMinutes: 3_600_000 })];
    const usage = [{ projectId: "ret", projectType: "retainer" as const, clientId: "c-ret", clientName: "Client ret", month: "2026-09-01", requests: 7, tokensIn: 100, tokensOut: 10, costCents: 15_000, billableCents: null }];
    const base = {
      range,
      today: TODAY,
      projectMonths,
      priorFrom: "2026-05-01",
      priorTo: "2026-07-31",
      histories: [],
      lastEntries: new Map(),
      clients: [{ id: "c-ret", name: "Client ret", inactive: false }],
      projects: [{ id: "ret", clientId: "c-ret", name: "Retainer", type: "retainer", archived: false }],
      contracts: [],
      usage,
    };
    // 15,000 / (60,000 + 15,000) = 20%.
    expect(buildClientHealth({ ...base, costVisible: true }).rows[0].ai).toEqual({ requests: 7, costCents: 15_000, share: 0.2 });
    expect(buildClientHealth({ ...base, costVisible: false, usage: usage.map((u) => ({ ...u, costCents: null })) }).rows[0].ai).toEqual({ requests: 7, costCents: null, share: null });
  });

  it("totals a rolled-up parent as the sum of its children's whole cents", () => {
    const range = monthRange("3", TODAY);
    // Two child clients, each with 7 minutes at $1.50 an hour in September: 1,050 cent-minutes,
    // 17.5 cents, shown as 18 cents each. Rounding the parent's 2,100 cent-minutes once would give
    // 35 cents; the parent must show 36, the sum of the two children.
    const rows = [
      pm("2026-09-01", "a", "hourly", 7, 7, { clientId: "kid-a", billableCentMinutes: 1050 }),
      pm("2026-09-01", "b", "hourly", 7, 7, { clientId: "kid-b", billableCentMinutes: 1050 }),
    ];
    const input = (projectMonths: ProjectMonth[], clients: { id: string; name: string; inactive: boolean }[]) =>
      buildClientHealth({
        range,
        today: TODAY,
        projectMonths,
        priorFrom: "2026-05-01",
        priorTo: "2026-07-31",
        histories: [],
        lastEntries: new Map(),
        clients,
        projects: projectMonths.map((r) => ({ id: r.projectId, clientId: r.clientId, name: r.projectName, type: "hourly", archived: false })),
        contracts: [],
      });
    const kids = input(rows, [
      { id: "kid-a", name: "A", inactive: false },
      { id: "kid-b", name: "B", inactive: false },
    ]);
    const september = (h: ReturnType<typeof input>, i: number) => h.rows[i].months.find((m) => m.month === "2026-09-01")!.feeCents;
    expect([september(kids, 0), september(kids, 1)]).toEqual([18, 18]);
    const parent = input(
      rows.map((r) => ({ ...r, clientId: "parent" })),
      [{ id: "parent", name: "Parent", inactive: false }],
    );
    expect(september(parent, 0)).toBe(36);
  });
});

describe("team health", () => {
  it("counts runs of weeks", () => {
    expect(overRuns([true, true, false, true, true, true, false])).toEqual({ count: 5, longest: 3 });
    expect(overRuns([])).toEqual({ count: 0, longest: 0 });
  });

  it("finds weeks over and under capacity, logging habits and signals", () => {
    // Six complete weeks from Monday 2026-08-31 and the current week of 2026-10-12. Weekly
    // capacity 2400. Weeks 1 to 5 logged 2700 (over 2640, the 110% line); week 6 logged 1000
    // (under 1200, half). Week 6 also had 480 time off, so available is 1920 and 1000 is not under half.
    const week = (start: string, logged: number, timeOff = 0, billable = logged): CapacitySql => ({
      member_id: "riley",
      member_name: "Riley",
      weekly_capacity_minutes: 2400,
      archived_on: null,
      period_start: start,
      logged_minutes: logged,
      billable_minutes: billable,
      time_off_minutes: timeOff,
      entry_count: 5,
    });
    const weeks = [week("2026-08-31", 2700), week("2026-09-07", 2700), week("2026-09-14", 2700), week("2026-09-21", 2700), week("2026-09-28", 2700), week("2026-10-05", 1000, 480, 0), week("2026-10-12", 900)];
    const health = buildTeamHealth({
      from: "2026-08-31",
      to: TODAY,
      today: TODAY,
      bucket: "week",
      points: weeks.map((w) => w.period_start),
      weekly: weeks,
      periodic: weeks,
      memberMonths: [
        { member_id: "riley", month: "2026-09-01", internal_minutes: 1350, client_minutes: 12150, client_count: 4 },
        { member_id: "riley", month: "2026-10-01", internal_minutes: 0, client_minutes: 1000, client_count: 2 },
      ],
      logging: [{ member_id: "riley", entries: 40, median_delay_days: "6", late_entries: 30 }],
      targetPct: 75,
    });
    const r = health.rows[0];
    expect(r).toMatchObject({
      completeWeeks: 6,
      weeksOver: 5,
      longestOverRun: 5,
      weeksUnderHalf: 0,
      timeOffMinutes: 480,
      // Available: 5 x 2400 + 1920 + 2400 x 3/5 for Monday to Wednesday of the current week = 15,360.
      availableMinutes: 15_360,
      loggedMinutes: 15_400,
      clientsPerMonth: 4,
      entries: 40,
      medianDelayDays: 6,
      lateShare: 0.75,
    });
    expect(r.internalShare).toBeCloseTo(1350 / 15_400, 10);
    expect(r.utilization).toBeCloseTo(14_400 / 15_360, 10);
    expect(r.signals.map((s) => s.text)).toEqual(["Over capacity 5 weeks in a row", "Entries logged a median of 6 days late"]);
    expect(r.points.at(-1)?.partial).toBe(true);
  });
});

describe("company holidays in the trends", () => {
  const person = (start: string, over: Partial<CapacitySql> = {}): CapacitySql => ({
    member_id: "m1",
    member_name: "One",
    weekly_capacity_minutes: 2400,
    archived_on: null,
    period_start: start,
    logged_minutes: 0,
    billable_minutes: 0,
    time_off_minutes: 0,
    entry_count: 10,
    ...over,
  });
  const holidays = { holidays: ["2026-11-11", "2026-11-26"], timeOffOnHolidays: new Map() };

  it("takes holidays out of each month's available minutes", () => {
    // November 2026 has 21 weekdays: 21 x 480 = 10,080. Veterans Day (Wednesday the 11th) and
    // Thanksgiving (Thursday the 26th) remove 960: 9,120.
    const rows = [person("2026-11-01", { billable_minutes: 4560 })];
    expect(capacityByMonth(rows, ["2026-11-01"], "2026-12-05").get("2026-11-01")).toEqual({ available: 10_080, billable: 4560 });
    expect(capacityByMonth(rows, ["2026-11-01"], "2026-12-05", holidays).get("2026-11-01")).toEqual({ available: 9120, billable: 4560 });
  });

  it("takes holidays out of a person's week in Team health", () => {
    // The week of 2026-11-23 with Thanksgiving: available 1920. 2200 logged is over 110% of 1920
    // (2112), so the week counts as over; without the holiday (2640) it would not.
    const weekly = [person("2026-11-23", { logged_minutes: 2200, billable_minutes: 1920 })];
    const health = (adjustments?: typeof holidays) =>
      buildTeamHealth({
        from: "2026-11-23",
        to: "2026-12-05",
        today: "2026-12-05",
        bucket: "week",
        points: ["2026-11-23"],
        weekly,
        periodic: weekly,
        memberMonths: [],
        logging: [],
        targetPct: 75,
        adjustments,
      }).rows[0];
    expect(health()).toMatchObject({ availableMinutes: 2400, weeksOver: 0, utilization: 0.8 });
    expect(health(holidays)).toMatchObject({ availableMinutes: 1920, weeksOver: 1, utilization: 1 });
  });

  it("leaves a person who does not track time out of utilization and Team health", () => {
    // m1 billable 4,560 of 10,080 available in November (no holidays here). The owner logs 600
    // billable and does not track time: utilization stays 4,560 / 10,080, not 5,160 / 20,160.
    const rows = [person("2026-11-01", { billable_minutes: 4560 }), person("2026-11-01", { member_id: "owner", member_name: "Owner", billable_minutes: 600 })];
    const notTracking = { holidays: [], timeOffOnHolidays: new Map(), notTracking: new Set(["owner"]) };
    expect(capacityByMonth(rows, ["2026-11-01"], "2026-12-05").get("2026-11-01")).toEqual({ available: 20_160, billable: 5160 });
    expect(capacityByMonth(rows, ["2026-11-01"], "2026-12-05", notTracking).get("2026-11-01")).toEqual({ available: 10_080, billable: 4560 });
    const team = buildTeamHealth({
      from: "2026-11-01",
      to: "2026-11-30",
      today: "2026-12-05",
      bucket: "month",
      points: ["2026-11-01"],
      weekly: [person("2026-11-23"), person("2026-11-23", { member_id: "owner", member_name: "Owner" })],
      periodic: rows,
      memberMonths: [],
      logging: [],
      targetPct: 75,
      adjustments: notTracking,
    });
    expect(team.rows.map((r) => r.memberId)).toEqual(["m1"]);
  });
});
