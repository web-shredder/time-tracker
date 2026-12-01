// Ask's reads for AI usage, Asana tasks and the forecast: what the model sees. Pure shaping, so the
// limits and the owner-only rule are tested without a model. Asana task names and usage notes are
// data from outside the app; they reach the model as quoted values inside JSON, never as
// instructions (DATA_RULE in shared.ts), and are cut to a short length.

import type { PickerAsanaTask } from "@/domain/asana/tasks";
import type { Forecast } from "@/domain/asana/forecast";
import type { UsageRow } from "@/server/usage/rows";

export const USAGE_GROUP_BYS = ["client", "project", "model", "month"] as const;
export type UsageGroupBy = (typeof USAGE_GROUP_BYS)[number];

const MAX_GROUPS = 40;
const MAX_TASKS = 40;
const NAME_MAX = 120;

const clip = (s: string | null | undefined, n = NAME_MAX) => (s ? (s.length > n ? `${s.slice(0, n)}...` : s) : s);
const dollars = (cents: number) => `$${(Math.round(cents) / 100).toFixed(2)}`;
const hoursOf = (minutes: number) => Math.round((minutes / 60) * 10) / 10;

/** Usage totals grouped one way, largest first. Cost only when the rows carry it (an owner). */
export function shapeUsageTotals(slug: string, rows: UsageRow[], groupBy: UsageGroupBy, from: string, to: string) {
  const costVisible = rows.some((r) => r.costCents !== null);
  const groups = new Map<string, { name: string; requests: number; tokensIn: number; tokensOut: number; costCents: number }>();
  for (const r of rows) {
    const key = groupBy === "client" ? r.clientId : groupBy === "project" ? r.projectId : groupBy === "model" ? r.model.toLowerCase() : r.entryDate.slice(0, 7);
    const name = groupBy === "client" ? r.clientName : groupBy === "project" ? `${r.clientName}, ${r.projectName}` : groupBy === "model" ? r.model : r.entryDate.slice(0, 7);
    const g = groups.get(key) ?? { name, requests: 0, tokensIn: 0, tokensOut: 0, costCents: 0 };
    g.requests += r.requests;
    g.tokensIn += r.inputTokens + r.cachedInputTokens;
    g.tokensOut += r.outputTokens;
    g.costCents += r.costCents ?? 0;
    groups.set(key, g);
  }
  const list = [...groups.values()].sort((a, b) => (groupBy === "month" ? a.name.localeCompare(b.name) : b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut)));
  return {
    range: `${from} to ${to}`,
    groupedBy: groupBy,
    entries: rows.length,
    totals: {
      requests: list.reduce((s, g) => s + g.requests, 0),
      tokensIn: list.reduce((s, g) => s + g.tokensIn, 0),
      tokensOut: list.reduce((s, g) => s + g.tokensOut, 0),
      ...(costVisible ? { cost: dollars(list.reduce((s, g) => s + g.costCents, 0)) } : {}),
    },
    groups: list.slice(0, MAX_GROUPS).map(
      (g): Record<string, string | number> => ({
        [groupBy]: clip(g.name) ?? "",
        requests: g.requests,
        tokensIn: g.tokensIn,
        tokensOut: g.tokensOut,
        ...(costVisible ? { cost: dollars(g.costCents) } : {}),
      }),
    ),
    ...(list.length > MAX_GROUPS ? { moreGroups: list.length - MAX_GROUPS } : {}),
    link: `/w/${slug}/time/usage?from=${from}&to=${to}`,
  };
}

/** A project's open Asana tasks, the person's own first. */
export function shapeAsanaTasks(slug: string, projectName: string, linked: boolean, tasks: PickerAsanaTask[]) {
  if (!linked) return { project: projectName, linked: false, note: "This project has no Asana project linked. An owner or admin links one on the project page." };
  return {
    project: projectName,
    openTasks: tasks.length,
    tasks: tasks.slice(0, MAX_TASKS).map((t) => ({
      gid: t.gid,
      name: clip(t.name),
      ...(t.sectionName ? { section: clip(t.sectionName, 60) } : {}),
      ...(t.dueOn ? { due: t.dueOn } : {}),
      ...(t.assigneeEmail ? { assignee: t.assigneeEmail } : {}),
    })),
    ...(tasks.length > MAX_TASKS ? { moreTasks: tasks.length - MAX_TASKS } : {}),
    link: `/w/${slug}/projects`,
  };
}

/** The forecast's decisions first, then people and clients by week, in hours. */
export function shapeForecast(slug: string, f: Forecast) {
  return {
    basis:
      "Only open tasks in linked Asana projects with a due date. A task's hours are its estimate, else the median logged hours of completed tasks in the same project and section (5 or more), else the project; those are marked fromHistory.",
    weeks: `${f.weekStarts[0]} to ${f.horizonEnd}`,
    expectedHours: hoursOf(f.totals.expected),
    fromHistoryHours: hoursOf(f.totals.fromHistory),
    overloadedWeeks: f.needs.overloads.slice(0, 20).map((o) => ({ person: o.name, week: o.weekStart, expectedHours: hoursOf(o.expected), availableHours: hoursOf(o.available), overHours: hoursOf(o.over) })),
    retainersOverThisMonth: f.needs.retainersOver.map((r) => ({
      client: r.clientName,
      project: r.projectName,
      expectedHours: hoursOf(r.expected),
      remainingHours: r.remainingMinutes === null ? null : hoursOf(r.remainingMinutes),
    })),
    tasksWithoutAssignee: f.needs.noAssignee.length,
    tasksWithoutDueDate: f.needs.noDueDate.length,
    tasksWithoutEstimate: f.needs.noEstimate.length,
    people: f.people
      .filter((p) => p.expected > 0)
      .map((p) => ({
        person: p.name,
        weeks: p.weeks.filter((w) => w.expected > 0).map((w) => ({ week: w.weekStart, expectedHours: hoursOf(w.expected), ...(w.available !== null ? { availableHours: hoursOf(w.available) } : {}) })),
      })),
    clients: f.clients.slice(0, 20).map((c) => ({ client: c.clientName, expectedHours: hoursOf(c.expected) })),
    link: `/w/${slug}/reports/forecast`,
  };
}
