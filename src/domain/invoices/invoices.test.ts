import { describe, expect, it } from "vitest";
import { nextDocumentNumber } from "@/domain/modules";
import { projectMonthFee } from "@/domain/reports/revenue";
import { addMonthsKeepDay, agingBucket, dueDateFor, nextScheduleDate, scheduleDate } from "./dates";
import { expenseLines, fixedFeeLine, fromTimeLines, hoursQuantity, retainerLines, timeLines, type BillableEntry } from "./lines";
import { cleanRecipients, fillTemplate, unknownPlaceholders } from "./templates";
import { documentTotals, lineAmount, lineRevenueCents, parsePercent, parseQuantity, parseUnitPrice, quantityText, unitPriceText } from "./totals";

describe("line amounts", () => {
  it("is quantity times unit price in cents, rounded half away from zero", () => {
    expect(lineAmount("10", "15000")).toBe(150_000);
    expect(lineAmount("1.5", "15000")).toBe(22_500);
    expect(lineAmount("3", "33.33")).toBe(100); // 99.99
    expect(lineAmount("0.3333", "15000")).toBe(5000); // 4999.5
    expect(lineAmount("1.5", "65.5")).toBe(98); // 98.25
    expect(lineAmount("1", "0.5")).toBe(1);
    expect(lineAmount("1", "-0.5")).toBe(-1);
    expect(lineAmount("-2", "1250")).toBe(-2500);
    expect(lineAmount(0.1 + 0.2, 1000)).toBe(300); // float noise is dropped
  });
});

describe("document totals", () => {
  it("applies the discount before tax, rounding once per figure", () => {
    // 10 h at $150 (untaxed) and one $49.99 item (taxed); 10% discount; 8.25% tax.
    const t = documentTotals(
      [
        { amountCents: 150_000, taxed: false, taxed2: false },
        { amountCents: 4999, taxed: true, taxed2: false },
      ],
      { discountPercent: 10, taxPercent: 8.25 },
    );
    // discount 154999 x 0.10 = 15499.9 -> 15500; tax 4999 x 0.9 x 0.0825 = 371.17575 -> 371
    expect(t).toEqual({ subtotalCents: 154_999, discountCents: 15_500, taxCents: 371, tax2Cents: 0, totalCents: 139_870 });
  });

  it("compounds the second tax on lines taxed by both when asked", () => {
    const lines = [
      { amountCents: 10_000, taxed: true, taxed2: true },
      { amountCents: 5000, taxed: false, taxed2: true },
    ];
    // tax 10000 x 5% = 500; tax2 = 15000 x 9.975% + 10000 x 5% x 9.975% = 1496.25 + 49.875 = 1546.125 -> 1546
    expect(documentTotals(lines, { taxPercent: 5, tax2Percent: 9.975, compoundTax: true })).toEqual({
      subtotalCents: 15_000, discountCents: 0, taxCents: 500, tax2Cents: 1546, totalCents: 17_046,
    });
    // Not compounded: 1496.25 -> 1496
    expect(documentTotals(lines, { taxPercent: 5, tax2Percent: 9.975 }).tax2Cents).toBe(1496);
  });

  it("rounds a half cent away from zero and handles no lines", () => {
    expect(documentTotals([{ amountCents: 1005, taxed: false, taxed2: false }], { discountPercent: 10 }).discountCents).toBe(101);
    expect(documentTotals([], {})).toEqual({ subtotalCents: 0, discountCents: 0, taxCents: 0, tax2Cents: 0, totalCents: 0 });
    // A credit line reduces the subtotal.
    expect(documentTotals([{ amountCents: 10_000, taxed: false, taxed2: false }, { amountCents: -2500, taxed: false, taxed2: false }], {}).totalCents).toBe(7500);
  });

  it("gives each line its revenue net of the discount", () => {
    expect(lineRevenueCents(150_000, 10)).toBe(135_000);
    expect(lineRevenueCents(4999, 10)).toBe(4499); // 4499.1
    expect(lineRevenueCents(1005, 10)).toBe(905); // 904.5
    expect(lineRevenueCents(5000, null)).toBe(5000);
  });
});

