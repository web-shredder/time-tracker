// The standard task list: the kinds of work people log time as.
//
// Each task answers one question, "what kind of work was this?", so two tasks never fit the same
// entry. Reports already split time by client and project, so a task names the kind of work, not
// the service line or the client. Every client project gets the client work list, internal
// projects get the internal list and the time off project gets the time off list.
//
// create_workspace (migrations 0021 and 0029) inserts this same list into a new workspace; a test
// checks that the two stay identical.
//
// Task groups are records since migration 0029 (public.task_groups, with a kind: client work,
// internal or time off). TASK_GROUPS below is the standard set every workspace starts with; an
// owner or admin can rename, reorder and add groups on the Tasks screen, so code that needs a
// task's kind or its group's order reads the group record, not these names. kindOfGroup is kept
// for the standard list and the standardization plan, which use the standard names.

/** Which projects a task belongs on: client work, internal work or time off. */
export type TaskKind = "client" | "internal" | "time_off";

export type TaskGroupInfo = { name: string; kind: TaskKind };

/** The groups the task picker shows, in order. Each group holds tasks of one kind. */
export const TASK_GROUPS: TaskGroupInfo[] = [
  { name: "Plan", kind: "client" },
  { name: "Create", kind: "client" },
  { name: "Optimize", kind: "client" },
  { name: "Implement", kind: "client" },
  { name: "Measure", kind: "client" },
  { name: "Run the account", kind: "client" },
  { name: "Internal", kind: "internal" },
  { name: "Time off", kind: "time_off" },
];

export type StandardTask = {
  /** Stable key for plans and tests. Not stored. */
  key: string;
  name: string;
  /** One sentence: what belongs in the task, then the nearest task it is confused with. */
  description: string;
  group: string;
  billable: boolean;
};

