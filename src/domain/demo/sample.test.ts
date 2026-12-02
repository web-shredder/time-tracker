import { describe, expect, it } from "vitest";
import { addMonths, monthOf } from "../reports/dates";
import { DEMO_CLIENTS, DEMO_IDENTITY_EMAIL, DEMO_PEOPLE, DEMO_PROJECTS, demoPlan } from "./sample";

const EXAMPLE = /(\.example|[@.]example\.(com|net|org))$/;

describe("the public demo's sample data", () => {
  it("is the same plan for the same date, so the seed can run again and the daily refresh replaces like for like", () => {
    expect(demoPlan("2026-12-01")).toEqual(demoPlan("2026-12-01"));
    expect(demoPlan("2026-12-02")).not.toEqual(demoPlan("2026-12-01"));
  });

  it("uses only reserved example addresses and domains", () => {
    for (const p of DEMO_PEOPLE) expect(p.email).toMatch(EXAMPLE);
    expect(DEMO_IDENTITY_EMAIL).toMatch(EXAMPLE);
    for (const c of DEMO_CLIENTS) if (c.domain) expect(c.domain).toMatch(/\.example$/);
  });

  it("has every project type, retainer terms, budgets, billings, contracts and AI usage", () => {
    expect(new Set(DEMO_PROJECTS.map((p) => p.type))).toEqual(new Set(["retainer", "fixed_fee", "hourly", "internal", "time_off"]));
    const plan = demoPlan("2026-12-01");
    expect(Object.keys(plan.terms).length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(plan.budgets).length).toBeGreaterThanOrEqual(3);
    expect(plan.billings.length).toBeGreaterThan(10);
    expect(plan.contracts.length).toBeGreaterThanOrEqual(5);
    expect(plan.usage.length).toBeGreaterThan(10);
  });

  it("ends today, starts thirteen months back, and keeps each person's day within their hours", () => {
    for (const today of ["2026-12-01", "2027-03-31", "2027-07-15"]) {
      const plan = demoPlan(today);
      expect(plan.firstMonth).toBe(addMonths(monthOf(today), -13));
      const days = new Map<string, number>();
      for (const e of plan.entries) {
        expect(e.date <= today && e.date >= plan.firstMonth).toBe(true);
        expect(e.minutes).toBeGreaterThan(0);
        days.set(`${e.person}|${e.date}`, (days.get(`${e.person}|${e.date}`) ?? 0) + e.minutes);
      }
      for (const [key, minutes] of days) {
        const person = DEMO_PEOPLE.find((p) => p.key === key.split("|")[0])!;
        expect(minutes, key).toBeLessThanOrEqual((person.weeklyHours * 60) / 5);
      }
    }
  });
});