describe("typed numbers", () => {
  it("reads quantities, prices and percents", () => {
    expect(parseQuantity("7.5")).toEqual({ ok: true, value: "7.5" });
    expect(parseQuantity("1.23456").ok).toBe(false);
    expect(parseUnitPrice("$1,500.00")).toEqual({ ok: true, cents: "150000" });
    expect(parseUnitPrice("0.655")).toEqual({ ok: true, cents: "65.5" });
    expect(parseUnitPrice("-20")).toEqual({ ok: true, cents: "-2000" });
    expect(parseUnitPrice("abc").ok).toBe(false);
    expect(parsePercent("8.25%")).toEqual({ ok: true, value: 8.25 });
    expect(parsePercent("")).toEqual({ ok: true, value: null });
    expect(parsePercent("101").ok).toBe(false);
    expect(unitPriceText(65.5)).toBe("0.655");
    expect(unitPriceText(150000)).toBe("1,500.00");
    expect(quantityText("1.5000")).toBe("1.5");
  });
});

describe("dates", () => {
  it("computes due dates from terms", () => {
    expect(dueDateFor("2026-11-15", "net_30")).toBe("2026-12-15");
    expect(dueDateFor("2026-11-15", "upon_receipt")).toBe("2026-11-15");
    expect(dueDateFor("2026-11-15", "custom", "2026-12-01")).toBe("2026-12-01");
  });

  it("keeps the anchor day, with the 31st on the last day of shorter months", () => {
    expect(addMonthsKeepDay("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsKeepDay("2028-01-31", 1)).toBe("2028-02-29");
    expect(scheduleDate("2026-01-31", "monthly", 3)).toBe("2026-04-30");
    expect(scheduleDate("2026-01-31", "quarterly", 1)).toBe("2026-04-30");
    expect(scheduleDate("2026-02-29".replace("29", "28"), "yearly", 2)).toBe("2028-02-28");
    expect(scheduleDate("2026-12-01", "weeks", 2, 2)).toBe("2026-12-29");
  });

  it("finds the next date after a day, and stops at the end date", () => {
    expect(nextScheduleDate("2026-01-31", "monthly", "2026-01-31")).toBe("2026-02-28");
    expect(nextScheduleDate("2026-01-31", "monthly", "2026-02-28")).toBe("2026-03-31");
    expect(nextScheduleDate("2026-12-01", "monthly", "2026-11-20")).toBe("2026-12-01");
    expect(nextScheduleDate("2026-01-15", "quarterly", "2026-08-01")).toBe("2026-10-15");
    expect(nextScheduleDate("2026-01-01", "yearly", "2026-01-01")).toBe("2027-01-01");
    expect(nextScheduleDate("2026-11-02", "weeks", "2026-11-30", 2)).toBe("2026-12-14");
    expect(nextScheduleDate("2026-01-01", "monthly", "2026-03-01", 1, "2026-03-15")).toBeNull();
  });

  it("puts open invoices in aging buckets", () => {
    expect(agingBucket("2026-12-01", "2026-12-01")).toBe("current");
    expect(agingBucket("2026-11-01", "2026-12-01")).toBe("1_30");
    expect(agingBucket("2026-10-01", "2026-12-01")).toBe("61_90");
    expect(agingBucket("2026-01-01", "2026-12-01")).toBe("over_90");
  });
});

const entry = (over: Partial<BillableEntry>): BillableEntry => ({
  id: "e1", projectId: "p1", projectName: "Website", taskName: "Design", personName: "Ana", date: "2026-11-03", minutes: 60, rateCents: 15_000, note: "", ...over,
});

describe("lines from tracked time", () => {
  const entries = [
    entry({ id: "e1", minutes: 90 }),
    entry({ id: "e2", taskName: "Writing", personName: "Ben", minutes: 45, rateCents: 12_000 }),
    entry({ id: "e3", minutes: 30, personName: "Ben" }),
    entry({ id: "e4", projectId: "p2", projectName: "Ads", minutes: 37, date: "2026-11-20" }),
  ];

  it("groups per project, splitting rates", () => {
    const lines = timeLines(entries, "project", false);
    expect(lines.map((l) => [l.description, l.quantity, l.unitPriceCents, l.amountCents, l.entryIds])).toEqual([
      ["Ads", "0.62", "15000", 9300, ["e4"]],
      ["Website", "2", "15000", 30_000, ["e1", "e3"]],
      ["Website", "0.75", "12000", 9000, ["e2"]],
    ]);
  });

  it("groups per task, per person and per entry", () => {
    expect(timeLines(entries, "task", false).map((l) => l.description)).toEqual(["Ads: Design", "Website: Design", "Website: Writing"]);
    expect(timeLines(entries, "person", false).map((l) => [l.description, l.quantity])).toEqual([
      ["Ads: Ana", "0.62"], ["Website: Ana", "1.5"], ["Website: Ben", "0.5"], ["Website: Ben", "0.75"],
    ]);
    const detailed = timeLines([entry({ note: "Home page" })], "entry", false);
    expect(detailed[0].description).toBe("Website: Design, Ana, Nov 3, Home page");
  });

  it("splits by month when the range crosses months, and sets each line's revenue month", () => {
    const lines = fromTimeLines({
      entries: [entry({ id: "a", date: "2026-10-30" }), entry({ id: "b", date: "2026-11-02" })],
      expenses: [], timeGroup: "project", expenseGroup: "project", from: "2026-10-01", to: "2026-11-30",
    });
    expect(lines.map((l) => [l.description, l.revenueMonth])).toEqual([
      ["Website (October 2026)", "2026-10-01"],
      ["Website (November 2026)", "2026-11-01"],
    ]);
    const one = fromTimeLines({ entries: [entry({})], expenses: [], timeGroup: "project", expenseGroup: "project", from: "2026-11-01", to: "2026-11-30" });
    expect(one[0].revenueMonth).toBe("2026-11-01");
  });

  it("writes expense lines at their total", () => {
    const xs = [
      { id: "x1", projectId: "p1", projectName: "Website", categoryName: "Travel", personName: "Ana", date: "2026-11-04", amountCents: 12_050, notes: "Train" },
      { id: "x2", projectId: "p1", projectName: "Website", categoryName: "Meals", personName: "Ana", date: "2026-11-05", amountCents: 3_000, notes: "" },
    ];
    expect(expenseLines(xs, "project", false).map((l) => [l.description, l.amountCents, l.expenseIds])).toEqual([["Website: Expenses", 15_050, ["x1", "x2"]]]);
    expect(expenseLines(xs, "category", false).map((l) => l.description)).toEqual(["Website: Meals", "Website: Travel"]);
    expect(expenseLines(xs, "expense", false)[0].description).toBe("Website: Travel, Ana, Nov 4, Train");
  });

  it("rounds hours to two decimals", () => {
    expect(hoursQuantity(37)).toBe("0.62");
    expect(hoursQuantity(90)).toBe("1.5");
    expect(hoursQuantity(600)).toBe("10");
  });
});

describe("retainer and fixed fee lines", () => {
  it("bills the fee with hours used, and the hours over at the rate when asked", () => {
    const lines = retainerLines({
      projectId: "p", projectName: "SEO retainer", month: "2026-11-01", feeCents: 500_000,
      allottedMinutes: 1200, usedMinutes: 1350, overageRateCents: 15_000, includeOverage: true,
    });
    expect(lines.map((l) => [l.source, l.description, l.quantity, l.amountCents])).toEqual([
      ["retainer", "SEO retainer: November 2026 retainer. 22.5 of 20 hours used.", "1", 500_000],
      ["overage", "SEO retainer: hours over the November 2026 allotment", "2.5", 37_500],
    ]);
    expect(retainerLines({ projectId: "p", projectName: "R", month: "2026-11-01", feeCents: 1, allottedMinutes: 1200, usedMinutes: 600, overageRateCents: 1, includeOverage: true })).toHaveLength(1);
  });

  it("bills an amount or a percent of the total fee", () => {
    const half = fixedFeeLine({ projectId: "p", projectName: "Launch", month: "2026-11-15", totalFeeCents: 2_400_000, mode: "percent", percent: 50 });
    expect(half).toMatchObject({ amountCents: 1_200_000, description: "Launch: 50% of the total fee", revenueMonth: "2026-11-01" });
    const third = fixedFeeLine({ projectId: "p", projectName: "Launch", month: "2026-11-15", totalFeeCents: 100_000, mode: "percent", percent: 33.3333 });
    expect(third).toMatchObject({ amountCents: 33_333 });
    expect(fixedFeeLine({ projectId: "p", projectName: "Launch", month: "2026-11-15", totalFeeCents: null, mode: "percent", percent: 50 })).toHaveProperty("error");
    expect(fixedFeeLine({ projectId: "p", projectName: "Launch", month: "2026-11-15", totalFeeCents: null, mode: "amount", amountCents: 80_000 })).toMatchObject({ amountCents: 80_000 });
  });
});

describe("templates and recipients", () => {
  it("fills known placeholders and leaves others", () => {
    const v = { number: "1042", amount: "$1,500.00", issueDate: "November 1, 2026", dueDate: "December 1, 2026", client: "Acme", workspace: "Studio", link: "https://x/i/abc" };
    expect(fillTemplate("Invoice {number} for {amount}, due {due_date}. {link} {other}", v)).toBe("Invoice 1042 for $1,500.00, due December 1, 2026. https://x/i/abc {other}");
    expect(unknownPlaceholders("{number} {nope} {nope}")).toEqual(["{nope}"]);
  });

  it("checks recipients", () => {
    expect(cleanRecipients([{ email: "a@example.com" }, { email: "A@example.com", name: "Dup" }])).toEqual({ ok: true, list: [{ name: "", email: "a@example.com" }] });
    expect(cleanRecipients([{ email: "not an address" }]).ok).toBe(false);
    expect(cleanRecipients([]).ok).toBe(false);
    expect(cleanRecipients(Array.from({ length: 11 }, (_, i) => ({ email: `p${i}@example.com` }))).ok).toBe(false);
    expect(cleanRecipients([{ email: "a@example.com", name: "<b>Bold</b>" }])).toEqual({ ok: true, list: [{ name: "b Bold /b", email: "a@example.com" }] });
  });
});

describe("numbering", () => {
  it("skips numbers in use and advances the counter", () => {
    expect(nextDocumentNumber("INV-", 7, ["INV-7", "inv-8", "INV-10"])).toEqual({ number: "INV-9", next: 10 });
    expect(nextDocumentNumber("", 1, [])).toEqual({ number: "1", next: 2 });
  });
});

describe("the revenue rule with invoices", () => {
  it("takes the invoiced amount first, then the typed billed amount, then the standing fee", () => {
    expect(projectMonthFee({ type: "retainer", invoicedCents: 520_000, billedCents: 450_000, standingFeeCents: 500_000 })).toEqual({ cents: 520_000, source: "invoiced" });
    expect(projectMonthFee({ type: "retainer", invoicedCents: null, billedCents: 450_000, standingFeeCents: 500_000 })).toEqual({ cents: 450_000, source: "billed" });
    expect(projectMonthFee({ type: "retainer", invoicedCents: null, billedCents: null, standingFeeCents: 500_000 })).toEqual({ cents: 500_000, source: "standing" });
    expect(projectMonthFee({ type: "hourly", invoicedCents: 0, billedCents: null, billableCentMinutes: 1_800_000 })).toEqual({ cents: 0, source: "invoiced" });
    expect(projectMonthFee({ type: "fixed_fee", invoicedCents: 1_200_000, billedCents: null })).toEqual({ cents: 1_200_000, source: "invoiced" });
    // Without the input (callers that predate invoices) nothing changes.
    expect(projectMonthFee({ type: "retainer", billedCents: null, standingFeeCents: 500_000 })).toEqual({ cents: 500_000, source: "standing" });
  });
});
