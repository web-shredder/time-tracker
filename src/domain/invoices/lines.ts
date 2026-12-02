// Invoice lines made from tracked time and expenses, from a retainer month, and from a fixed fee.
// Pure: the server reads the entries (with the billable rate each stored on its date) and the
// expenses, and writes what these functions return.
//
// Time is grouped by project and, within it, by the person's choice: one line per project, per
// task, per person or per entry. Entries with different rates never share a line, so each line
// has one unit price. When the range covers more than one month, lines are also split by month,
// so revenue lands in the month the work was done. A line's quantity is its hours rounded to two
// decimals, and its amount is quantity x rate, so the client can check every line.

import { lineAmount, roundDiv, scaled } from "./totals";

export type TimeGroup = "project" | "task" | "person" | "entry";
export type ExpenseGroup = "project" | "category" | "person" | "expense";

export const TIME_GROUPS: { value: TimeGroup; label: string }[] = [
  { value: "project", label: "One line per project" },
  { value: "task", label: "One line per task" },
  { value: "person", label: "One line per person" },
  { value: "entry", label: "One line per entry" },
];

export const EXPENSE_GROUPS: { value: ExpenseGroup; label: string }[] = [
  { value: "project", label: "One line per project" },
  { value: "category", label: "One line per category" },
  { value: "person", label: "One line per person" },
  { value: "expense", label: "One line per expense" },
];

export type BillableEntry = {
  id: string;
  projectId: string;
  projectName: string;
  taskName: string;
  personName: string;
  date: string;
  minutes: number;
  /** The billable rate stored on the entry's date, in cents per hour. */
  rateCents: number;
  note: string;
};

export type BillableExpense = {
  id: string;
  projectId: string;
  projectName: string;
  categoryName: string;
  personName: string;
  date: string;
  amountCents: number;
  notes: string;
};

export type DraftLine = {
  source: "time" | "expense" | "retainer" | "overage" | "fixed_fee";
  projectId: string | null;
  /** First day of the month the line's revenue belongs to. */
  revenueMonth: string | null;
  description: string;
  /** Up to 4 decimals, as text. */
  quantity: string;
  /** Cents, up to 2 decimals, as text. */
  unitPriceCents: string;
  amountCents: number;
  entryIds: string[];
  expenseIds: string[];
};

const monthKey = (d: string) => `${d.slice(0, 7)}-01`;

