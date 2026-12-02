// What the Ask agent's tools send to the model: the loaders' results with hours as two-decimal
// strings, money as dollars, a link to the screen that shows the same figures, and nothing the
// loaders did not return. A figure the database withholds from the caller (cost and margin for
// everyone but an owner, billable amounts for a member) comes back null from the loaders, and
// these functions leave its key out entirely, so the model never sees a placeholder for it.

import { capacityLink, efficiencyLink, retainersLink, teamLink, timeReportLink } from "@/domain/assistant/links";
import type { CapacityReport, MissingTimeRow } from "@/domain/reports/capacity";
import type { EfficiencyReport } from "@/domain/reports/efficiency";
import type { EntryFilter } from "@/domain/reports/filter";
import type { RetainersReport } from "@/domain/reports/retainers";
import { PROJECT_STATUS_WORDS, type ProjectFeeSource, type ProjectsReport } from "@/domain/reports/projects";
import type { TimeEntryRow, TimeGroups } from "@/domain/reports/time";
import { dollars, hours } from "./shared";

type Json = Record<string, unknown>;

/** Copies the entries of obj whose value is not null or undefined. */
function present(obj: Json): Json {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
}

const money = (cents: number | null | undefined) => (cents === null || cents === undefined ? null : dollars(cents));
const pct = (share: number | null | undefined) => (share === null || share === undefined ? null : `${Math.round(share * 100)}%`);

export type FilterKind = "client" | "project" | "task" | "person" | "team" | "projectGroup" | "taskGroup";

const KIND_PLURAL: Record<FilterKind, string> = {
  client: "clients",
  project: "projects",
  task: "tasks",
  person: "people",
  team: "teams",
  projectGroup: "project groups",
  taskGroup: "task groups",
};

export function describeFilter(filter: EntryFilter, names: (kind: FilterKind, id: string) => string): string {
  const parts = [`${filter.from} to ${filter.to}`];
  const list = (kind: FilterKind, ids?: string[]) =>
    ids && ids.length > 0 ? `${KIND_PLURAL[kind]}: ${ids.map((id) => names(kind, id)).join(", ")}` : null;
  for (const p of [
    list("client", filter.clientIds),
    list("project", filter.projectIds),
    list("task", filter.taskIds),
    list("person", filter.memberIds),
    list("team", filter.teamIds),
    list("projectGroup", filter.projectGroupIds),
    list("taskGroup", filter.taskGroupIds),
  ]) {
    if (p) parts.push(p);
  }
  if (filter.billable !== undefined) parts.push(filter.billable ? "billable only" : "non-billable only");
  if (filter.projectTypes?.length) parts.push(`project types: ${filter.projectTypes.join(", ")}`);
  return parts.join("; ");
}

export function shapeTimeGroups(slug: string, groups: TimeGroups, filterText: string): Json {
  const figures = (g: { minutes: number; billableMinutes: number; billableAmountCents: number | null }) =>
    present({ hours: hours(g.minutes), billableHours: hours(g.billableMinutes), billableAmount: money(g.billableAmountCents) });
  return {
    filter: filterText,
    groupedBy: groups.thenBy ? `${groups.groupBy}, then ${groups.thenBy}` : groups.groupBy,
    total: figures(groups.totals),
    groups: groups.groups.slice(0, 60).map((g) => ({
      [groups.groupBy]: g.label,
      ...figures(g),
      ...(g.children.length > 0
        ? { [groups.thenBy ?? "children"]: g.children.slice(0, 20).map((c) => ({ name: c.label, ...figures(c) })) }
        : {}),
    })),
    ...(groups.groups.length > 60 ? { note: `Showing 60 of ${groups.groups.length} groups.` } : {}),
    link: timeReportLink(slug, groups.totals.filter, { group: groups.groupBy, then: groups.thenBy }),
  };
}

