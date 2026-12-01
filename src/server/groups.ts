"use server";

import { refresh } from "next/cache";
import { cleanName, context, dbMessage, fail, isId, NO_PERMISSION, type Result } from "./act";

// Actions for teams, project groups, parent clients and task groups (migrations 0026 to 0029).
// Each writes with the person's own client, so row-level security decides: owners and admins
// manage groups; a manager attaches and detaches teams, project groups and task group hides on the
// projects they manage. The role checks here only give a plainer message first.

const ADMIN_ONLY = "Only an owner or admin can change groups.";

function readColor(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 1;
}

function ids(value: unknown, what: string): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || !value.every(isId)) return fail(`Choose ${what} from the list.`);
  return { ok: true, value: [...new Set(value as string[])] };
}

async function admin(slug: string) {
  const c = await context(slug, "admin");
  if (!c.ok) return { ok: false as const, error: c.error === NO_PERMISSION ? ADMIN_ONLY : c.error };
  return c;
}

// ---------------------------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------------------------

export async function createTeam(slug: string, input: { name: string; color?: number; memberIds?: string[] }): Promise<Result<{ id: string }>> {
  const c = await admin(slug);
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const name = cleanName(input?.name, "team name", 60);
  if (!name.ok) return name;
  const members = ids(input.memberIds ?? [], "people");
  if (!members.ok) return members;
  const { data, error } = await db
    .from("teams")
    .insert({ workspace_id: m.workspaceId, name: name.value, color: readColor(input.color) })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, `A team named ${name.value} already exists.`));
  if (members.value.length) {
    const { error: e2 } = await db
      .from("team_members")
      .insert(members.value.map((id) => ({ team_id: data.id, member_id: id, workspace_id: m.workspaceId })));
    if (e2) return fail(dbMessage(e2));
  }
  refresh();
  return { ok: true, id: data.id as string };
}

export async function updateTeam(slug: string, id: string, input: { name: string; color: number }): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a team.");
  const name = cleanName(input?.name, "team name", 60);
  if (!name.ok) return name;
  const { data, error } = await c.ctx.db
    .from("teams")
    .update({ name: name.value, color: readColor(input.color) })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error, `A team named ${name.value} already exists.`));
  if (!data?.length) return fail(ADMIN_ONLY);
  refresh();
  return { ok: true };
}

/** Archiving a team takes away the project access it gave; restoring gives it back. */
export async function archiveTeam(slug: string, id: string, archived = true): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a team.");
  const { data, error } = await c.ctx.db
    .from("teams")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(ADMIN_ONLY);
  refresh();
  return { ok: true };
}

/** Adds people to a team. Each joins the team's projects. */
export async function addTeamMembers(slug: string, teamId: string, memberIds: string[]): Promise<Result<{ added: number }>> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(teamId)) return fail("Choose a team.");
  const members = ids(memberIds, "people");
  if (!members.ok) return members;
  if (!members.value.length) return { ok: true, added: 0 };
  const { data, error } = await c.ctx.db
    .from("team_members")
    .upsert(
      members.value.map((id) => ({ team_id: teamId, member_id: id, workspace_id: c.ctx.m.workspaceId })),
      { onConflict: "team_id,member_id", ignoreDuplicates: true },
    )
    .select("member_id");
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, added: data?.length ?? 0 };
}

/** Takes a person off a team, and off the projects they reached only through it. */
export async function removeTeamMember(slug: string, teamId: string, memberId: string): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(teamId) || !isId(memberId)) return fail("Choose a person.");
  const { error } = await c.ctx.db
    .from("team_members")
    .delete()
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("team_id", teamId)
    .eq("member_id", memberId);
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true };
}

/** Makes the project's teams exactly these. A manager may change only projects they manage. */
export async function setProjectTeams(slug: string, projectId: string, teamIds: string[]): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  const wanted = ids(teamIds, "teams");
  if (!wanted.ok) return wanted;
  const { data: existing, error: e1 } = await db.from("project_teams").select("team_id").eq("workspace_id", m.workspaceId).eq("project_id", projectId);
  if (e1) return fail(dbMessage(e1));
  const before = new Set((existing ?? []).map((r) => r.team_id as string));
  const removed = [...before].filter((id) => !wanted.value.includes(id));
  const added = wanted.value.filter((id) => !before.has(id));
  if (removed.length) {
    const { data, error } = await db.from("project_teams").delete().eq("project_id", projectId).in("team_id", removed).select("team_id");
    if (error) return fail(dbMessage(error));
    if ((data?.length ?? 0) !== removed.length) return fail(NO_PERMISSION);
  }
  if (added.length) {
    const { error } = await db
      .from("project_teams")
      .insert(added.map((id) => ({ project_id: projectId, team_id: id, workspace_id: m.workspaceId })));
    if (error) return fail(dbMessage(error));
  }
  refresh();
  return { ok: true };
}

