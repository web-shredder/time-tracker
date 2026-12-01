// Agency health: per month over a range, the hours logged and the billable share, team
// utilization, fees and fee per hour worked (with cost and margin for an owner), retainer
// delivery, client concentration per quarter, and non-billable time by internal project.
//
// Definitions follow the Efficiency report:
//   logged        minutes on every project type except time off
//   fees          by the revenue rule (src/domain/reports/revenue.ts), per project month: a
//                 billed amount when one exists; else a running retainer's monthly fee; else the
//                 billable amount (minutes x billable rate) on an hourly project; a fixed-fee
//                 project adds its billed amounts only
//   client hours  minutes on retainer, fixed-fee and hourly projects
//   fee per hour  fees x 60 / client minutes
//   cost          minutes on client work x each entry's cost rate (owner only)
//   margin        fees - cost
//   utilization   billable minutes / available minutes, from the Capacity report's figures
//                 (company holidays on working days are not available)

import { sumUsage, type UsageMonth } from "../reports/usage";
import { countsInPeriod, NO_ADJUSTMENTS, personCapacity, tracksTime, type CapacityAdjustments, type CapacitySql } from "../reports/capacity";
import { monthEndOf, minDate } from "../reports/dates";
import type { EntryFilter } from "../reports/filter";
import { centsFromCentMinutes, int, perHourCents, share } from "../reports/numbers";
import { activeInMonth, type RetainerHistory } from "../reports/retainers";
import { workFeeLines, type BillingInfo } from "../reports/revenue";
import { quarterEnd, quarterOf, type MonthRange } from "./range";
import { CLIENT_WORK, type ProjectMonth } from "./sql";

export type AgencyMonth = {
  month: string;
  /** The current month: partial, drawn "to date", left out of comparisons. */
  partial: boolean;
  loggedMinutes: number;
  billableMinutes: number;
  nonBillableMinutes: number;
  billableShare: number | null;
  /** null when the caller does not see the whole team (a manager). */
  availableMinutes: number | null;
  /** Billable minutes of the people counted for capacity, over their available minutes. */
  utilization: number | null;
  clientMinutes: number;
  retainerFeeCents: number;
  /** Hourly projects: billed amounts, else minutes at rate. */
  hourlyFeeCents: number;
  /** Fixed-fee projects: billed amounts. */
  fixedFeeCents: number;
  feeCents: number;
  /** null for the partial month, whose retainer fees are a whole month against part of its hours. */
  feePerHourCents: number | null;
  /** People's cost on client work. Owner only. */
  costCents: number | null;
  /** Fees minus people's cost minus AI cost. Owner only. */
  marginCents: number | null;
  /** AI usage on every project in the month (usage.ts). Requests and tokens for every role. */
  aiRequests: number;
  aiTokensIn: number;
  aiTokensOut: number;
  /** AI cost on every project. Owner only. */
  aiCostCents: number | null;
  /** AI cost over people's cost plus AI cost, on client work. Owner only; null without cost. */
  aiCostShare: number | null;
  /** Minutes logged by entries imported from the previous system. */
  importedMinutes: number;
  filters: { logged: EntryFilter; billable: EntryFilter; client: EntryFilter; hourly: EntryFilter };
};

export type DeliveryMonth = {
  month: string;
  over: number;
  onTrack: number;
  under: number;
  /** Retainers with fees and no hour allotment, outside over and under. */
  noHours: number;
  overMinutes: number;
  /** The over retainers' projects, for the link to their entries. */
  overProjectIds: string[];
  filter: EntryFilter;
};

export type ConcentrationQuarter = {
  quarter: string;
  /** The last month of the range in this quarter is the current month. */
  partial: boolean;
  billableMinutes: number;
  topClient: { clientId: string; clientName: string; minutes: number } | null;
  topShare: number | null;
  topFiveShare: number | null;
  /** Shares of fees, when the quarter has fees. */
  topFeeShare: number | null;
  topFiveFeeShare: number | null;
  clientCount: number;
};