export function shapeEntries(
  slug: string,
  page: { rows: TimeEntryRow[]; total: number; totalMinutes: number; offset: number },
  filter: EntryFilter,
  filterText: string,
): Json {
  return {
    filter: filterText,
    entriesMatching: page.total,
    totalHours: hours(page.totalMinutes),
    showing: `${page.rows.length === 0 ? 0 : page.offset + 1} to ${page.offset + page.rows.length}`,
    entries: page.rows.map((r) =>
      present({
        date: r.date,
        person: r.memberName,
        client: r.clientName,
        project: r.projectName,
        task: r.taskName,
        hours: hours(r.minutes),
        billable: r.billable,
        billableAmount: money(r.billableAmountCents),
        note: r.note.length > 200 ? `${r.note.slice(0, 200)}...` : r.note,
      }),
    ),
    link: timeReportLink(slug, filter, { view: "entries" }),
  };
}

export function shapeRetainers(slug: string, report: RetainersReport): Json {
  return {
    month: report.month.slice(0, 7),
    workingDaysLeft: report.progress.workingDaysLeft,
    statusMeaning:
      "over: used more than allotted. projected_over: on pace to exceed the allotment. under: under half used with fewer than six working days left. on_track: none of these. no_hours: No hours set, the month's terms have no monthly hours (a fee only), so hours used have no allotment and the retainer is never over or under. allottedHours already includes carriedInHours.",
    retainers: report.rows.map((r) =>
      present({
        client: r.clientName,
        project: r.projectName,
        status: r.status,
        usedHours: hours(r.usedMinutes),
        allottedHours: hours(r.allottedMinutes),
        overByHours: r.usedMinutes > r.allottedMinutes ? hours(r.usedMinutes - r.allottedMinutes) : null,
        carriedInHours: r.carriedInMinutes > 0 ? hours(r.carriedInMinutes) : null,
        projectedHours: r.projectedMinutes === null ? null : hours(r.projectedMinutes),
        monthlyFee: money(r.monthlyFeeCents),
        effectiveHourlyRate: money(r.effectiveHourlyRateCents),
        cost: money(r.costCents),
        margin: money(r.marginCents),
        entriesLink: timeReportLink(slug, r.filters.used, { view: "entries" }),
      }),
    ),
    link: retainersLink(slug, report.month),
  };
}

const FEE_SOURCE_WORDS: Record<ProjectFeeSource, string | null> = {
  total_fee: "total fee",
  billed: "billed to date",
  rate: "hours at rate to date",
  mixed: "billed and hours at rate to date",
  none: null,
};

/**
 * The Projects report: hours to date against each hours budget. Fees, fee per hour and margin
 * come null from the loader where the caller may not see them, and their keys are left out.
 */
export function shapeProjects(slug: string, report: ProjectsReport): Json {
  return {
    today: report.today,
    hoursAre: "to date, from the project's first entry or start date to today; not for one month",
    statusMeaning:
      "Over budget: hours used exceed the hours budget. Projected over: projected hours at the end date exceed the budget by more than 5%, or the share of the budget used leads the share of the schedule elapsed by more than 15 points. Past end date: the end date passed and time was logged after it. No hours budget: none is set (estimatedBudgetHours is a suggestion from the fee, not a decision). Not started: today is before the start date.",
    projects: report.rows.map((r) =>
      present({
        client: r.clientName,
        project: r.projectName,
        type: r.type === "hourly" ? "Hourly" : "Fixed fee",
        status: PROJECT_STATUS_WORDS[r.status],
        usedHours: hours(r.usedMinutes),
        budgetHours: r.budgetMinutes === null ? null : hours(r.budgetMinutes),
        budgetIsEstimate: r.budgetSource === "estimated" ? true : null,
        estimatedBudgetHours: r.estimate ? hours(r.estimate.minutes) : null,
        budgetUsed: pct(r.budgetShare),
        scheduleElapsed: pct(r.scheduleShare),
        projectedHoursAtEnd: r.projection && r.projection.method !== "ended" ? hours(r.projection.minutes) : null,
        startsOn: r.startsOn,
        endsOn: r.endsOn,
        [r.type === "hourly" ? "cap" : "totalFee"]: money(r.feeCents),
        feeToDate: money(r.feeToDateCents),
        feeSource: r.feeToDateCents === null ? null : FEE_SOURCE_WORDS[r.feeSource],
        feePerHourWorked: money(r.feePerHourCents),
        margin: money(r.marginCents),
        entriesLink: timeReportLink(slug, r.filter, { view: "entries" }),
      }),
    ),
    link: `/w/${slug}/reports/projects`,
  };
}

