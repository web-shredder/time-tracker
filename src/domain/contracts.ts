/**
 * Contract dates. A contract runs from startsOn to endsOn (inclusive), or without an end. Its
 * notice deadline is noticeDays before endsOn: the last day to give notice of non-renewal or to
 * agree on a renewal. Dates are plain YYYY-MM-DD strings in the workspace's calendar.
 *
 * The daily job in supabase/migrations/0015_contracts.sql uses the same rules for renewal dates
 * (contractEnd, renewalStart) and the notice deadline.
 */

export type Renewal = "auto" | "manual" | "none";

export type ContractDates = {
  startsOn: string;
  endsOn: string | null;
  renewal: Renewal;
  noticeDays: number;
  renewalTermMonths?: number | null;
};

export type ContractStatus = "active" | "notice_due_soon" | "notice_overdue" | "ending_soon" | "expired" | "auto_renews";

export type RenewalGroup = "overdue" | "next_30" | "next_90" | "later" | "no_end";

/** Days before the deadline or end date that count as soon. */
export const SOON_DAYS = 30;

const DAY = 86_400_000;

function ms(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
}

function iso(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function addDaysTo(date: string, days: number): string {
  return iso(ms(date) + days * DAY);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysUntil(from: string, to: string): number {
  return Math.round((ms(to) - ms(from)) / DAY);
}

/** The same day `months` later, or the last day of that month when it is shorter. */
export function addMonthsClamped(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + months;
  const d = Number(date.slice(8, 10));
  const year = y + Math.floor(m / 12);
  const month = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return iso(Date.UTC(year, month, Math.min(d, last)));
}

/** The last day of a contract of `months` that starts on `start`. */
export function contractEnd(start: string, months: number): string {
  return addDaysTo(addMonthsClamped(start, months), -1);
}

/** The first day of the contract that follows one ending on `endsOn`. */
export function renewalStart(endsOn: string): string {
  return addDaysTo(endsOn, 1);
}

/** endsOn minus noticeDays, or null for an open-ended contract. */
export function noticeDeadline(c: Pick<ContractDates, "endsOn" | "noticeDays">): string | null {
  return c.endsOn ? addDaysTo(c.endsOn, -c.noticeDays) : null;
}

/**
 * The contract's state on `today`:
 * - active: no end date, or more than 30 days before the notice deadline
 * - notice_due_soon: from 30 days before the notice deadline through the deadline day
 * - auto_renews: an auto contract after its notice deadline; it renews on its end date
 * - notice_overdue: after the deadline through the end date (manual); for none, only while
 *   more than 30 days remain before the end
 * - ending_soon: a none contract within 30 days of its end date
 * - expired: after the end date (manual and none)
 */
export function contractStatus(c: ContractDates, today: string): ContractStatus {
  const deadline = noticeDeadline(c);
  if (!c.endsOn || !deadline) return "active";
  if (c.renewal === "auto") {
    if (today > deadline) return "auto_renews";
    return daysUntil(today, deadline) <= SOON_DAYS ? "notice_due_soon" : "active";
  }
  if (today > c.endsOn) return "expired";
  if (today > deadline) {
    if (c.renewal === "none" && daysUntil(today, c.endsOn) <= SOON_DAYS) return "ending_soon";
    return "notice_overdue";
  }
  if (daysUntil(today, deadline) <= SOON_DAYS) return "notice_due_soon";
  if (c.renewal === "none" && daysUntil(today, c.endsOn) <= SOON_DAYS) return "ending_soon";
  return "active";
}

/** The next date someone must act on: the notice deadline until it passes, then the end date. */
export function nextDecisionDate(c: ContractDates, today: string): string | null {
  const deadline = noticeDeadline(c);
  if (!c.endsOn || !deadline) return null;
  return today <= deadline ? deadline : c.endsOn;
}

/** The Renewals report group: overdue, by days to the next decision, or no end date. */
export function renewalGroup(c: ContractDates, today: string): RenewalGroup {
  const status = contractStatus(c, today);
  if (status === "notice_overdue" || status === "expired") return "overdue";
  const next = nextDecisionDate(c, today);
  if (!next) return "no_end";
  const days = daysUntil(today, next);
  if (days <= 30) return "next_30";
  if (days <= 90) return "next_90";
  return "later";
}

/** "March 2, 2027" */
export function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function dayWord(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** The notice deadline in words, relative to today: "Notice due by March 2, 2027, in 92 days". */
export function deadlineText(c: ContractDates, today: string): string {
  const deadline = noticeDeadline(c);
  if (!deadline) return "No end date";
  const days = daysUntil(today, deadline);
  if (days === 0) return `Notice due today, ${longDate(deadline)}`;
  if (days === 1) return `Notice due by ${longDate(deadline)}, tomorrow`;
  if (days > 1) return `Notice due by ${longDate(deadline)}, in ${dayWord(days)}`;
  return `Notice was due ${longDate(deadline)}, ${dayWord(-days)} ago`;
}

export const RENEWAL_LABELS: Record<Renewal, string> = {
  auto: "Renews automatically",
  manual: "Renewed by agreement",
  none: "Does not renew",
};

export const RENEWAL_SHORT: Record<Renewal, string> = {
  auto: "Automatic",
  manual: "By agreement",
  none: "None",
};

export const STATUS_WORDS: Record<ContractStatus, string> = {
  active: "Active",
  notice_due_soon: "Notice soon",
  notice_overdue: "Notice overdue",
  ending_soon: "Ending",
  expired: "Ended",
  auto_renews: "Renews",
};

/** The current contract of a project: the row with the latest start date. */
export function currentContract<T extends { startsOn: string }>(rows: T[]): T | null {
  let best: T | null = null;
  for (const r of rows) if (!best || r.startsOn > best.startsOn) best = r;
  return best;
}

/** The milestones a workspace can switch on: days before the notice deadline (0 is the day itself). */
export const DEADLINE_MILESTONES = [90, 60, 30, 14, 7, 0];
/** Days before the end date, for contracts that do not renew automatically. */
export const END_MILESTONES = [30, 7];

export type NoticeSettings = {
  deadlineDays: number[];
  endDays: number[];
  onExpiry: boolean;
  onRenewal: boolean;
  managers: boolean;
  /** Also email the project budget and end date notices (migration 0049). In the bell always. */
  budgetEmail?: boolean;
};