export type InternalProjectTrend = {
  projectId: string;
  projectName: string;
  clientName: string;
  /** Non-billable minutes per month of the range, in order. */
  months: number[];
  totalMinutes: number;
  filter: EntryFilter;
};

export type AgencyHealth = {
  months: AgencyMonth[];
  /** Complete months only. */
  delivery: DeliveryMonth[];
  quarters: ConcentrationQuarter[];
  internal: InternalProjectTrend[];
  /** Complete months whose entries include imported ones (before TERMS_HISTORY_FROM). */
  importedMonths: string[];
  /** Each retainer's client, to name the retainers that ran over. */
  retainerNames: { projectId: string; projectName: string; clientName: string }[];
  targetPct: number;
  costVisible: boolean;
  teamVisible: boolean;
};

const monthFilter = (month: string, extra: Partial<EntryFilter> = {}): EntryFilter => ({ from: month, to: monthEndOf(month), ...extra });

/** Each retainer's fee in each month it runs; null fees count 0. */
export function retainerFees(histories: RetainerHistory[], month: string): number {
  let fees = 0;
  for (const h of histories) {
    const m = activeInMonth(h, month);
    if (m && m.monthlyFeeCents !== null) fees += m.monthlyFeeCents;
  }
  return fees;
}

/** Available and billable minutes of the people counted in each month, from report_capacity (month). */
export function capacityByMonth(
  rows: CapacitySql[],
  months: string[],
  today: string,
  adj: CapacityAdjustments = NO_ADJUSTMENTS,
): Map<string, { available: number; billable: number }> {
  const out = new Map(months.map((m) => [m, { available: 0, billable: 0 }]));
  for (const r of rows) {
    const month = r.period_start.slice(0, 10);
    const acc = out.get(month);
    if (!acc) continue;
    if (!countsInPeriod(r.archived_on, month, today, int(r.entry_count))) continue;
    // "Tracks time" off: neither capacity nor billable minutes count toward utilization.
    if (!tracksTime(r.member_id, adj)) continue;
    // The current month counts capacity up to today, so utilization to date compares like with like.
    const span = { from: month, to: minDate(monthEndOf(month), today) };
    acc.available += personCapacity(int(r.weekly_capacity_minutes), span, r.archived_on, int(r.time_off_minutes), r.member_id, adj).available;
    acc.billable += int(r.billable_minutes);
  }
  return out;
}

export function deliveryFor(histories: RetainerHistory[], month: string): DeliveryMonth {
  const d: DeliveryMonth = { month, over: 0, onTrack: 0, under: 0, noHours: 0, overMinutes: 0, overProjectIds: [], filter: monthFilter(month) };
  for (const h of histories) {
    const m = activeInMonth(h, month);
    if (!m) continue;
    if (m.allottedMinutes <= 0) {
      d.noHours++;
      continue;
    }
    if (m.usedMinutes > m.allottedMinutes) {
      d.over++;
      d.overMinutes += m.usedMinutes - m.allottedMinutes;
      d.overProjectIds.push(h.projectId);
    } else if (m.usedMinutes * 2 < m.allottedMinutes) d.under++;
    else d.onTrack++;
  }
  d.filter = monthFilter(month, d.overProjectIds.length ? { projectIds: d.overProjectIds } : { projectTypes: ["retainer"] });
  return d;
}

