// Links from an assistant answer to the report screen that shows the same figures. The report
// screens keep their filters in the URL, so each link carries the filter the tool used.

import { filterToSearchParams, type EntryFilter } from "../reports/filter";

export function timeReportLink(
  slug: string,
  filter: EntryFilter,
  opts: { group?: string; then?: string | null; view?: "entries" } = {},
): string {
  const params = filterToSearchParams(filter);
  if (opts.group) params.set("group", opts.group);
  if (opts.then) params.set("then", opts.then);
  if (opts.view) params.set("view", opts.view);
  return `/w/${slug}/reports/time?${params.toString()}`;
}

/** month is YYYY-MM-01. */
export function retainersLink(slug: string, month: string): string {
  return `/w/${slug}/reports/retainers?month=${month.slice(0, 7)}`;
}

export function capacityLink(slug: string, q: { from: string; to: string; period: "week" | "month" }): string {
  return `/w/${slug}/reports/capacity?${new URLSearchParams({ from: q.from, to: q.to, period: q.period }).toString()}`;
}

/** fromMonth and toMonth are YYYY-MM-01. */
export function efficiencyLink(slug: string, fromMonth: string, toMonth: string): string {
  return `/w/${slug}/reports/efficiency?from=${fromMonth.slice(0, 7)}&to=${toMonth.slice(0, 7)}`;
}

/** The Time screen on the week that holds date. */
export function timeScreenLink(slug: string, date: string): string {
  return `/w/${slug}/time?week=${date}`;
}

/** Only links into this workspace are drawn as links in the panel. */
export function isWorkspaceLink(href: string, slug: string): boolean {
  return href.startsWith(`/w/${slug}/`) && !href.includes("//", 1) && !/[\s<>"']/.test(href);
}

/** The Team screen on the week that starts on weekStart. */
export function teamLink(slug: string, weekStart: string): string {
  return `/w/${slug}/team?week=${weekStart}`;
}
