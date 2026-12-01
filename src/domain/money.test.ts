import { describe, expect, it } from "vitest";
import {
  formatHours,
  formatMoney,
  moneyInputValue,
  parseHours,
  parseMoney,
  parseOptionalHours,
  parseOptionalMoney,
} from "./money";

describe("parseMoney", () => {
  it.each([
    ["150", 15000],
    ["150.5", 15050],
    ["150.05", 15005],
    ["$3,000", 300000],
    ["$ 1,500.00", 150000],
    ["0", 0],
    [".5", 50],
    ["  42 ", 4200],
    ["1,234,567.89", 123456789],
  ])("reads %s as %i cents", (input, cents) => {
    expect(parseMoney(input)).toEqual({ ok: true, value: cents });
  });

  it.each(["", "abc", "-5", "1.234", "1,50", "1,5000", "$", ".", "1e3", "10000001", "12,345,678.90"])("refuses %j", (input) => {
    const result = parseMoney(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Enter/);
  });

  it("treats an empty optional amount as none", () => {
    expect(parseOptionalMoney("  ")).toEqual({ ok: true, value: null });
    expect(parseOptionalMoney("20")).toEqual({ ok: true, value: 2000 });
    expect(parseOptionalMoney("x").ok).toBe(false);
  });
});

describe("formatMoney", () => {
  it.each([
    [15000, "$150.00"],
    [300000, "$3,000.00"],
    [5, "$0.05"],
    [0, "$0.00"],
    [123456789, "$1,234,567.89"],
    [-2500, "-$25.00"],
  ])("formats %i as %s", (cents, text) => {
    expect(formatMoney(cents)).toBe(text);
  });

  it("round-trips through the form value", () => {
    expect(moneyInputValue(300000)).toBe("3000.00");
    expect(parseMoney(moneyInputValue(300000))).toEqual({ ok: true, value: 300000 });
    expect(moneyInputValue(null)).toBe("");
  });
});

describe("parseHours", () => {
  it.each([
    ["20", 1200],
    ["7.5", 450],
    ["7:30", 450],
    ["0", 0],
    ["40 h", 2400],
    ["1,000", 60000],
    ["120 hours", 7200],
  ])("reads %s as %i minutes", (input, minutes) => {
    expect(parseHours(input)).toEqual({ ok: true, value: minutes });
  });

  it.each(["", "abc", "-1", "1:75", "2h 15m"])("refuses %j", (input) => {
    expect(parseHours(input).ok).toBe(false);
  });

  it("refuses more than the maximum", () => {
    expect(parseHours("169", 168).ok).toBe(false);
    expect(parseHours("168", 168)).toEqual({ ok: true, value: 10080 });
  });

  it("treats an empty optional amount as none", () => {
    expect(parseOptionalHours("")).toEqual({ ok: true, value: null });
  });
});

describe("formatHours", () => {
  it.each([
    [1200, "20"],
    [450, "7.5"],
    [470, "7.83"],
    [60000, "1,000"],
    [0, "0"],
  ])("formats %i minutes as %s", (minutes, text) => {
    expect(formatHours(minutes)).toBe(text);
  });
});
