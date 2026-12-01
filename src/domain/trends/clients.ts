// Client health: one row per active client with work in the workspace, over a range of months.
//
//   hours                 minutes on the client's projects (time off excluded) per month
//   against the period    the range's minutes against the same number of months before it,
//                         shown only when the client had hours in at least half of those months
//   fee per hour now      fees x 60 / client minutes in the last complete month
//   its average           the same over the six complete months before that month, pooled
//   months over           of the last six complete months, those in which any of the client's
//                         retainers used more than its hour allotment
//   share of agency       the client's minutes on client work over the agency's, in the range
//   days since the last   today minus the date of the client's latest entry, any date
//
// Flags, most serious first (rank 1 to 5), each with its reason in words:
//   1 over hours 3 or more of the last 6 complete months
//   2 no time logged in 45 days or more
//   3 a contract that does not renew automatically ends within 60 days, or an automatic
//     contract's notice deadline is within 30 days
//   4 fee per hour in the last complete month 30% or more below its six-month average
//   5 hours in the range 60% or more below the period before, when that period had 20 hours

import { sumUsage, type UsageMonth } from "../reports/usage";
import { addMonths, dayCount, monthEndOf } from "../reports/dates";
import type { EntryFilter } from "../reports/filter";
import { perHourCents, share } from "../reports/numbers";
import { workFeeLines, type BillingInfo } from "../reports/revenue";
import { activeInMonth, type RetainerHistory } from "../reports/retainers";
import type { RenewalRow } from "../reports/renewals";
import type { MonthRange } from "./range";
import { CLIENT_WORK, type ProjectMonth } from "./sql";

export const CLIENT_FLAG_RULES = {
  overMonths: 3,
  overWindow: 6,
  quietDays: 45,
  contractEndDays: 60,
  noticeDays: 30,
  feeDrop: 0.3,
  feeWindow: 6,
  hoursDrop: 0.6,
  hoursDropFloorMinutes: 20 * 60,
} as const;

export type ClientFlagKind = "over" | "quiet" | "contract" | "fee" | "hours";
export type ClientFlag = { kind: ClientFlagKind; rank: number; text: string };

export type ClientMonth = {
  month: string;
  partial: boolean;
  minutes: number;
  billableMinutes: number;
  feeCents: number;
  feePerHourCents: number | null;
  /** used - allotted over the client's retainers with an allotment; null without one. */
  overUnderMinutes: number | null;
  filter: EntryFilter;
};

export type ClientProject = { projectId: string; projectName: string; projectType: string; minutes: number; filter: EntryFilter };

export type ClientHealthRow = {
  clientId: string;
  clientName: string;
  months: ClientMonth[];
  minutes: number;
  priorMinutes: number;
  /** (minutes - prior) / prior, or null without prior minutes. */
  change: number | null;
  feePerHourNowCents: number | null;
  feePerHourAverageCents: number | null;
  feeChange: number | null;
  /** Of the last six complete months, how many were over, and how many had an allotment. */
  monthsOver: number;
  monthsWithAllotment: number;
  agencyShare: number | null;
  lastEntryOn: string | null;
  daysSinceLastEntry: number | null;
  contract: RenewalRow | null;
  flags: ClientFlag[];
  projects: ClientProject[];
  filter: EntryFilter;
  /**
   * AI usage on the client's projects in the range (usage.ts). share is AI cost over people's
   * cost plus AI cost, for an owner only; everyone else sees requests.
   */
  ai: { requests: number; costCents: number | null; share: number | null };
};

export type ClientHealth = {
  rows: ClientHealthRow[];
  /** The last complete month, the "now" of fee per hour. */
  lastComplete: string | null;
  priorFrom: string;
  priorTo: string;
  importedMonths: string[];
};

export type ClientInfo = { id: string; name: string; inactive: boolean };
export type ProjectInfo = { id: string; clientId: string; name: string; type: string; archived: boolean };

function days(from: string, to: string): number {
  return to >= from ? dayCount(from, to) - 1 : -(dayCount(to, from) - 1);
}

/** The contract that needs a decision first: the earliest next decision date, then the latest end. */
export function nextContract(contracts: RenewalRow[]): RenewalRow | null {
  return (
    [...contracts].sort((a, b) => (a.nextDecision ?? "9999-12-31").localeCompare(b.nextDecision ?? "9999-12-31") || (b.endsOn ?? "").localeCompare(a.endsOn ?? ""))[0] ??
    null
  );
}

export function contractFlag(c: RenewalRow | null, today: string): ClientFlag | null {
  if (!c || !c.endsOn) return null;
  if (c.renewal !== "auto") {
    const d = days(today, c.endsOn);
    if (d >= 0 && d <= CLIENT_FLAG_RULES.contractEndDays) return { kind: "contract", rank: 3, text: d === 0 ? "Contract ends today" : `Contract ends in ${d} ${d === 1 ? "day" : "days"}` };
    return null;
  }
  if (!c.noticeDeadline) return null;
  const d = days(today, c.noticeDeadline);
  if (d >= 0 && d <= CLIENT_FLAG_RULES.noticeDays) return { kind: "contract", rank: 3, text: d === 0 ? "Notice due today" : `Notice due in ${d} ${d === 1 ? "day" : "days"}` };
  return null;
}

