// "Compare groups" on Agency health: per project group, per month, the hours logged, the billable
// share, the fees, the fee per hour worked and the retainer hours over allotment, computed exactly
// as Agency health computes them for the whole workspace (buildAgencyHealth, deliveryFor) over the
// group's projects only. A project in two groups counts in both. Two readings answer "which
// service line is growing, and which is over-serviced":
//   growth          hours in the last (up to) 3 complete months against the same number of
//                   complete months just before them; null without hours before
//   over-serviced   retainer hours over allotment in the complete months, with the fee per hour
//                   worked beside them
// The caller's rows have already passed row-level security, so a manager's groups cover the
// projects they manage, and fees follow the same rules as the rest of the screen.

import type { EntryFilter } from "../reports/filter";
import type { RetainerHistory } from "../reports/retainers";
import type { BillingInfo } from "../reports/revenue";
import { buildAgencyHealth, deliveryFor } from "./agency";
import { perHourCents } from "../reports/numbers";
import type { MonthRange } from "./range";
import type { ProjectMonth } from "./sql";

export type CompareMonth = {
  month: string;
  partial: boolean;
  loggedMinutes: number;
  billableShare: number | null;
  feeCents: number;
  /** Fees x 60 / client-work minutes; null for the partial month or without client work. */
  feePerHourCents: number | null;
  /** Retainer minutes over allotment, summed per retainer. */
  overMinutes: number;
  /** The entries behind loggedMinutes. */
  filter: EntryFilter;
};

export type GroupSeries = {
  groupId: string;
  name: string;
  color: number;
  months: CompareMonth[];
  /** Complete months only. */
  totals: {
    loggedMinutes: number;
    billableMinutes: number;
    billableShare: number | null;
    feeCents: number;
    feePerHourCents: number | null;
    overMinutes: number;
    /** Change in hours: recent complete months over the same number before them, minus 1. */
    growth: number | null;
    /** How many complete months each side of growth covers. */
    growthMonths: number;
  };
};

/** Hours of the last (up to) 3 complete months against the same number just before them. */
export function hoursGrowth(completeMinutes: number[]): { growth: number | null; months: number } {
  const n = Math.min(3, Math.floor(completeMinutes.length / 2));
  if (n === 0) return { growth: null, months: 0 };
  const recent = completeMinutes.slice(-n).reduce((s, m) => s + m, 0);
  const before = completeMinutes.slice(-2 * n, -n).reduce((s, m) => s + m, 0);
  return { growth: before > 0 ? recent / before - 1 : null, months: n };
}

export function compareGroups(input: {
  range: MonthRange;
  today: string;
  projectMonths: ProjectMonth[];
  histories: RetainerHistory[];
  billings?: BillingInfo[];
  groups: { id: string; name: string; color: number; projectIds: string[] }[];
  targetPct: number;
  costVisible: boolean;
}): GroupSeries[] {
  return input.groups.map((g) => {
    const ids = new Set(g.projectIds);
    const health = buildAgencyHealth({
      range: input.range,
      today: input.today,
      projectMonths: input.projectMonths.filter((p) => ids.has(p.projectId)),
      capacity: null,
      histories: input.histories.filter((h) => ids.has(h.projectId)),
      billings: (input.billings ?? []).filter((b) => ids.has(b.projectId)),
      targetPct: input.targetPct,
      costVisible: input.costVisible,
    });
    const histories = input.histories.filter((h) => ids.has(h.projectId));
    const months = health.months.map((m) => ({
      month: m.month,
      partial: m.partial,
      loggedMinutes: m.loggedMinutes,
      billableShare: m.billableShare,
      feeCents: m.feeCents,
      feePerHourCents: m.feePerHourCents,
      overMinutes: deliveryFor(histories, m.month).overMinutes,
      filter: { ...m.filters.logged, projectGroupIds: [g.id] },
    }));
    const complete = health.months.filter((m) => !m.partial);
    const logged = complete.reduce((s, m) => s + m.loggedMinutes, 0);
    const billable = complete.reduce((s, m) => s + m.billableMinutes, 0);
    const fees = complete.reduce((s, m) => s + m.feeCents, 0);
    const clientMinutes = complete.reduce((s, m) => s + m.clientMinutes, 0);
    const growth = hoursGrowth(complete.map((m) => m.loggedMinutes));
    return {
      groupId: g.id,
      name: g.name,
      color: g.color,
      months,
      totals: {
        loggedMinutes: logged,
        billableMinutes: billable,
        billableShare: logged > 0 ? billable / logged : null,
        feeCents: fees,
        feePerHourCents: perHourCents(fees, clientMinutes),
        overMinutes: months.filter((m) => !m.partial).reduce((s, m) => s + m.overMinutes, 0),
        growth: growth.growth,
        growthMonths: growth.months,
      },
    };
  });
}

export type CompareHighlights = {
  /** The group whose hours grew most, when one grew. */
  growing: { name: string; growth: number; months: number } | null;
  /** The group with the most retainer hours over allotment, when any ran over. */
  overServiced: { name: string; overMinutes: number; feePerHourCents: number | null } | null;
};

/** The two readings the comparison is for, in one sentence each on the screen. */
export function compareHighlights(series: GroupSeries[]): CompareHighlights {
  const grew = series.filter((s) => s.totals.growth !== null && s.totals.growth > 0).sort((a, b) => b.totals.growth! - a.totals.growth!)[0];
  const over = series
    .filter((s) => s.totals.overMinutes > 0)
    .sort((a, b) => b.totals.overMinutes - a.totals.overMinutes || (a.totals.feePerHourCents ?? Infinity) - (b.totals.feePerHourCents ?? Infinity))[0];
  return {
    growing: grew ? { name: grew.name, growth: grew.totals.growth!, months: grew.totals.growthMonths } : null,
    overServiced: over ? { name: over.name, overMinutes: over.totals.overMinutes, feePerHourCents: over.totals.feePerHourCents } : null,
  };
}