/** The team whose managers also receive contract notices for the projects they manage, or none. */
export async function setNoticeTeam(slug: string, teamId: string | null): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (teamId !== null && !isId(teamId)) return fail("Choose a team.");
  const { data, error } = await c.ctx.db
    .from("workspaces")
    .update({ notice_team_id: teamId })
    .eq("id", c.ctx.m.workspaceId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Project groups
// ---------------------------------------------------------------------------------------------

export async function createProjectGroup(
  slug: string,
  input: { name: string; color?: number; projectIds?: string[] },
): Promise<Result<{ id: string }>> {
  const c = await admin(slug);
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const name = cleanName(input?.name, "group name", 60);
  if (!name.ok) return name;
  const projects = ids(input.projectIds ?? [], "projects");
  if (!projects.ok) return projects;
  const { data: last } = await db
    .from("project_groups")
    .select("sort_order")
    .eq("workspace_id", m.workspaceId)
    .order("sort_order", { ascending: false })
    .limit(1);
  const { data, error } = await db
    .from("project_groups")
    .insert({ workspace_id: m.workspaceId, name: name.value, color: readColor(input.color), sort_order: Number(last?.[0]?.sort_order ?? 0) + 1 })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, `A group named ${name.value} already exists.`));
  if (projects.value.length) {
    const { error: e2 } = await db
      .from("project_group_links")
      .insert(projects.value.map((p) => ({ project_id: p, group_id: data.id, workspace_id: m.workspaceId })));
    if (e2) return fail(dbMessage(e2));
  }
  refresh();
  return { ok: true, id: data.id as string };
}

export async function updateProjectGroup(slug: string, id: string, input: { name: string; color: number }): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a group.");
  const name = cleanName(input?.name, "group name", 60);
  if (!name.ok) return name;
  const { data, error } = await c.ctx.db
    .from("project_groups")
    .update({ name: name.value, color: readColor(input.color) })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error, `A group named ${name.value} already exists.`));
  if (!data?.length) return fail(ADMIN_ONLY);
  refresh();
  return { ok: true };
}

export async function archiveProjectGroup(slug: string, id: string, archived = true): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a group.");
  const { data, error } = await c.ctx.db
    .from("project_groups")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(ADMIN_ONLY);
  refresh();
  return { ok: true };
}

/** Puts the groups in this order. */
export async function reorderProjectGroups(slug: string, orderedIds: string[]): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  const list = ids(orderedIds, "groups");
  if (!list.ok) return list;
  for (const [i, id] of list.value.entries()) {
    const { error } = await c.ctx.db.from("project_groups").update({ sort_order: i + 1 }).eq("workspace_id", c.ctx.m.workspaceId).eq("id", id);
    if (error) return fail(dbMessage(error));
  }
  refresh();
  return { ok: true };
}

/** Makes the project's groups exactly these. A manager may change only projects they manage. */
export async function setProjectGroups(slug: string, projectId: string, groupIds: string[]): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  const wanted = ids(groupIds, "groups");
  if (!wanted.ok) return wanted;
  const { data: existing, error: e1 } = await db
    .from("project_group_links")
    .select("group_id")
    .eq("workspace_id", m.workspaceId)
    .eq("project_id", projectId);
  if (e1) return fail(dbMessage(e1));
  const before = new Set((existing ?? []).map((r) => r.group_id as string));
  const removed = [...before].filter((id) => !wanted.value.includes(id));
  const added = wanted.value.filter((id) => !before.has(id));
  if (removed.length) {
    const { data, error } = await db.from("project_group_links").delete().eq("project_id", projectId).in("group_id", removed).select("group_id");
    if (error) return fail(dbMessage(error));
    if ((data?.length ?? 0) !== removed.length) return fail(NO_PERMISSION);
  }
  if (added.length) {
    const { error } = await db
      .from("project_group_links")
      .insert(added.map((id) => ({ project_id: projectId, group_id: id, workspace_id: m.workspaceId })));
    if (error) return fail(dbMessage(error));
  }
  refresh();
  return { ok: true };
}

/** Adds projects to a group. Owner and admin, or a manager for the projects they manage. */
export async function addProjectsToGroup(slug: string, groupId: string, projectIds: string[]): Promise<Result<{ added: number }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(groupId)) return fail("Choose a group.");
  const projects = ids(projectIds, "projects");
  if (!projects.ok) return projects;
  if (!projects.value.length) return { ok: true, added: 0 };
  const { data, error } = await c.ctx.db
    .from("project_group_links")
    .upsert(
      projects.value.map((p) => ({ project_id: p, group_id: groupId, workspace_id: c.ctx.m.workspaceId })),
      { onConflict: "project_id,group_id", ignoreDuplicates: true },
    )
    .select("project_id");
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, added: data?.length ?? 0 };
}

