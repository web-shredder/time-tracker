// Named standard task lists an owner can start a workspace's client work list from.
//
// Each template is a complete client work list in the standard groups (TASK_GROUPS); a template
// may leave a group empty.
// Internal and time off tasks are the same in every template (STANDARD_TASKS), so a template
// swap changes only client work tasks. create_workspace still creates "Search and content".
//
// public.use_task_template (migration 0041) swaps a workspace's client work standard tasks for a
// template's, and refuses once an entry or a running timer uses one of the tasks it would remove.

import { STANDARD_TASKS, kindOfGroup, type StandardTask } from "./standard";

export type TaskTemplate = {
  key: "search-and-content" | "paid-media";
  name: string;
  /** One sentence for the chooser: the kind of agency the list fits. */
  summary: string;
  /** Client work tasks only, in list order. */
  tasks: StandardTask[];
};

const paid = (key: string, name: string, group: string, description: string): StandardTask => ({
  key,
  name,
  group,
  description,
  billable: true,
});

export const TASK_TEMPLATES: TaskTemplate[] = [
  {
    key: "search-and-content",
    name: "Search and content",
    summary: "SEO, content and website work: strategy, research, writing, website builds, optimization and reporting.",
    tasks: STANDARD_TASKS.filter((t) => kindOfGroup(t.group) === "client"),
  },
  {
    key: "paid-media",
    name: "Paid media",
    summary: "Paid search, paid social and shopping: media planning, campaign builds, creative, feeds, management and testing.",
    tasks: [
      paid("account-strategy", "Account strategy", "Plan", "Goals, channel mix, roadmaps and recommendations for the account. Use Media planning for budgets and forecasts."),
      paid("research-and-audits", "Research and audits", "Plan", "Account audits, keyword, audience and competitor research. Use Tracking setup for auditing tags and conversions."),
      paid("media-planning", "Media planning", "Plan", "Budgets, forecasts, flighting and channel allocation. Use Account strategy for goals and recommendations."),
      paid("campaign-build", "Campaign build", "Create", "Building and launching campaigns, ad groups, audiences and targeting. Use Campaign management for changes to live campaigns."),
      paid("ad-creative-and-copy", "Ad creative and copy", "Create", "Writing ad copy and briefing, making or resizing creative. Use Landing pages for the page an ad leads to."),
      paid("landing-pages", "Landing pages", "Create", "Building or editing the pages ads lead to. Use Ad creative and copy for the ads themselves."),
      paid("feeds-and-catalogs", "Feeds and catalogs", "Create", "Product feeds, catalogs and merchant accounts for shopping and social commerce. Use Campaign build for the campaigns that use them."),
      paid("campaign-management", "Campaign management", "Optimize", "Bids, budgets, pacing, negatives, placements and other changes to live campaigns. Use Testing for planned experiments."),
      paid("testing", "Testing", "Optimize", "Planned ad, audience, bid strategy and landing page experiments and reading their results. Use Campaign management for routine changes."),
      paid("tracking-setup", "Tracking setup", "Measure", "Conversion tracking, tags, pixels, offline conversion imports and data connections. Use Reporting and analysis for reading the numbers."),
      paid("reporting-and-analysis", "Reporting and analysis", "Measure", "Preparing reports and looking into changes in spend, leads, revenue and return. Use Tracking setup for building the tracking or dashboard."),
      paid("client-meetings", "Client meetings", "Run the account", "Meetings with the client, including preparation and notes. Use Project management for team check-ins about the account."),
      paid("client-communication", "Client communication", "Run the account", "Email, Slack and comments with the client outside meetings. Use Client meetings for scheduled calls."),
      paid("project-management", "Project management", "Run the account", "Planning and assigning work, updating trackers, billing questions and team check-ins about the account. Use Client communication for messages to the client."),
    ],
  },
];

export function templateByKey(key: string): TaskTemplate | undefined {
  return TASK_TEMPLATES.find((t) => t.key === key);
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * The template whose client work task names are exactly the workspace's active client work
 * standard task names (any order, ignoring case), or null for a list the owner has changed.
 */
export function matchTemplate(clientTaskNames: string[]): TaskTemplate | null {
  const have = [...new Set(clientTaskNames.map(norm))].sort().join("|");
  return TASK_TEMPLATES.find((t) => t.tasks.map((x) => norm(x.name)).sort().join("|") === have) ?? null;
}

/** Sort order inside each group, 1, 2, 3 in template order. */
export function templateSortOrder(template: TaskTemplate, task: StandardTask): number {
  return template.tasks.filter((t) => t.group === task.group).indexOf(task) + 1;
}