export function buildClientHealth(input: {
  range: MonthRange;
  today: string;
  /** Rows covering the prior period and the range. */
  projectMonths: ProjectMonth[];
  priorFrom: string;
  priorTo: string;
  histories: RetainerHistory[];
  lastEntries: Map<string, string>;
  clients: ClientInfo[];
  projects: ProjectInfo[];
  contracts: RenewalRow[];
  /** Billed amounts of hourly and fixed-fee projects (retainers' are in their histories). */
  billings?: BillingInfo[];
  /** AI usage per project and month (usage.ts). */
  usage?: UsageMonth[];
  /** True for an owner: the AI share is a share of cost. */
  costVisible?: boolean;
}): ClientHealth {
  const { range, today, projectMonths, histories } = input;
  // Hourly and fixed-fee fees by the revenue rule, whole cents per project month.
  const feeLines = workFeeLines(projectMonths, input.billings ?? []);
  const inRange = new Set(range.months);
  const lastComplete = range.complete.at(-1) ?? addMonths(range.current, -1);
  const overWindow = Array.from({ length: CLIENT_FLAG_RULES.overWindow }, (_, i) => addMonths(lastComplete, -i));
  const feeWindow = Array.from({ length: CLIENT_FLAG_RULES.feeWindow }, (_, i) => addMonths(lastComplete, -(i + 1)));

  // Clients with client work: a retainer, fixed-fee or hourly project.
  const workClients = new Set(input.projects.filter((p) => CLIENT_WORK.includes(p.type as never)).map((p) => p.clientId));
  const visibleClients = new Set([...projectMonths.map((r) => r.clientId), ...histories.map((h) => h.clientId)]);
  const clients = input.clients.filter((c) => !c.inactive && workClients.has(c.id) && visibleClients.has(c.id));

  const agencyMinutes = projectMonths.filter((r) => inRange.has(r.month) && CLIENT_WORK.includes(r.projectType)).reduce((s, r) => s + r.minutes, 0);

  const aiFor = (clientId: string): ClientHealthRow["ai"] => {
    const ai = sumUsage(
      (input.usage ?? []).filter((u) => u.clientId === clientId && inRange.has(u.month)),
      input.costVisible === true,
    );
    if (ai.costCents === null) return { requests: ai.requests, costCents: null, share: null };
    const peopleCentMinutes = projectMonths
      .filter((r) => r.clientId === clientId && inRange.has(r.month) && r.projectType !== "time_off")
      .reduce((s, r) => s + (r.costCentMinutes ?? 0), 0);
    const aiCost = Math.round(ai.costCents);
    const total = Math.round(peopleCentMinutes / 60) + aiCost;
    return { requests: ai.requests, costCents: aiCost, share: total > 0 ? aiCost / total : null };
  };

  const rows = clients.map((client): ClientHealthRow => {
    const own = projectMonths.filter((r) => r.clientId === client.id && r.projectType !== "time_off");
    const ownHistories = histories.filter((h) => h.clientId === client.id);
    const monthFigures = (month: string) => {
      const rs = own.filter((r) => r.month === month);
      const minutes = rs.reduce((s, r) => s + r.minutes, 0);
      const work = rs.filter((r) => CLIENT_WORK.includes(r.projectType)).reduce((s, r) => s + r.minutes, 0);
      // Each project's month in whole cents, then added: a rolled-up parent equals the sum of its children.
      let fee = feeLines.filter((l) => l.clientId === client.id && l.month === month).reduce((n, l) => n + l.cents, 0);
      let allotted = 0;
      let used = 0;
      let withAllotment = false;
      let over = false;
      for (const h of ownHistories) {
        const m = activeInMonth(h, month);
        if (!m) continue;
        fee += m.monthlyFeeCents ?? 0;
        if (m.allottedMinutes > 0) {
          withAllotment = true;
          allotted += m.allottedMinutes;
          used += m.usedMinutes;
          if (m.usedMinutes > m.allottedMinutes) over = true;
        }
      }
      return {
        minutes,
        work,
        billable: rs.reduce((s, r) => s + r.billableMinutes, 0),
        fee,
        overUnder: withAllotment ? used - allotted : null,
        withAllotment,
        over,
      };
    };

    const months: ClientMonth[] = range.months.map((month) => {
      const f = monthFigures(month);
      const partial = month === range.current;
      return {
        month,
        partial,
        minutes: f.minutes,
        billableMinutes: f.billable,
        feeCents: f.fee,
        feePerHourCents: partial ? null : perHourCents(f.fee, f.work),
        overUnderMinutes: f.overUnder,
        filter: { from: month, to: monthEndOf(month), clientIds: [client.id] },
      };
    });
    const minutes = months.reduce((s, m) => s + m.minutes, 0);
    const priorRows = own.filter((r) => r.month >= input.priorFrom && r.month <= input.priorTo);
    const priorMinutes = priorRows.reduce((s, r) => s + r.minutes, 0);
    const priorMonthCount = range.months.length;
    const priorActive = new Set(priorRows.filter((r) => r.minutes > 0).map((r) => r.month)).size;

    const now = monthFigures(lastComplete);
    const feeNow = perHourCents(now.fee, now.work);
    let feeSum = 0;
    let workSum = 0;
    let feeMonths = 0;
    for (const m of feeWindow) {
      const f = monthFigures(m);
      if (f.work > 0) {
        feeSum += f.fee;
        workSum += f.work;
        feeMonths++;
      }
    }
    const feeAvg = feeMonths >= 3 ? perHourCents(feeSum, workSum) : null;
    const feeChange = feeNow !== null && feeAvg !== null && feeAvg > 0 ? (feeNow - feeAvg) / feeAvg : null;

    let monthsOver = 0;
    let monthsWithAllotment = 0;
    for (const m of overWindow) {
      const f = monthFigures(m);
      if (f.withAllotment) monthsWithAllotment++;
      if (f.over) monthsOver++;
    }

    const lastEntryOn = input.lastEntries.get(client.id) ?? null;
    const daysSince = lastEntryOn ? Math.max(0, days(lastEntryOn, today)) : null;
    const contract = nextContract(input.contracts.filter((c) => c.clientId === client.id));
    // A period before with hours in fewer than half its months is not a fair comparison.
    const change = priorMinutes > 0 && priorActive * 2 >= priorMonthCount ? (minutes - priorMinutes) / priorMinutes : null;

    const flags: ClientFlag[] = [];
    if (monthsOver >= CLIENT_FLAG_RULES.overMonths) flags.push({ kind: "over", rank: 1, text: `Over hours ${monthsOver} of the last 6 months` });
    if (daysSince !== null && daysSince >= CLIENT_FLAG_RULES.quietDays) flags.push({ kind: "quiet", rank: 2, text: `No time logged in ${daysSince} days` });
    const cf = contractFlag(contract, today);
    if (cf) flags.push(cf);
    if (feeChange !== null && feeChange <= -CLIENT_FLAG_RULES.feeDrop)
      flags.push({ kind: "fee", rank: 4, text: `Fee per hour down ${Math.round(-feeChange * 100)}% against its average` });
    if (change !== null && priorMinutes >= CLIENT_FLAG_RULES.hoursDropFloorMinutes && change <= -CLIENT_FLAG_RULES.hoursDrop)
      flags.push({ kind: "hours", rank: 5, text: `Hours down ${Math.round(-change * 100)}% against the prior period` });

    const projectMinutes = new Map<string, number>();
    for (const r of own) if (inRange.has(r.month)) projectMinutes.set(r.projectId, (projectMinutes.get(r.projectId) ?? 0) + r.minutes);
    const projects = input.projects
      .filter((p) => p.clientId === client.id && p.type !== "time_off" && (projectMinutes.has(p.id) || !p.archived))
      .map((p) => ({
        projectId: p.id,
        projectName: p.name,
        projectType: p.type,
        minutes: projectMinutes.get(p.id) ?? 0,
        filter: { from: range.from, to: range.to, projectIds: [p.id] },
      }))
      .sort((a, b) => b.minutes - a.minutes || a.projectName.localeCompare(b.projectName));

    return {
      clientId: client.id,
      clientName: client.name,
      months,
      minutes,
      priorMinutes,
      change,
      feePerHourNowCents: feeNow,
      feePerHourAverageCents: feeAvg,
      feeChange,
      monthsOver,
      monthsWithAllotment,
      agencyShare: share(months.reduce((s, m) => s + monthFigures(m.month).work, 0), agencyMinutes),
      lastEntryOn,
      daysSinceLastEntry: daysSince,
      contract,
      flags: flags.sort((a, b) => a.rank - b.rank),
      projects,
      filter: { from: range.from, to: range.to, clientIds: [client.id] },
      ai: aiFor(client.id),
    };
  });

  const severity = (r: ClientHealthRow) => (r.flags.length ? r.flags[0].rank : 99);
  rows.sort((a, b) => severity(a) - severity(b) || b.flags.length - a.flags.length || b.minutes - a.minutes || a.clientName.localeCompare(b.clientName));

  const importedMonths = [...new Set(projectMonths.filter((r) => inRange.has(r.month) && r.importedMinutes > 0 && r.month !== range.current).map((r) => r.month))].sort();
  return { rows, lastComplete: range.complete.length ? lastComplete : null, priorFrom: input.priorFrom, priorTo: input.priorTo, importedMonths };
}