export function shapeCapacity(slug: string, report: CapacityReport): Json {
  const figures = (f: CapacityReport["totals"]["total"]) => ({
    availableHours: hours(f.availableMinutes),
    loggedHours: hours(f.loggedMinutes),
    billableHours: hours(f.billableMinutes),
    timeOffHours: hours(f.timeOffMinutes),
    hoursLeft: hours(Math.max(0, f.availableMinutes - f.loggedMinutes)),
    ...present({ utilization: pct(f.utilization) }),
  });
  return {
    range: `${report.from} to ${report.to}`,
    meaning:
      "available = capacity minus company holidays and time off; hoursLeft = available minus logged (time off excluded), never below 0; utilization = billable / available.",
    people: report.people.slice(0, 100).map((p) => ({ person: p.name, ...figures(p.total) })),
    total: figures(report.totals.total),
    ...(report.soldVsDeliverable
      ? {
          soldVsDeliverable: report.soldVsDeliverable.map((m) => ({
            month: m.month.slice(0, 7),
            soldHours: hours(m.soldMinutes),
            deliverableHours: hours(m.deliverableMinutes),
            hoursStillToSell: hours(m.differenceMinutes),
          })),
        }
      : {}),
    link: capacityLink(slug, { from: report.from, to: report.to, period: report.period }),
  };
}

export function shapeEfficiency(slug: string, report: EfficiencyReport): Json {
  return {
    range: `${report.from} to ${report.to}`,
    loggedHours: hours(report.totals.loggedMinutes),
    billableHours: hours(report.totals.billableMinutes),
    ...present({ billableShare: pct(report.totals.billableShare) }),
    internalProjects: report.internal.slice(0, 20).map((p) => ({
      project: p.projectName,
      hours: hours(p.minutes),
      nonBillableHours: hours(p.nonBillableMinutes),
    })),
    clients: report.clients.slice(0, 60).map((c) =>
      present({
        client: c.clientName,
        hours: hours(c.minutes),
        billableHours: hours(c.billableMinutes),
        fees: dollars(c.feeCents),
        effectiveHourlyRate: money(c.effectiveHourlyRateCents),
        cost: money(c.costCents),
        margin: money(c.marginCents),
        marginPerHour: money(c.marginPerHourCents),
        hoursOverAllotment: c.overAllotmentMinutes > 0 ? hours(c.overAllotmentMinutes) : null,
        overAllotmentCost: c.overAllotmentMinutes > 0 ? money(c.overAllotmentCostCents) : null,
      }),
    ),
    link: efficiencyLink(slug, report.from, report.to.slice(0, 7) + "-01"),
  };
}

export function shapeMissingTime(slug: string, weekStart: string, weekEnd: string, people: MissingTimeRow[]): Json {
  return {
    week: `${weekStart} to ${weekEnd}`,
    people: people.map((p) => ({
      person: p.name,
      loggedHours: hours(p.loggedMinutes),
      weeklyCapacityHours: hours(p.weeklyCapacityMinutes),
      timeOffHours: hours(p.timeOffMinutes),
      daysWithNoEntries: p.missingDays,
    })),
    link: teamLink(slug, weekStart),
  };
}
