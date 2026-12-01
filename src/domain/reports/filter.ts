// The filter the Time report's entry list accepts. Every report figure that comes from entries
// carries one, so a screen can link the number to the entries behind it.

export type ProjectType = "retainer" | "fixed_fee" | "hourly" | "internal" | "time_off";
export const PROJECT_TYPES: ProjectType[] = ["retainer", "fixed_fee", "hourly", "internal", "time_off"];

/** Every project type except time off: the types whose minutes count as logged time. */
export const WORK_TYPES: ProjectType[] = ["retainer", "fixed_fee", "hourly", "internal"];

export type EntryFilter = {
  /** First date, YYYY-MM-DD, included. */
  from: string;
  /** Last date, YYYY-MM-DD, included. */
  to: string;
  clientIds?: string[];
  projectIds?: string[];
  taskIds?: string[];
  memberIds?: string[];
  billable?: boolean;
  projectTypes?: ProjectType[];
  /** Teams: their people. Turned into memberIds by expandGroups (src/domain/groups/filter.ts). */
  teamIds?: string[];
  /** Project groups: their projects. Turned into projectIds by expandGroups. */
  projectGroupIds?: string[];
  /** Task groups: their tasks. Turned into taskIds by expandGroups. */
  taskGroupIds?: string[];
  /** Entries with an Asana task, or without one. */
  asana?: "with" | "without";
  /** Entries attached to these Asana tasks (gids). */
  asanaTaskGids?: string[];
};

/** True when the filter needs the Asana columns, which the report functions do not read. */
export function usesAsana(filter: EntryFilter): boolean {
  return filter.asana !== undefined || Boolean(filter.asanaTaskGids?.length);
}

/**
 * The filter as URL search parameters for the Time report: from, to, client, project, task, person,
 * billable, type, team, pgroup (project group), taskgroup, asana (with or without) and asanatask. "group" is the Time report's group-by.
 */
export function filterToSearchParams(filter: EntryFilter): URLSearchParams {
  const params = new URLSearchParams();
  params.set("from", filter.from);
  params.set("to", filter.to);
  for (const id of filter.clientIds ?? []) params.append("client", id);
  for (const id of filter.projectIds ?? []) params.append("project", id);
  for (const id of filter.taskIds ?? []) params.append("task", id);
  for (const id of filter.memberIds ?? []) params.append("person", id);
  if (filter.billable !== undefined) params.set("billable", filter.billable ? "yes" : "no");
  for (const t of filter.projectTypes ?? []) params.append("type", t);
  for (const id of filter.teamIds ?? []) params.append("team", id);
  for (const id of filter.projectGroupIds ?? []) params.append("pgroup", id);
  for (const id of filter.taskGroupIds ?? []) params.append("taskgroup", id);
  if (filter.asana) params.set("asana", filter.asana);
  for (const gid of filter.asanaTaskGids ?? []) params.append("asanatask", gid);
  return params;
}

/** Reads a filter written by filterToSearchParams. Ids and dates are checked by the loader. */
export function filterFromSearchParams(params: URLSearchParams): EntryFilter {
  const list = (key: string) => {
    const values = params.getAll(key).filter((v) => v !== "");
    return values.length > 0 ? values : undefined;
  };
  const billable = params.get("billable");
  const types = list("type")?.filter((t): t is ProjectType => (PROJECT_TYPES as string[]).includes(t));
  const filter: EntryFilter = { from: params.get("from") ?? "", to: params.get("to") ?? "" };
  const clientIds = list("client");
  const projectIds = list("project");
  const taskIds = list("task");
  const memberIds = list("person");
  if (clientIds) filter.clientIds = clientIds;
  if (projectIds) filter.projectIds = projectIds;
  if (taskIds) filter.taskIds = taskIds;
  if (memberIds) filter.memberIds = memberIds;
  if (billable === "yes") filter.billable = true;
  if (billable === "no") filter.billable = false;
  if (types && types.length > 0) filter.projectTypes = types;
  const teamIds = list("team");
  const projectGroupIds = list("pgroup");
  const taskGroupIds = list("taskgroup");
  if (teamIds) filter.teamIds = teamIds;
  if (projectGroupIds) filter.projectGroupIds = projectGroupIds;
  if (taskGroupIds) filter.taskGroupIds = taskGroupIds;
  const asana = params.get("asana");
  if (asana === "with" || asana === "without") filter.asana = asana;
  const asanaTaskGids = list("asanatask");
  if (asanaTaskGids) filter.asanaTaskGids = asanaTaskGids;
  return filter;
}