function concentration(byClient: Map<string, { name: string; minutes: number; fees: number }>): Omit<ConcentrationQuarter, "quarter" | "partial"> {
  const list = [...byClient.entries()].map(([clientId, v]) => ({ clientId, ...v }));
  const total = list.reduce((s, c) => s + c.minutes, 0);
  const totalFees = list.reduce((s, c) => s + c.fees, 0);
  const byMinutes = [...list].sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name));
  const byFees = [...list].sort((a, b) => b.fees - a.fees);
  const top = byMinutes[0] && byMinutes[0].minutes > 0 ? byMinutes[0] : null;
  return {
    billableMinutes: total,
    topClient: top ? { clientId: top.clientId, clientName: top.name, minutes: top.minutes } : null,
    topShare: top ? share(top.minutes, total) : null,
    topFiveShare: share(byMinutes.slice(0, 5).reduce((s, c) => s + c.minutes, 0), total),
    topFeeShare: totalFees > 0 ? share(byFees[0].fees, totalFees) : null,
    topFiveFeeShare: totalFees > 0 ? share(byFees.slice(0, 5).reduce((s, c) => s + c.fees, 0), totalFees) : null,
    clientCount: list.filter((c) => c.minutes > 0).length,
  };
}

export function buildAgencyHealth(input: {
  range: MonthRange;
  today: string;
  projectMonths: ProjectMonth[];
  /** report_capacity by month; null when the caller sees only their own row (a manager). */
  capacity: CapacitySql[] | null;
  /** Company holidays and time off on them, for available minutes. */
  adjustments?: CapacityAdjustments;
  histories: RetainerHistory[];
  /** Billed amounts of hourly and fixed-fee projects (retainers' are in their histories). */
  billings?: BillingInfo[];
  targetPct: number;
  costVisible: boolean;
  /** AI usage per project and month (usage.ts). */
  usage?: UsageMonth[];
}): AgencyHealth {
  const { range, today, histories, costVisible } = input;
  const usage = input.usage ?? [];
  // The revenue rule: an hourly month's AI billable amount counts with its hours at rate.
  const aiBillable = new Map(usage.filter((u) => u.projectType === "hourly" && u.billableCents !== null).map((u) => [`${u.projectId}|${u.month}`, u.billableCents]));
  const projectMonths = input.projectMonths.map((r) => {
    const ai = aiBillable.get(`${r.projectId}|${r.month}`);
    return ai === undefined ? r : { ...r, usageBillableCents: ai };
  });
  const cap = input.capacity ? capacityByMonth(input.capacity, range.months, today, input.adjustments) : null;
  const inRange = new Set(range.months);
  const feeLines = workFeeLines(projectMonths, input.billings ?? []);

  const months: AgencyMonth[] = range.months.map((month) => {
    const rows = projectMonths.filter((r) => r.month === month);
    let logged = 0;
    let billable = 0;
    let client = 0;
    let costCentMinutes = 0;
    let imported = 0;
    for (const r of rows) {
      imported += r.importedMinutes;
      if (r.projectType === "time_off") continue;
      logged += r.minutes;
      billable += r.billableMinutes;
      if (CLIENT_WORK.includes(r.projectType)) {
        client += r.minutes;
        costCentMinutes += r.costCentMinutes ?? 0;
      }
    }
    const partial = month === range.current;
    const retainerFeeCents = retainerFees(histories, month);
    const lines = feeLines.filter((l) => l.month === month);
    const hourlyFeeCents = lines.filter((l) => l.projectType === "hourly").reduce((n, l) => n + l.cents, 0);
    const fixedFeeCents = lines.filter((l) => l.projectType === "fixed_fee").reduce((n, l) => n + l.cents, 0);
    const feeCents = retainerFeeCents + hourlyFeeCents + fixedFeeCents;
    const costCents = costVisible ? centsFromCentMinutes(costCentMinutes) : null;
    const ai = sumUsage(
      usage.filter((u) => u.month === month),
      costVisible,
    );
    const aiClient = sumUsage(
      usage.filter((u) => u.month === month && CLIENT_WORK.includes(u.projectType)),
      costVisible,
    );
    const aiCost = ai.costCents === null ? null : Math.round(ai.costCents);
    const aiClientCost = aiClient.costCents === null ? null : Math.round(aiClient.costCents);
    const c = cap?.get(month) ?? null;
    return {
      month,
      partial,
      loggedMinutes: logged,
      billableMinutes: billable,
      nonBillableMinutes: logged - billable,
      billableShare: share(billable, logged),
      availableMinutes: c ? c.available : null,
      utilization: c ? share(c.billable, c.available) : null,
      clientMinutes: client,
      retainerFeeCents,
      hourlyFeeCents,
      fixedFeeCents,
      feeCents,
      feePerHourCents: partial ? null : perHourCents(feeCents, client),
      costCents,
      marginCents: costCents === null || aiClientCost === null || partial ? null : feeCents - costCents - aiClientCost,
      aiRequests: ai.requests,
      aiTokensIn: ai.tokensIn,
      aiTokensOut: ai.tokensOut,
      aiCostCents: aiCost,
      aiCostShare: costCents === null || aiClientCost === null ? null : share(aiClientCost, costCents + aiClientCost),
      importedMinutes: imported,
      filters: {
        logged: monthFilter(month, { projectTypes: ["retainer", "fixed_fee", "hourly", "internal"] }),
        billable: monthFilter(month, { projectTypes: ["retainer", "fixed_fee", "hourly", "internal"], billable: true }),
        client: monthFilter(month, { projectTypes: CLIENT_WORK }),
        hourly: monthFilter(month, { projectTypes: ["hourly"], billable: true }),
      },
    };
  });

  const delivery = range.complete.map((m) => deliveryFor(histories, m));

  // Quarters: billable client-work minutes and fees per client.
  const quarterKeys = [...new Set(range.months.map(quarterOf))];
  const quarters: ConcentrationQuarter[] = quarterKeys.map((quarter) => {
    const end = quarterEnd(quarter);
    const byClient = new Map<string, { name: string; minutes: number; fees: number }>();
    const acc = (id: string, name: string) => {
      let c = byClient.get(id);
      if (!c) byClient.set(id, (c = { name, minutes: 0, fees: 0 }));
      return c;
    };
    for (const r of projectMonths) {
      if (!inRange.has(r.month) || r.month < quarter || r.month > end || !CLIENT_WORK.includes(r.projectType)) continue;
      acc(r.clientId, r.clientName).minutes += r.billableMinutes;
    }
    for (const l of feeLines) {
      if (!inRange.has(l.month) || l.month < quarter || l.month > end) continue;
      acc(l.clientId, l.clientName).fees += l.cents;
    }
    for (const h of histories) {
      for (const m of range.months) {
        if (m < quarter || m > end) continue;
        const hm = activeInMonth(h, m);
        if (hm && hm.monthlyFeeCents !== null) acc(h.clientId, h.clientName).fees += hm.monthlyFeeCents;
      }
    }
    return { quarter, partial: range.current >= quarter && range.current <= end, ...concentration(byClient) };
  });

  // Internal projects: non-billable minutes per month.
  const internalById = new Map<string, InternalProjectTrend>();
  for (const r of projectMonths) {
    if (r.projectType !== "internal" || !inRange.has(r.month)) continue;
    let p = internalById.get(r.projectId);
    if (!p) {
      p = {
        projectId: r.projectId,
        projectName: r.projectName,
        clientName: r.clientName,
        months: range.months.map(() => 0),
        totalMinutes: 0,
        filter: { from: range.from, to: range.to, projectIds: [r.projectId], billable: false },
      };
      internalById.set(r.projectId, p);
    }
    const nb = r.minutes - r.billableMinutes;
    p.months[range.months.indexOf(r.month)] += nb;
    p.totalMinutes += nb;
  }
  const internal = [...internalById.values()].filter((p) => p.totalMinutes > 0).sort((a, b) => b.totalMinutes - a.totalMinutes);

  const importedMonths = months.filter((m) => m.importedMinutes > 0 && !m.partial).map((m) => m.month);

  const retainerNames = histories.map((h) => ({ projectId: h.projectId, projectName: h.projectName, clientName: h.clientName }));
  return { months, delivery, quarters, internal, importedMonths, retainerNames, targetPct: input.targetPct, costVisible, teamVisible: cap !== null };
}
