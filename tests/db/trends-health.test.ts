import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CapacitySql } from "../../src/domain/reports/capacity";
import { historyStart, retainerHistories, type RetainerMonthSql } from "../../src/domain/reports/retainers";
import { buildAgencyHealth } from "../../src/domain/trends/agency";
import { buildClientHealth } from "../../src/domain/trends/clients";
import { monthRange, priorRange } from "../../src/domain/trends/range";
import { parseProjectMonths, type MemberLoggingSql, type MemberMonthSql, type ProjectMonthSql } from "../../src/domain/trends/sql";
import { buildTeamHealth } from "../../src/domain/trends/team";
import { makeDb, type TestDb } from "./harness";
import { callAs } from "./reports-fixture";
import { seedTrends, TODAY, type TrendsFixture } from "./trends-fixture";

// The three Trends screens' figures, built by the domain functions from the SQL rows, against
// hand-computed values. Range: last 3 months on 2026-10-14 (August, September, October to date).

describe("Trends screens on the fixture", () => {
  let db: TestDb;
  let f: TrendsFixture;
  const range = monthRange("3", TODAY);

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTrends(db);
  });
  afterAll(async () => {
    await db.close();
  });

  async function agency(user: string, costVisible: boolean, team: boolean) {
    const [pm, ret, cap] = await Promise.all([
      callAs<ProjectMonthSql>(db, user, "trend_project_months", { p_ws: f.ws, p_from: range.from, p_to: TODAY }),
      callAs<RetainerMonthSql>(db, user, "report_retainer_months", { p_ws: f.ws, p_from: historyStart(range.from), p_to: "2026-10-31" }),
      callAs<CapacitySql>(db, user, "trend_capacity", { p_ws: f.ws, p_from: range.from, p_to: TODAY, p_period: "month" }),
    ]);
    return buildAgencyHealth({
      range,
      today: TODAY,
      projectMonths: parseProjectMonths(pm),
      capacity: team ? cap : null,
      histories: retainerHistories(ret),
      targetPct: 75,
      costVisible,
    });
  }

  it("Agency health for the owner: hours, share, utilization, fees, fee per hour, cost, margin, delivery", async () => {
    const h = await agency(f.users.owner, true, true);
    const [aug, sep, oct] = h.months;
    // August: logged 700 + 300 + 120; billable 1000. Fees: retainer $2,000 + Birch 300 min at $100 = $500.
    // Client minutes 1000. Cost (700 x 6000 + 300 x 4000) / 60 = 90,000.
    expect(aug).toMatchObject({ loggedMinutes: 1120, billableMinutes: 1000, feeCents: 250_000, feePerHourCents: 15_000, costCents: 90_000, marginCents: 160_000, importedMinutes: 700 });
    // September: logged 500 + 600 + 60 = 1160; billable 300 + 600. Fees $2,000 + $1,000; client minutes 1100.
    // Fee per hour 300,000 x 60 / 1100 = 16,363.6; cost (2,700,000 + 2,400,000) / 60 = 85,000.
    expect(sep).toMatchObject({ loggedMinutes: 1160, billableMinutes: 900, feeCents: 300_000, feePerHourCents: 16_364, costCents: 85_000, marginCents: 215_000 });
    expect(sep.billableShare).toBeCloseTo(900 / 1160, 10);
    // Utilization in August: billable 1000 over available. Olive 2400 x 21/5 weekdays = 10,080,
    // Max 2000 x 21/5 = 8,400, Mia 1200 x 21/5 = 5,040, Ada 0: 23,520 minutes.
    expect(aug.availableMinutes).toBe(23_520);
    expect(aug.utilization).toBeCloseTo(1000 / 23_520, 10);
    // October to date: 10 weekdays; Mia's 240 minutes of time off come off her 2,400.
    expect(oct).toMatchObject({ partial: true, availableMinutes: 4800 + 4000 + 2400 - 240, feePerHourCents: null });
    // Delivery: August 700 of 600 (over by 100); September 500 of 600 (on track).
    expect(h.delivery.map((d) => [d.month, d.over, d.onTrack, d.under, d.overMinutes])).toEqual([
      ["2026-08-01", 1, 0, 0, 100],
      ["2026-09-01", 0, 1, 0, 0],
    ]);
    // Q3: Acme 1000 billable minutes (700 + 300), Birch 900. Largest client Acme, 1000 / 1900.
    const q3 = h.quarters[0];
    expect(q3.topClient?.clientName).toBe("Acme");
    expect(q3.topShare).toBeCloseTo(1000 / 1900, 10);
    // Fees in Q3: Acme $4,000, Birch $1,500.
    expect(q3.topFeeShare).toBeCloseTo(400_000 / 550_000, 10);
    expect(h.internal.map((p) => [p.projectName, p.months])).toEqual([["Internal ops", [120, 60, 60]]]);
    expect(h.importedMonths).toEqual(["2026-08-01"]);
  });

  it("Agency health for an admin has the same fees and no cost or margin", async () => {
    const h = await agency(f.users.admin, false, true);
    expect(h.months[1]).toMatchObject({ feeCents: 300_000, costCents: null, marginCents: null });
  });

  it("Agency health for a manager covers the retainer they manage", async () => {
    const h = await agency(f.users.manager, false, false);
    expect(h.months.map((m) => [m.loggedMinutes, m.feeCents])).toEqual([
      [700, 200_000],
      [500, 200_000],
      [900, 200_000],
    ]);
    expect(h.months[0].utilization).toBeNull();
  });

  it("Client health: hours against the prior period, months over, share, last entry, flags", async () => {
    const prior = priorRange(range);
    const [pm, ret, last] = await Promise.all([
      callAs<ProjectMonthSql>(db, f.users.owner, "trend_project_months", { p_ws: f.ws, p_from: prior.from, p_to: TODAY }),
      callAs<RetainerMonthSql>(db, f.users.owner, "report_retainer_months", { p_ws: f.ws, p_from: historyStart(prior.from), p_to: "2026-10-31" }),
      callAs<{ client_id: string; last_entry_on: string }>(db, f.users.owner, "trend_client_last_entry", { p_ws: f.ws }),
    ]);
    const h = buildClientHealth({
      range,
      today: TODAY,
      projectMonths: parseProjectMonths(pm),
      priorFrom: prior.from,
      priorTo: prior.to,
      histories: retainerHistories(ret),
      lastEntries: new Map(last.map((r) => [r.client_id, r.last_entry_on.slice(0, 10)])),
      clients: [
        { id: f.clients.acme, name: "Acme", inactive: false },
        { id: f.clients.birch, name: "Birch", inactive: false },
        { id: f.clients.agency, name: "Example Agency", inactive: false },
      ],
      projects: [
        { id: f.projects.acmeRetainer, clientId: f.clients.acme, name: "Acme retainer", type: "retainer", archived: false },
        { id: f.projects.birchHourly, clientId: f.clients.birch, name: "Birch hourly", type: "hourly", archived: false },
        { id: f.projects.ops, clientId: f.clients.agency, name: "Internal ops", type: "internal", archived: false },
      ],
      contracts: [],
    });
    // Example Agency has internal work only, so it is not a client row. Neither client has a flag:
    // Acme was over one month of six, Birch's last entry is 34 days ago, the prior period is empty.
    expect(h.rows.map((r) => [r.clientName, r.minutes, r.monthsOver, r.daysSinceLastEntry, r.flags.length])).toEqual([
      ["Acme", 2100, 1, 9, 0],
      ["Birch", 900, 0, 34, 0],
    ]);
    // Share of the agency's client work: 2100 / 3000.
    expect(h.rows[0].agencyShare).toBeCloseTo(0.7, 10);
    // Fee per hour now (September): Acme $2,000 x 60 / 500 = $240.
    expect(h.rows[0].feePerHourNowCents).toBe(24_000);
    expect(h.rows[0].months.map((m) => m.overUnderMinutes)).toEqual([100, -100, 300]);
  });

  it("Team health: utilization, weeks over, time off, internal share, logging habits", async () => {
    const weeksFrom = "2026-08-01";
    const [weekly, monthly, mm, log] = await Promise.all([
      callAs<CapacitySql>(db, f.users.owner, "trend_capacity", { p_ws: f.ws, p_from: weeksFrom, p_to: TODAY, p_period: "week" }),
      callAs<CapacitySql>(db, f.users.owner, "trend_capacity", { p_ws: f.ws, p_from: weeksFrom, p_to: TODAY, p_period: "month" }),
      callAs<MemberMonthSql>(db, f.users.owner, "trend_member_months", { p_ws: f.ws, p_from: weeksFrom, p_to: TODAY }),
      callAs<MemberLoggingSql>(db, f.users.owner, "trend_member_logging", { p_ws: f.ws, p_from: weeksFrom, p_to: TODAY }),
    ]);
    const h = buildTeamHealth({ from: weeksFrom, to: TODAY, today: TODAY, bucket: "month", points: range.months, weekly, periodic: monthly, memberMonths: mm, logging: log, targetPct: 75 });
    const mia = h.rows.find((r) => r.name === "Mia")!;
    // Mia: logged 300 + 600 + 60 = 960 (time off left out); billable 900; time off 240; internal 60.
    expect(mia).toMatchObject({ loggedMinutes: 960, billableMinutes: 900, timeOffMinutes: 240, entries: 4, medianDelayDays: 0 });
    expect(mia.internalShare).toBeCloseTo(60 / 960, 10);
    expect(mia.lateShare).toBeCloseTo(0.25, 10);
    // Complete weeks with capacity: August 3 to October 5, ten weeks (July 27 holds only a weekend of
    // August). All are under half of 1200 except September 7 (600 is not under 600): nine.
    expect(mia).toMatchObject({ weeksOver: 0, weeksUnderHalf: 9 });
    // She logged time in 3 of those 10 weeks, under half of them, so the weeks under half are a
    // figure and not a signal: someone who does not log time is not under capacity.
    expect(mia.signals).toEqual([]);
    expect(h.rows.map((r) => r.name)).toEqual(["Ada", "Max", "Mia", "Olive"]);
  });
});
