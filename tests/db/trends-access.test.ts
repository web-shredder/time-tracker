import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDb, type TestDb } from "./harness";
import { callAs } from "./reports-fixture";
import { seedTrends, type TrendsFixture } from "./trends-fixture";

// Roles and workspace isolation for the Trends functions.

describe("Trends access", () => {
  let db: TestDb;
  let f: TrendsFixture;

  beforeAll(async () => {
    db = await makeDb();
    f = await seedTrends(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const fns = (ws: string) =>
    [
      ["trend_project_months", { p_ws: ws, p_from: "2026-01-01", p_to: "2026-12-31" }],
      ["trend_member_months", { p_ws: ws, p_from: "2026-01-01", p_to: "2026-12-31" }],
      ["trend_member_logging", { p_ws: ws, p_from: "2026-01-01", p_to: "2026-12-31" }],
      ["trend_client_last_entry", { p_ws: ws }],
    ] as const;

  it("returns nothing to a person from another workspace", async () => {
    for (const [fn, args] of fns(f.ws)) {
      expect(await callAs(db, f.users.outsider, fn, args), fn).toEqual([]);
    }
  });

  it("returns nothing from another workspace to this workspace's owner", async () => {
    for (const [fn, args] of fns(f.other.ws)) {
      expect(await callAs(db, f.users.owner, fn, args), fn).toEqual([]);
    }
  });

  it("returns cost to the owner only", async () => {
    const cost = async (user: string) =>
      (await callAs<{ cost_cent_minutes: number | null }>(db, user, "trend_project_months", fns(f.ws)[0][1])).map((r) => r.cost_cent_minutes);
    expect((await cost(f.users.owner)).every((c) => c !== null)).toBe(true);
    for (const user of [f.users.admin, f.users.manager]) expect((await cost(user)).every((c) => c === null)).toBe(true);
    expect(await cost(f.users.member)).toEqual([]);
  });

  it("refuses anonymous callers", async () => {
    await expect(db.sql(`set role anon; select * from public.trend_project_months('${f.ws}', '2026-01-01', '2026-12-31')`)).rejects.toThrow(/permission denied/);
    await db.sql("reset role");
  });
});