function monthLabel(month: string): string {
  return new Date(`${month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

function dayLabel(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** Minutes as hours with at most two decimals, as text: 90 is "1.5", 37 is "0.62". */
export function hoursQuantity(minutes: number): string {
  const hundredths = Math.round((minutes * 100) / 60);
  const whole = Math.floor(hundredths / 100);
  const frac = hundredths % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

/** Lines from entries, ordered by project name, then month, then the group's name, then rate. */
export function timeLines(entries: BillableEntry[], group: TimeGroup, splitMonths: boolean): DraftLine[] {
  type Acc = { projectId: string; projectName: string; month: string; label: string; rate: number; minutes: number; ids: string[]; first: string };
  const groups = new Map<string, Acc>();
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const e of sorted) {
    const month = splitMonths ? monthKey(e.date) : "";
    const label =
      group === "project"
        ? ""
        : group === "task"
          ? e.taskName
          : group === "person"
            ? e.personName
            : [e.taskName, e.personName, dayLabel(e.date), e.note.trim()].filter(Boolean).join(", ");
    const key = group === "entry" ? `${e.id}` : `${e.projectId}|${month}|${label}|${e.rateCents}`;
    const acc = groups.get(key) ?? { projectId: e.projectId, projectName: e.projectName, month, label, rate: e.rateCents, minutes: 0, ids: [], first: e.date };
    acc.minutes += e.minutes;
    acc.ids.push(e.id);
    groups.set(key, acc);
  }
  const list = [...groups.values()].sort(
    (a, b) =>
      a.projectName.localeCompare(b.projectName) ||
      a.month.localeCompare(b.month) ||
      (group === "entry" ? a.first.localeCompare(b.first) : a.label.localeCompare(b.label)) ||
      b.rate - a.rate,
  );
  return list.map((g) => {
    const quantity = hoursQuantity(g.minutes);
    const unit = String(g.rate);
    const parts = [g.projectName, g.label].filter(Boolean).join(": ");
    return {
      source: "time",
      projectId: g.projectId,
      revenueMonth: splitMonths ? g.month : null,
      description: splitMonths ? `${parts} (${monthLabel(g.month)})` : parts,
      quantity,
      unitPriceCents: unit,
      amountCents: lineAmount(quantity, unit),
      entryIds: g.ids,
      expenseIds: [],
    };
  });
}

/** Lines from expenses: quantity 1 at the group's total. */
export function expenseLines(expenses: BillableExpense[], group: ExpenseGroup, splitMonths: boolean): DraftLine[] {
  type Acc = { projectId: string; projectName: string; month: string; label: string; cents: number; ids: string[]; first: string };
  const groups = new Map<string, Acc>();
  const sorted = [...expenses].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const x of sorted) {
    const month = splitMonths ? monthKey(x.date) : "";
    const label =
      group === "project"
        ? "Expenses"
        : group === "category"
          ? x.categoryName
          : group === "person"
            ? `Expenses, ${x.personName}`
            : [x.categoryName, x.personName, dayLabel(x.date), x.notes.trim()].filter(Boolean).join(", ");
    const key = group === "expense" ? x.id : `${x.projectId}|${month}|${label}`;
    const acc = groups.get(key) ?? { projectId: x.projectId, projectName: x.projectName, month, label, cents: 0, ids: [], first: x.date };
    acc.cents += x.amountCents;
    acc.ids.push(x.id);
    groups.set(key, acc);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        a.projectName.localeCompare(b.projectName) ||
        a.month.localeCompare(b.month) ||
        (group === "expense" ? a.first.localeCompare(b.first) : a.label.localeCompare(b.label)),
    )
    .map((g) => {
      const parts = `${g.projectName}: ${g.label}`;
      return {
        source: "expense",
        projectId: g.projectId,
        revenueMonth: splitMonths ? g.month : null,
        description: splitMonths ? `${parts} (${monthLabel(g.month)})` : parts,
        quantity: "1",
        unitPriceCents: String(g.cents),
        amountCents: g.cents,
        entryIds: [],
        expenseIds: g.ids,
      };
    });
}

/** True when the range covers more than one calendar month. */
export function spansMonths(from: string, to: string): boolean {
  return from.slice(0, 7) !== to.slice(0, 7);
}

/** The lines of an invoice from tracked time and expenses. */
export function fromTimeLines(input: {
  entries: BillableEntry[];
  expenses: BillableExpense[];
  timeGroup: TimeGroup;
  expenseGroup: ExpenseGroup;
  from: string;
  to: string;
}): DraftLine[] {
  const split = spansMonths(input.from, input.to);
  const month = monthKey(input.from);
  const withMonth = (l: DraftLine): DraftLine => (l.revenueMonth ? l : { ...l, revenueMonth: month });
  return [...timeLines(input.entries, input.timeGroup, split), ...expenseLines(input.expenses, input.expenseGroup, split)].map(withMonth);
}

/**
 * A retainer month: the monthly fee as one line, the hours used against the allotment in the
 * description, and, when asked and the month ran over, the hours over at the given rate.
 */
export function retainerLines(input: {
  projectId: string;
  projectName: string;
  month: string;
  feeCents: number;
  allottedMinutes: number;
  usedMinutes: number;
  overageRateCents: number | null;
  includeOverage: boolean;
}): DraftLine[] {
  const month = monthKey(input.month);
  const used = hoursQuantity(input.usedMinutes);
  const allotted = hoursQuantity(input.allottedMinutes);
  const lines: DraftLine[] = [
    {
      source: "retainer",
      projectId: input.projectId,
      revenueMonth: month,
      description: input.allottedMinutes > 0
        ? `${input.projectName}: ${monthLabel(month)} retainer. ${used} of ${allotted} hours used.`
        : `${input.projectName}: ${monthLabel(month)} retainer. ${used} hours used.`,
      quantity: "1",
      unitPriceCents: String(input.feeCents),
      amountCents: input.feeCents,
      entryIds: [],
      expenseIds: [],
    },
  ];
  const over = input.allottedMinutes > 0 ? Math.max(0, input.usedMinutes - input.allottedMinutes) : 0;
  if (input.includeOverage && over > 0 && input.overageRateCents !== null) {
    const quantity = hoursQuantity(over);
    lines.push({
      source: "overage",
      projectId: input.projectId,
      revenueMonth: month,
      description: `${input.projectName}: hours over the ${monthLabel(month)} allotment`,
      quantity,
      unitPriceCents: String(input.overageRateCents),
      amountCents: lineAmount(quantity, String(input.overageRateCents)),
      entryIds: [],
      expenseIds: [],
    });
  }
  return lines;
}

/** A fixed-fee project: a typed amount, or a percent of the total fee. */
export function fixedFeeLine(input: {
  projectId: string;
  projectName: string;
  month: string;
  totalFeeCents: number | null;
  mode: "amount" | "percent";
  amountCents?: number;
  percent?: number;
}): DraftLine | { error: string } {
  let cents: number;
  let description: string;
  if (input.mode === "percent") {
    if (input.totalFeeCents === null) return { error: "This project has no total fee. Enter an amount instead." };
    const p = input.percent ?? 0;
    if (!(p > 0 && p <= 100)) return { error: "Enter a percent from 0 to 100." };
    cents = Number(roundDiv(BigInt(Math.round(input.totalFeeCents)) * scaled(p, 4), BigInt(1_000_000)));
    description = `${input.projectName}: ${Number(p.toFixed(4))}% of the total fee`;
  } else {
    cents = Math.round(input.amountCents ?? 0);
    if (!(cents > 0)) return { error: "Enter an amount over $0." };
    description = `${input.projectName}: fixed fee`;
  }
  return {
    source: "fixed_fee",
    projectId: input.projectId,
    revenueMonth: monthKey(input.month),
    description,
    quantity: "1",
    unitPriceCents: String(cents),
    amountCents: cents,
    entryIds: [],
    expenseIds: [],
  };
}
