import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { callAs } from "./reports-fixture";
import { seedTrends, type TrendsFixture } from "./trends-fixture";

// The Trends SQL functions against the hand-computed fixture in trends-fixture.ts.

describe("Trends SQL", () => {
  let db: TestDb;
  let f: TrendsFixture;
  const range = () => ({ p_ws: f.ws, p_from: "2026-08-01", p_to: "2026-10-31" });

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTrends(db);
  });
  afterAll(async () => {
    await db.close();
  });

  type Pm = { project_id: string; month: string; minutes: number; billable_minutes: number; billable_cent_minutes: number | null; cost_cent_minutes: number | null; imported_minutes: number };
  const key = (rows: Pm[]) =>
    Object.fromEntries(
      rows.map((r) => [
        `${r.month.slice(0, 7)} ${r.project_id}`,
        [Number(r.minutes), Number(r.billable_minutes), r.billable_cent_minutes === null ? null : Number(r.billable_cent_minutes), r.cost_cent_minutes === null ? null : Number(r.cost_cent_minutes), Number(r.imported_minutes)],
      ]),
    );

  it("sums minutes, billable amount, cost and imported minutes per project and month for the owner", async () => {
    const rows = key(await callAs<Pm>(db, f.users.owner, "trend_project_months", range()));
    const p = f.projects;
    expect(rows).toEqual({
      // Billable amount: billable minutes x the rate (a non-billable entry's rate is 0). Cost: minutes x cost rate.
      [`2026-08 ${p.acmeRetainer}`]: [700, 700, 700 * 15000, 700 * 6000, 700],
      [`2026-08 ${p.birchHourly}`]: [300, 300, 300 * 10000, 300 * 4000, 0],
      [`2026-08 ${p.ops}`]: [120, 0, 0, 120 * 6000, 0],
      [`2026-09 ${p.acmeRetainer}`]: [500, 300, 300 * 12000, 300 * 5000 + 200 * 6000, 0],
      [`2026-09 ${p.birchHourly}`]: [600, 600, 600 * 10000, 600 * 4000, 0],
      [`2026-09 ${p.ops}`]: [60, 0, 0, 60 * 4000, 0],
      [`2026-10 ${p.acmeRetainer}`]: [900, 900, 900 * 15000, 900 * 6000, 0],
      [`2026-10 ${p.ops}`]: [60, 0, 0, 60 * 5000, 0],
      [`2026-10 ${p.timeOff}`]: [240, 0, 0, 240 * 4000, 0],
    });
  });

  it("gives an admin the same sums with cost null", async () => {
    const rows = await callAs<Pm>(db, f.users.admin, "trend_project_months", range());
    expect(rows).toHaveLength(9);
    expect(rows.every((r) => r.cost_cent_minutes === null)).toBe(true);
    expect(rows.reduce((s, r) => s + Number(r.minutes), 0)).toBe(3480);
  });

  it("gives a manager the projects they manage, with billable amounts and no cost", async () => {
    const rows = key(await callAs<Pm>(db, f.users.manager, "trend_project_months", range()));
    const p = f.projects;
    expect(rows).toEqual({
      [`2026-08 ${p.acmeRetainer}`]: [700, 700, 700 * 15000, null, 700],
      [`2026-09 ${p.acmeRetainer}`]: [500, 300, 300 * 12000, null, 0],
      [`2026-10 ${p.acmeRetainer}`]: [900, 900, 900 * 15000, null, 0],
    });
  });

  it("gives a member no project rows", async () => {
    expect(await callAs(db, f.users.member, "trend_project_months", range())).toEqual([]);
  });

  type Mm = { member_id: string; month: string; internal_minutes: number; client_minutes: number; client_count: number };
  const months = (rows: Mm[]) =>
    rows.map((r) => [r.member_id, r.month.slice(0, 7), Number(r.internal_minutes), Number(r.client_minutes), Number(r.client_count)]);

  it("sums internal and client minutes and counts clients per person and month", async () => {
    const { olive, max, mia } = f.people;
    const rows = months(await callAs<Mm>(db, f.users.admin, "trend_member_months", range()));
    expect(rows.sort()).toEqual(
      [
        [olive, "2026-08", 120, 700, 1],
        [olive, "2026-09", 0, 200, 1],
        [olive, "2026-10", 0, 900, 1],
        [max, "2026-09", 0, 300, 1],
        [max, "2026-10", 60, 0, 0],
        [mia, "2026-08", 0, 300, 1],
        [mia, "2026-09", 60, 600, 1],
        [mia, "2026-10", 0, 0, 0],
      ].sort(),
    );
  });

  it("gives a manager and a member their own person rows only", async () => {
    const asManager = months(await callAs<Mm>(db, f.users.manager, "trend_member_months", range()));
    expect(asManager.map((r) => r[0])).toEqual([f.people.max, f.people.max]);
    const asMember = months(await callAs<Mm>(db, f.users.member, "trend_member_months", range()));
    expect(asMember.map((r) => r[0])).toEqual([f.people.mia, f.people.mia, f.people.mia]);
  });

  type Lg = { member_id: string; entries: number; median_delay_days: number | string; late_entries: number };
  it("measures logging delay in the workspace time zone and leaves imported entries out", async () => {
    const rows = await callAs<Lg>(db, f.users.owner, "trend_member_logging", range());
    const by = Object.fromEntries(rows.map((r) => [r.member_id, [Number(r.entries), Number(r.median_delay_days), Number(r.late_entries)]]));
    expect(by).toEqual({
      // Olive: entries 3, 7, 8 (entry 1 is imported), delays 0, 0, 0.
      [f.people.olive]: [3, 0, 0],
      // Mia: delays 0, 10, 0 (created the evening before in Chicago), 0: median 0, one over 3 days.
      [f.people.mia]: [4, 0, 1],
      // Max: delays 2 and 3: median 2.5; 3 days is not more than 3.
      [f.people.max]: [2, 2.5, 0],
    });
    const own = await callAs<Lg>(db, f.users.member, "trend_member_logging", range());
    expect(own.map((r) => r.member_id)).toEqual([f.people.mia]);
  });

  type Le = { client_id: string; last_entry_on: string };
  it("finds each client's last entry, time off left out", async () => {
    const rows = await callAs<Le>(db, f.users.owner, "trend_client_last_entry", { p_ws: f.ws });
    expect(Object.fromEntries(rows.map((r) => [r.client_id, r.last_entry_on.slice(0, 10)]))).toEqual({
      [f.clients.acme]: "2026-10-05",
      [f.clients.birch]: "2026-09-10",
      [f.clients.agency]: "2026-10-06",
    });
    const asManager = await callAs<Le>(db, f.users.manager, "trend_client_last_entry", { p_ws: f.ws });
    expect(asManager.map((r) => r.client_id)).toEqual([f.clients.acme]);
    expect(await callAs(db, f.users.member, "trend_client_last_entry", { p_ws: f.ws })).toEqual([]);
  });

  it("returns the same capacity rows as report_capacity, for each role and period", async () => {
    for (const user of [f.users.owner, f.users.admin, f.users.manager, f.users.member]) {
      for (const period of ["week", "month"]) {
        const args = { p_ws: f.ws, p_from: "2026-08-01", p_to: "2026-10-14", p_period: period };
        const norm = (rows: Record<string, unknown>[]) => rows.map((r) => JSON.stringify(Object.values(r).map((v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v))));
        expect(norm(await callAs(db, user, "trend_capacity", args)), `${period}`).toEqual(norm(await callAs(db, user, "report_capacity", args)));
      }
    }
  });

  it("returns the same retainer months as report_retainer_months, for each role", async () => {
    const args = { p_ws: f.ws, p_from: "2026-05-01", p_to: "2026-10-31" };
    for (const user of [f.users.owner, f.users.admin, f.users.manager, f.users.member]) {
      expect(await callAs(db, user, "trend_retainer_months", args)).toEqual(await callAs(db, user, "report_retainer_months", args));
    }
  });
});
