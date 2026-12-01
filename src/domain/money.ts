// Money and hour amounts typed in forms. Money is stored as integer cents and hours as whole
// minutes; these functions are the one place a typed amount becomes a stored number.

export type Parsed = { ok: true; value: number } | { ok: false; error: string };
export type ParsedOptional = { ok: true; value: number | null } | { ok: false; error: string };

const MONEY_ERROR = "Enter a dollar amount, like 150 or 1,500.00";
const HOURS_ERROR = "Enter hours, like 20 or 7.5";

/** Largest amount accepted, in cents: $10,000,000.00. */
export const MAX_CENTS = 1_000_000_000;

/** Parses "$1,500.50", "1500.5" or "150" into cents. Refuses negatives and more than two decimals. */
export function parseMoney(input: string): Parsed {
  const text = input.trim().replace(/^\$\s*/, "");
  if (text === "") return { ok: false, error: MONEY_ERROR };
  // Commas only as thousands separators.
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d{0,2})?$/.test(text) || text === ".") return { ok: false, error: MONEY_ERROR };
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  const cents = Number(whole || "0") * 100 + Number(fraction.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) {
    return { ok: false, error: "Enter an amount under $10,000,000" };
  }
  return { ok: true, value: cents };
}

/** Like parseMoney, but an empty field means no amount. */
export function parseOptionalMoney(input: string): ParsedOptional {
  if (input.trim() === "") return { ok: true, value: null };
  return parseMoney(input);
}

/** Formats cents as "$1,500.00". */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

/** Cents as the text a money field starts with: "1500.00", or "" for null. */
export function moneyInputValue(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return (cents / 100).toFixed(2);
}

/**
 * Parses plain hours ("20", "7.5", "7:30") into whole minutes, for amounts that may pass a day,
 * such as monthly retainer hours, weekly hours and budgets. Zero is allowed.
 */
export function parseHours(input: string, maxHours = 100_000): Parsed {
  const text = input.trim().toLowerCase().replace(/\s*h(ours?)?$/, "").replace(/,/g, "");
  if (text === "") return { ok: false, error: HOURS_ERROR };
  let minutes: number;
  const clock = /^(\d+):(\d{2})$/.exec(text);
  if (clock) {
    if (Number(clock[2]) > 59) return { ok: false, error: HOURS_ERROR };
    minutes = Number(clock[1]) * 60 + Number(clock[2]);
  } else if (/^(\d+(\.\d*)?|\.\d+)$/.test(text)) {
    minutes = Math.round(parseFloat(text) * 60);
  } else {
    return { ok: false, error: HOURS_ERROR };
  }
  if (minutes > maxHours * 60) return { ok: false, error: `Enter at most ${maxHours.toLocaleString("en-US")} hours` };
  return { ok: true, value: minutes };
}

/** Like parseHours, but an empty field means no amount. */
export function parseOptionalHours(input: string, maxHours?: number): ParsedOptional {
  if (input.trim() === "") return { ok: true, value: null };
  return parseHours(input, maxHours);
}

/** Minutes as plain hours: 1200 is "20", 450 is "7.5", 470 is "7.83". */
export function formatHours(minutes: number): string {
  const hours = Math.round((minutes / 60) * 100) / 100;
  return hours.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