// ---------------------------------------------------------------------------------------------
// Parent clients
// ---------------------------------------------------------------------------------------------

/** Sets or clears a client's parent. Owners and admins only; one level deep (the database checks). */
export async function setClientParent(slug: string, clientId: string, parentId: string | null): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return { ok: false, error: c.error === NO_PERMISSION ? "Only an owner or admin can change a client's parent." : c.error };
  if (!isId(clientId)) return fail("Choose a client.");
  if (parentId !== null && !isId(parentId)) return fail("Choose a parent client.");
  if (parentId === clientId) return fail("A client cannot be its own parent.");
  const { data, error } = await c.ctx.db
    .from("clients")
    .update({ parent_id: parentId })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", clientId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Task groups
// ---------------------------------------------------------------------------------------------

const KINDS = ["client_work", "internal", "time_off"] as const;

export async function createTaskGroup(slug: string, input: { name: string; kind: (typeof KINDS)[number] }): Promise<Result<{ id: string }>> {
  const c = await admin(slug);
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const name = cleanName(input?.name, "group name", 40);
  if (!name.ok) return name;
  if (!KINDS.includes(input.kind)) return fail("Choose client work, internal or time off.");
  const { data: last } = await db.from("task_groups").select("sort_order").eq("workspace_id", m.workspaceId).order("sort_order", { ascending: false }).limit(1);
  const { data, error } = await db
    .from("task_groups")
    .insert({ workspace_id: m.workspaceId, name: name.value, kind: input.kind, sort_order: Number(last?.[0]?.sort_order ?? 0) + 1 })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, `A group named ${name.value} already exists.`));
  refresh();
  return { ok: true, id: data.id as string };
}

export async function renameTaskGroup(slug: string, id: string, name: string): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a group.");
  const n = cleanName(name, "group name", 40);
  if (!n.ok) return n;
  const { data, error } = await c.ctx.db.from("task_groups").update({ name: n.value }).eq("workspace_id", c.ctx.m.workspaceId).eq("id", id).select("id");
  if (error) return fail(dbMessage(error, `A group named ${n.value} already exists.`));
  if (!data?.length) return fail(ADMIN_ONLY);
  refresh();
  return { ok: true };
}

/** Puts the task groups in this order: the picker and the Tasks screen follow it. */
export async function reorderTaskGroups(slug: string, orderedIds: string[]): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  const list = ids(orderedIds, "groups");
  if (!list.ok) return list;
  for (const [i, id] of list.value.entries()) {
    const { error } = await c.ctx.db.from("task_groups").update({ sort_order: i + 1 }).eq("workspace_id", c.ctx.m.workspaceId).eq("id", id);
    if (error) return fail(dbMessage(error));
  }
  refresh();
  return { ok: true };
}

/** Deletes an empty group. A group with tasks is refused: move its tasks first. */
export async function deleteTaskGroup(slug: string, id: string): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a group.");
  const { error } = await c.ctx.db.from("task_groups").delete().eq("workspace_id", c.ctx.m.workspaceId).eq("id", id);
  if (error) return fail(error.code === "23503" ? "Move this group's tasks to another group first." : dbMessage(error));
  refresh();
  return { ok: true };
}

/** Moves a task to another group, at the end of it. */
export async function moveTaskToGroup(slug: string, taskId: string, groupId: string): Promise<Result> {
  const c = await admin(slug);
  if (!c.ok) return c;
  if (!isId(taskId) || !isId(groupId)) return fail("Choose a task and a group.");
  const { db, m } = c.ctx;
  const { data: last } = await db.from("tasks").select("sort_order").eq("workspace_id", m.workspaceId).eq("group_id", groupId).order("sort_order", { ascending: false }).limit(1);
  const { data, error } = await db
    .from("tasks")
    .update({ group_id: groupId, sort_order: Number(last?.[0]?.sort_order ?? 0) + 1 })
    .eq("workspace_id", m.workspaceId)
    .eq("id", taskId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/** Shows or hides a task group in one project's task picker. The tasks stay on the project. */
export async function setTaskGroupHidden(slug: string, projectId: string, groupId: string, hidden: boolean): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(projectId) || !isId(groupId)) return fail("Choose a project and a group.");
  const { db, m } = c.ctx;
  if (hidden) {
    const { error } = await db
      .from("project_task_group_hides")
      .upsert({ project_id: projectId, group_id: groupId, workspace_id: m.workspaceId }, { onConflict: "project_id,group_id", ignoreDuplicates: true });
    if (error) return fail(dbMessage(error));
  } else {
    const { error } = await db.from("project_task_group_hides").delete().eq("project_id", projectId).eq("group_id", groupId);
    if (error) return fail(dbMessage(error));
  }
  refresh();
  return { ok: true };
}