export const STANDARD_TASKS: StandardTask[] = [
  // Client work
  {
    key: "account-strategy",
    name: "Account strategy",
    description:
      "Roadmaps, priorities and recommendations for the client's search, content and website work. Use Research and audits for the research behind them.",
    group: "Plan",
    billable: true,
  },
  {
    key: "research-and-audits",
    name: "Research and audits",
    description:
      "Keyword, competitor and AI answer research, content audits and discovery. Use Technical SEO for crawl, indexing and speed audits.",
    group: "Plan",
    billable: true,
  },
  {
    key: "content-planning",
    name: "Content planning",
    description:
      "Choosing topics, keeping the content calendar and writing briefs. Use Content writing for drafting the piece itself.",
    group: "Plan",
    billable: true,
  },
  {
    key: "content-writing",
    name: "Content writing",
    description:
      "Drafting and editing pages, posts and other copy. Use Content management for publishing approved copy.",
    group: "Create",
    billable: true,
  },
  {
    key: "website-build",
    name: "Website build",
    description:
      "Designing, building, testing and launching website pages and features. Use Technical implementation for crawl, indexing and speed fixes.",
    group: "Create",
    billable: true,
  },
  {
    key: "on-page-optimization",
    name: "On-page optimization",
    description:
      "Writing titles, meta descriptions, headings, internal links and image alt text for existing pages. Use Content management for putting approved changes live.",
    group: "Optimize",
    billable: true,
  },
  {
    key: "technical-seo",
    name: "Technical SEO",
    description:
      "Finding and specifying fixes for crawling, indexing, redirects, page speed, structured data and Search Console errors. Use Technical implementation for making approved fixes.",
    group: "Optimize",
    billable: true,
  },
  {
    key: "local-listings",
    name: "Local listings",
    description:
      "Google Business Profile posts and edits, listing tools and reviews for each location. Use Content writing for location pages on the website.",
    group: "Optimize",
    billable: true,
  },
  {
    key: "content-management",
    name: "Content management",
    description:
      "Putting approved content live: CMS uploads and updates, YouTube titles and descriptions, and social posts. Use Content writing for drafting and editing the copy.",
    group: "Implement",
    billable: true,
  },
  {
    key: "technical-implementation",
    name: "Technical implementation",
    description:
      "Making approved technical fixes on the website: redirects, structured data, robots rules and page speed changes. Use Technical SEO for finding and specifying the fixes.",
    group: "Implement",
    billable: true,
  },
  {
    key: "analytics-setup",
    name: "Analytics setup",
    description:
      "Setting up tracking, tags, data connections and dashboards. Use Reporting and analysis for reading the numbers.",
    group: "Measure",
    billable: true,
  },
  {
    key: "reporting-and-analysis",
    name: "Reporting and analysis",
    description:
      "Preparing reports and looking into changes in traffic, rankings, AI answers and leads. Use Analytics setup for building the tracking or dashboard.",
    group: "Measure",
    billable: true,
  },
  {
    key: "client-meetings",
    name: "Client meetings",
    description:
      "Meetings with the client, including preparation and notes. Use Project management for team check-ins about the account.",
    group: "Run the account",
    billable: true,
  },
  {
    key: "client-communication",
    name: "Client communication",
    description:
      "Email, Slack and comments with the client outside meetings. Use Client meetings for scheduled calls.",
    group: "Run the account",
    billable: true,
  },
  {
    key: "project-management",
    name: "Project management",
    description:
      "Planning and assigning work, updating Asana and trackers, and team check-ins about the account. Use Client communication for messages to the client.",
    group: "Run the account",
    billable: true,
  },
  // Internal work
  {
    key: "internal-meetings",
    name: "Internal meetings",
    description:
      "Team meetings, one-on-ones and internal workshops. Use Training and learning for courses and trainings.",
    group: "Internal",
    billable: false,
  },
  {
    key: "admin-and-operations",
    name: "Admin and operations",
    description:
      "Email, planning your day, logging time, billing and office tasks. Use Internal meetings for meetings.",
    group: "Internal",
    billable: false,
  },
  {
    key: "sales-and-proposals",
    name: "Sales and proposals",
    description:
      "Calls with prospects and partners, estimates, proposals and statements of work. Use Marketing for work that promotes the agency to everyone.",
    group: "Internal",
    billable: false,
  },
  {
    key: "marketing",
    name: "Marketing",
    description:
      "Content, social posts, website updates and events that promote the agency. Use Sales and proposals for work on one prospect.",
    group: "Internal",
    billable: false,
  },
  {
    key: "training-and-learning",
    name: "Training and learning",
    description:
      "Courses, trainings, industry news and reading that build skills. Use Internal meetings for regular team meetings.",
    group: "Internal",
    billable: false,
  },
  {
    key: "product-and-tools",
    name: "Product and tools",
    description:
      "Building and improving internal software, automations and tools. Use Admin and operations for setting up accounts or paying for tools.",
    group: "Internal",
    billable: false,
  },
  {
    key: "hiring",
    name: "Hiring",
    description:
      "Job posts, candidate research, interviews and onboarding new people. Use Internal meetings for regular one-on-ones.",
    group: "Internal",
    billable: false,
  },
  // Time off
  {
    key: "vacation",
    name: "Vacation",
    description: "Paid time off you plan, including personal days. Use Sick for illness and medical appointments.",
    group: "Time off",
    billable: false,
  },
  {
    key: "sick",
    name: "Sick",
    description: "Illness and medical or dental appointments. Use Vacation for planned time off.",
    group: "Time off",
    billable: false,
  },
  {
    key: "holiday",
    name: "Holiday",
    description: "Days the company is closed. Use Vacation for days you choose to take off.",
    group: "Time off",
    billable: false,
  },
  {
    key: "other-leave",
    name: "Other leave",
    description: "Bereavement, jury duty, parental leave and other approved leave. Use Vacation for regular time off.",
    group: "Time off",
    billable: false,
  },
];

const GROUP_KIND = new Map(TASK_GROUPS.map((g) => [g.name, g.kind]));

/** The kind of a task from its group. A task without a known group counts as client work. */
export function kindOfGroup(group: string | null | undefined): TaskKind {
  return (group && GROUP_KIND.get(group)) || "client";
}

/** The kind of task list a project of this type gets. */
export function kindOfProjectType(type: string | null | undefined): TaskKind {
  if (type === "internal") return "internal";
  if (type === "time_off") return "time_off";
  return "client";
}

/** The groups of one kind, in picker order. */
export function groupsOf(kind: TaskKind): string[] {
  return TASK_GROUPS.filter((g) => g.kind === kind).map((g) => g.name);
}

/** Group order across all kinds, for sorting. Unknown groups sort last. */
export function groupRank(group: string | null | undefined): number {
  const i = TASK_GROUPS.findIndex((g) => g.name === group);
  return i === -1 ? TASK_GROUPS.length : i;
}

/** The standard tasks of one kind, in list order. */
export function standardTasksOf(kind: TaskKind): StandardTask[] {
  return STANDARD_TASKS.filter((t) => kindOfGroup(t.group) === kind);
}

/** Sort order inside each group: 1, 2, 3 in list order. */
export function standardSortOrder(task: StandardTask): number {
  return STANDARD_TASKS.filter((t) => t.group === task.group).indexOf(task) + 1;
}

export function standardTaskByKey(key: string): StandardTask | undefined {
  return STANDARD_TASKS.find((t) => t.key === key);
}
