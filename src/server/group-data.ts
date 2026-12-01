import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GroupLookup } from "@/domain/groups/filter";

// Readers for the four kinds of group (migrations 0026 to 0029). They read with the caller's own
// client, so row-level security decides which rows come back; every member reads groups.

export type TeamInfo = { id: string; name: string; color: number; archived: boolean; memberIds: string[] };
export type ProjectGroupInfo = {
  id: string;
  name: string;
  color: number;
  sortOrder: number;
  archived: boolean;
  projectIds: string[];
};
export type TaskGroupKind = "client_work" | "internal" | "time_off";
export type TaskGroupInfo = { id: string; name: string; kind: TaskGroupKind; sortOrder: number; taskIds: string[] };

export type Groups = {
  teams: TeamInfo[];
  projectGroups: ProjectGroupInfo[];
  taskGroups: TaskGroupInfo[];
  /** Child client id to parent client id. */
  clientParents: Record<string, string>;
};

/** Every group of the workspace with its people, projects or tasks, and each child client's parent. */
export async function loadGroups(db: SupabaseClient, workspaceId: string): Promise<Groups> {
  const [teams, teamMembers, groups, links, taskGroups, tasks, clients] = await Promise.all([
    db.from("teams").select("id, name, color, archived_at").eq("workspace_id", workspaceId).order("name"),
    db.from("team_members").select("team_id, member_id").eq("workspace_id", workspaceId),
    db.from("project_groups").select("id, name, color, sort_order, archived_at").eq("workspace_id", workspaceId).order("sort_order").order("name"),
    db.from("project_group_links").select("group_id, project_id").eq("workspace_id", workspaceId),
    db.from("task_groups").select("id, name, kind, sort_order").eq("workspace_id", workspaceId).order("sort_order").order("name"),
    db.from("tasks").select("id, group_id").eq("workspace_id", workspaceId).not("group_id", "is", null).limit(5000),
    db.from("clients").select("id, parent_id").eq("workspace_id", workspaceId).not("parent_id", "is", null),
  ]);
  for (const [what, r] of [
    ["teams", teams],
    ["team members", teamMembers],
    ["project groups", groups],
    ["project group links", links],
    ["task groups", taskGroups],
    ["tasks", tasks],
    ["client parents", clients],
  ] as const) {
    if (r.error) throw new Error(`Could not read ${what}: ${r.error.message}`);
  }
  const collect = (rows: Record<string, unknown>[], key: string, value: string) => {
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r[key] as string, [...(out.get(r[key] as string) ?? []), r[value] as string]);
    return out;
  };
  const byTeam = collect(teamMembers.data ?? [], "team_id", "member_id");
  const byGroup = collect(links.data ?? [], "group_id", "project_id");
  const byTaskGroup = collect(tasks.data ?? [], "group_id", "id");
  return {
    teams: (teams.data ?? []).map((t) => ({
      id: t.id as string,
      name: t.name as string,
      color: Number(t.color),
      archived: t.archived_at !== null,
      memberIds: byTeam.get(t.id as string) ?? [],
    })),
    projectGroups: (groups.data ?? []).map((g) => ({
      id: g.id as string,
      name: g.name as string,
      color: Number(g.color),
      sortOrder: Number(g.sort_order),
      archived: g.archived_at !== null,
      projectIds: byGroup.get(g.id as string) ?? [],
    })),
    taskGroups: (taskGroups.data ?? []).map((g) => ({
      id: g.id as string,
      name: g.name as string,
      kind: g.kind as TaskGroupKind,
      sortOrder: Number(g.sort_order),
      taskIds: byTaskGroup.get(g.id as string) ?? [],
    })),
    clientParents: Object.fromEntries((clients.data ?? []).map((c) => [c.id as string, c.parent_id as string])),
  };
}

/** The lookup expandGroups (src/domain/groups/filter.ts) needs. */
export function groupLookup(groups: Groups): GroupLookup {
  return {
    teamMembers: new Map(groups.teams.map((t) => [t.id, t.memberIds])),
    groupProjects: new Map(groups.projectGroups.map((g) => [g.id, g.projectIds])),
    groupTasks: new Map(groups.taskGroups.map((g) => [g.id, g.taskIds])),
  };
}
