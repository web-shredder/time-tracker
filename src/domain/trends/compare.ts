// "Compare groups" on Agency health: per project group, per month, the hours logged, the billable
// share and the fees, computed exactly as Agency health computes them for the whole workspace
// (buildAgencyHealth) over the group's projects only. A project in two groups counts in both.
// The caller's rows have already passed row-level security, so a manager's groups cover the
// projects they manage, and fees follow the same rules as the rest of the screen.

import type { EntryFilter } from "../reports/filter";
import type { RetainerHistory } from "../reports/retainers";
import { buildAgencyHealth } from "./agency";
import type { MonthRange } from "./range";
import type { ProjectMonth } from "./sql";

export type CompareMonth = {
  month: string;
  partial: boolean;
  loggedMinutes: number;
  billableShare: number | null;
  feeCents: number;
  /** The entries behind loggedMinutes. */
  filter: EntryFilter;
};

export type GroupSeries = {
  groupId: string;
  name: string;
  color: number;
  months: CompareMonth[];
  /** Complete months only. */
  totals: { loggedMinutes: number; billableMinutes: number; billableShare: number | null; feeCents: number };
};

export function compareGroups(input: {
  range: MonthRange;
  today: string;
  projectMonths: ProjectMonth[];
  histories: RetainerHistory[];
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
      targetPct: input.targetPct,
      costVisible: input.costVisible,
    });
    const months = health.months.map((m) => ({
      month: m.month,
      partial: m.partial,
      loggedMinutes: m.loggedMinutes,
      billableShare: m.billableShare,
      feeCents: m.feeCents,
      filter: { ...m.filters.logged, projectGroupIds: [g.id] },
    }));
    const complete = health.months.filter((m) => !m.partial);
    const logged = complete.reduce((s, m) => s + m.loggedMinutes, 0);
    const billable = complete.reduce((s, m) => s + m.billableMinutes, 0);
    return {
      groupId: g.id,
      name: g.name,
      color: g.color,
      months,
      totals: {
        loggedMinutes: logged,
        billableMinutes: billable,
        billableShare: logged > 0 ? billable / logged : null,
        feeCents: complete.reduce((s, m) => s + m.feeCents, 0),
      },
    };
  });
}
