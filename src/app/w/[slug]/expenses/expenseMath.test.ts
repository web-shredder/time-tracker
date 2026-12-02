import { describe, expect, it } from "vitest";
import {
  dollars,
  expenseLock,
  parseMoney,
  parseUnits,
  periodLabel,
  periodRange,
  projectExpenseTotals,
  scaledSize,
  shouldDownscale,
  stepPeriod,
  unitAmountCents,
  unitPrice,
  unitText,
} from "./expenseMath";

describe("periods", () => {
  it("finds the week and the month of a date", () => {
    expect(periodRange("week", "2026-12-03", 1)).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(periodRange("week", "2026-12-03", 0)).toEqual({ from: "2026-11-29", to: "2026-12-05" });
    expect(periodRange("month", "2026-02-14", 1)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("steps by weeks and months", () => {
    expect(stepPeriod("week", "2026-12-03", 1, 1)).toBe("2026-12-07");
    expect(stepPeriod("week", "2026-12-03", -1, 1)).toBe("2026-11-23");
    expect(stepPeriod("month", "2026-12-15", 1, 1)).toBe("2027-01-01");
  });

  it("names a period", () => {
    expect(periodLabel("month", "2026-11-01", "2026-11-30")).toBe("November 2026");
    expect(periodLabel("week", "2026-11-30", "2026-12-06")).toBe("Nov 30 to Dec 6, 2026");
    expect(periodLabel("week", "2026-11-02", "2026-11-08")).toBe("Nov 2 to 8, 2026");
    expect(periodLabel("week", "2026-12-28", "2027-01-03")).toBe("Dec 28, 2026 to Jan 3, 2027");
  });
});

describe("money and units", () => {
  it("reads typed dollars", () => {
    expect(parseMoney("12")).toBe(1200);
    expect(parseMoney("$1,204.50")).toBe(120450);
    expect(parseMoney(".5")).toBe(50);
    expect(parseMoney("0.07")).toBe(7);
    expect(parseMoney("1.234")).toBeNull();
    expect(parseMoney("-3")).toBeNull();
    expect(parseMoney("")).toBeNull();
  });

  it("reads units", () => {
    expect(parseUnits("42.5")).toBe(42.5);
    expect(parseUnits("1.255")).toBeNull();
    expect(parseUnits("2000000")).toBeNull();
  });

  it("writes amounts and unit prices", () => {
    expect(dollars(2975)).toBe("$29.75");
    expect(dollars(123456)).toBe("$1,234.56");
    expect(unitPrice(70)).toBe("$0.70");
    expect(unitPrice(72.5)).toBe("$0.725");
    expect(unitAmountCents(42.5, 70)).toBe(2975);
    expect(unitText(42.5, "mile")).toBe("42.5 miles");
    expect(unitText(1, "mile")).toBe("1 mile");
  });
});

describe("receipt photos", () => {
  it("keeps the longest edge at 2400px", () => {
    expect(scaledSize(4032, 3024)).toEqual({ width: 2400, height: 1800 });
    expect(scaledSize(3024, 4032)).toEqual({ width: 1800, height: 2400 });
    expect(scaledSize(1200, 900)).toEqual({ width: 1200, height: 900 });
  });

  it("downscales only large photos", () => {
    expect(shouldDownscale("image/jpeg", 2_000_000)).toBe(true);
    expect(shouldDownscale("image/jpeg", 1_000_000)).toBe(false);
    expect(shouldDownscale("application/pdf", 5_000_000)).toBe(false);
    expect(shouldDownscale("image/gif", 5_000_000)).toBe(false);
  });
});

describe("expenseLock", () => {
  const base = { spent_date: "2026-10-12", invoice_id: null, invoice_number: null, invoice_state: null, invoice_readable: false };
  it("is blank for an open expense and a draft invoice", () => {
    expect(expenseLock(base, new Set())).toBeNull();
    expect(expenseLock({ ...base, invoice_id: "i", invoice_number: "1042", invoice_state: "draft", invoice_readable: true }, new Set())).toBeNull();
  });
  it("names the closed month and the invoice", () => {
    expect(expenseLock(base, new Set(["2026-10-01"]))).toEqual({ kind: "closed" });
    expect(expenseLock({ ...base, invoice_id: "i", invoice_number: "1042", invoice_state: "open", invoice_readable: true }, new Set())).toEqual({ kind: "invoice", number: "1042", invoiceId: "i" });
    expect(expenseLock({ ...base, invoice_id: "i", invoice_number: "1042", invoice_state: "paid", invoice_readable: false }, new Set())).toEqual({ kind: "invoice", number: "1042", invoiceId: null });
  });
});

describe("projectExpenseTotals", () => {
  it("adds this month, to date and billable", () => {
    const rows = [
      { spent_date: "2026-12-01", amount_cents: 1000, billable: true },
      { spent_date: "2026-11-20", amount_cents: 500, billable: false },
      { spent_date: "2026-12-09", amount_cents: 700, billable: true },
    ];
    expect(projectExpenseTotals(rows, "2026-12-05")).toEqual({ monthCents: 1000, monthCount: 1, toDateCents: 1500, toDateCount: 2, billableCents: 1000 });
  });
});
