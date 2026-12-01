// Group filters for the reports. A team stands for its people, a project group for its projects
// and a task group for its tasks. expandGroups turns each into the filter's own id lists and
// intersects them with any ids already there, so a group filter can only narrow a report: the
// report functions then apply row-level security to what is left, exactly as without groups.

import type { EntryFilter } from "@/domain/reports/filter";

/** An id no row has. A list holding only this matches nothing (an empty list means "no filter"). */
export const NO_MATCH_ID = "00000000-0000-0000-0000-000000000000";

export type GroupLookup = {
  /** Team id to its people's member ids. */
  teamMembers?: Map<string, string[]>;
  /** Project group id to its project ids. */
  groupProjects?: Map<string, string[]>;
  /** Task group id to its task ids. */
  groupTasks?: Map<string, string[]>;
};

function union(ids: string[], map: Map<string, string[]> | undefined): Set<string> {
  const out = new Set<string>();
  for (const id of ids) for (const x of map?.get(id) ?? []) out.add(x);
  return out;
}

function narrow(existing: string[] | undefined, allowed: Set<string>): string[] {
  const list = existing ? existing.filter((id) => allowed.has(id)) : [...allowed];
  return list.length > 0 ? list : [NO_MATCH_ID];
}

/**
 * The filter with teamIds, projectGroupIds and taskGroupIds turned into memberIds, projectIds and
 * taskIds. A group with nothing in it matches nothing. The group fields are kept, so links built
 * from the result still carry them.
 */
export function expandGroups(filter: EntryFilter, lookup: GroupLookup): EntryFilter {
  const out: EntryFilter = { ...filter };
  if (filter.teamIds && filter.teamIds.length > 0) {
    out.memberIds = narrow(filter.memberIds, union(filter.teamIds, lookup.teamMembers));
  }
  if (filter.projectGroupIds && filter.projectGroupIds.length > 0) {
    out.projectIds = narrow(filter.projectIds, union(filter.projectGroupIds, lookup.groupProjects));
  }
  if (filter.taskGroupIds && filter.taskGroupIds.length > 0) {
    out.taskIds = narrow(filter.taskIds, union(filter.taskGroupIds, lookup.groupTasks));
  }
  return out;
}

/** True when a row's id passes a group filter: no filter, or the id is in one of the groups. */
export function inGroups(id: string, groupIds: string[] | undefined, map: Map<string, string[]> | undefined): boolean {
  if (!groupIds || groupIds.length === 0) return true;
  return union(groupIds, map).has(id);
}
