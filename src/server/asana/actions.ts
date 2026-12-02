"use server";

// Server actions for the Asana connection, links and the task picker. The workspace comes from
// the caller's membership (slug), never from the browser. Links are written with the person's own
// session, so row-level security and the link trigger (owners and admins only) decide; the token
// store and the cache writes use the secret key (store.ts). Nothing is written to Asana.

import { refuseDemo } from "@/server/demo/guard";
import { isAsanaGid, sortPickerTasks, taskGidFromUrl, toCachedTask, type PickerAsanaTask } from "@/domain/asana/tasks";
import { suggestLinks, type LinkSuggestion } from "@/domain/asana/suggest";
import { atLeast, context, dbMessage, isId, type Result } from "../act";
import { logoUrl } from "../logos/url";
import { asanaErrorMessage, getMe, getTask, listNumberFields, listProjects, type AsanaNumberField, type AsanaProject } from "./client";
import {
  asanaEnabled,
  deleteAsanaConnection,
  loadAsanaConnection,
  saveAsanaConnection,
  setEstimateField,
  writeProjectTasks,
} from "./store";
import { refreshAsanaProjects } from "./sync";

export type AsanaStatus = {
  enabled: boolean;
  connected: boolean;
  workspaceName: string | null;
  userName: string | null;
  connectedByName: string | null;
  connectedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  estimateFieldGid: string | null;
  estimateFieldName: string | null;
  estimateUnit: "hours" | "minutes";
  linkedProjects: number;
  cachedTasks: number;
};

const NOT_CONNECTED = "Asana is not connected. An owner or admin connects it in Settings, Integrations.";

/** The connection status for Settings, owner and admin only. */
export async function loadAsanaStatus(slug: string): Promise<Result<{ status: AsanaStatus }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const [{ data }, links, tasks] = await Promise.all([
    db.rpc("asana_connection_status", { p_ws: m.workspaceId }),
    db.from("project_asana_links").select("project_id", { count: "exact", head: true }).eq("workspace_id", m.workspaceId),
    db.from("asana_tasks").select("asana_task_gid", { count: "exact", head: true }).eq("workspace_id", m.workspaceId),
  ]);
  const row = Array.isArray(data) ? data[0] : null;
  return {
    ok: true,
    status: {
      enabled: asanaEnabled(),
      connected: Boolean(row),
      workspaceName: row?.asana_workspace_name ?? null,
      userName: row?.asana_user_name ?? null,
      connectedByName: row?.connected_by_name ?? null,
      connectedAt: row?.connected_at ?? null,
      lastSyncedAt: row?.last_synced_at ?? null,
      lastError: row?.last_error ?? null,
      estimateFieldGid: row?.estimate_field_gid ?? null,
      estimateFieldName: row?.estimate_field_name ?? null,
      estimateUnit: row?.estimate_unit === "minutes" ? "minutes" : "hours",
      linkedProjects: links.count ?? 0,
      cachedTasks: tasks.count ?? 0,
    },
  };
}

/**
 * Checks a personal access token with Asana (the user and their workspaces) and stores it
 * encrypted. When the token reaches several workspaces and none is chosen, nothing is stored and
 * the workspaces come back to choose from; the browser then sends the token again with its choice.
 */
export async function connectAsana(
  slug: string,
  token: string,
  asanaWorkspaceGid?: string,
): Promise<Result<{ connected: boolean; choices?: { gid: string; name: string }[] }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!asanaEnabled()) return { ok: false, error: "This installation has no token key. Set CALENDAR_TOKEN_KEY first (docs/setup/ASANA.md)." };
  const clean = typeof token === "string" ? token.trim() : "";
  if (clean.length < 10 || clean.length > 400 || /\s/.test(clean)) return { ok: false, error: "Paste the whole personal access token." };
  let me;
  try {
    me = await getMe(clean);
  } catch (error) {
    return { ok: false, error: asanaErrorMessage(error) };
  }
  if (me.workspaces.length === 0) return { ok: false, error: "This token reaches no Asana workspace." };
  let chosen = asanaWorkspaceGid ? me.workspaces.find((w) => w.gid === asanaWorkspaceGid) : undefined;
  if (!chosen && me.workspaces.length === 1) chosen = me.workspaces[0];
  if (!chosen) return { ok: true, connected: false, choices: me.workspaces };
  const saved = await saveAsanaConnection({
    workspaceId: c.ctx.m.workspaceId,
    memberId: c.ctx.m.memberId,
    token: clean,
    asanaWorkspaceGid: chosen.gid,
    asanaWorkspaceName: chosen.name,
    asanaUserName: me.name || null,
  });
  return saved ? { ok: true, connected: true } : { ok: false, error: "The connection could not be saved. Try again." };
}

/** Disconnects after the Asana workspace name is typed. Entries keep the task names stored on them. */
export async function disconnectAsana(slug: string, typedName: string): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { data } = await c.ctx.db.rpc("asana_connection_status", { p_ws: c.ctx.m.workspaceId });
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) return { ok: true };
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  if (typeof typedName !== "string" || norm(typedName) !== norm(row.asana_workspace_name)) {
    return { ok: false, error: `Type ${row.asana_workspace_name} exactly as shown.` };
  }
  await deleteAsanaConnection(c.ctx.m.workspaceId);
  return { ok: true };
}

/** The Asana workspace's number fields, for the estimate field picker. */
export async function loadEstimateFields(slug: string): Promise<Result<{ fields: AsanaNumberField[] }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const conn = await loadAsanaConnection(c.ctx.m.workspaceId);
  if (!conn?.token) return { ok: false, error: NOT_CONNECTED };
  try {
    return { ok: true, fields: await listNumberFields(conn.token, conn.asanaWorkspaceGid) };
  } catch (error) {
    return { ok: false, error: asanaErrorMessage(error) };
  }
}

/**
 * Sets the Asana number field that holds estimates (null: none). A duration field, such as Asana's
 * Estimated time, holds minutes; any other number field is read as hours.
 */
export async function chooseEstimateField(slug: string, fieldGid: string | null): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (fieldGid === null) return (await setEstimateField(c.ctx.m.workspaceId, null)) ? { ok: true } : { ok: false, error: "Could not save. Try again." };
  if (!isAsanaGid(fieldGid)) return { ok: false, error: "Choose a field from the list." };
  const fields = await loadEstimateFields(slug);
  if (!fields.ok) return fields;
  const field = fields.fields.find((f) => f.gid === fieldGid);
  if (!field) return { ok: false, error: "That field is not a number field in this Asana workspace." };
  const ok = await setEstimateField(c.ctx.m.workspaceId, { gid: field.gid, name: field.name, unit: field.format === "duration" ? "minutes" : "hours" });
  if (!ok) return { ok: false, error: "Could not save. Try again." };
  await refreshAsanaProjects(c.ctx.m.workspaceId, "all", { force: true, maxProjects: 60 });
  return { ok: true };
}

/** Reads every linked Asana project again now. */
export async function refreshAsana(slug: string): Promise<Result<{ read: number }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const r = await refreshAsanaProjects(c.ctx.m.workspaceId, "all", { force: true });
  return r.ok ? { ok: true, read: r.read } : r;
}

// The Asana project list is read once per workspace per two minutes for the pickers.
const projectCache = new Map<string, { at: number; projects: AsanaProject[] }>();

async function asanaProjects(workspaceId: string): Promise<Result<{ projects: AsanaProject[] }>> {
  const hit = projectCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 120_000) return { ok: true, projects: hit.projects };
  const conn = await loadAsanaConnection(workspaceId);
  if (!conn?.token) return { ok: false, error: NOT_CONNECTED };
  try {
    const projects = await listProjects(conn.token, conn.asanaWorkspaceGid);
    projectCache.set(workspaceId, { at: Date.now(), projects });
    return { ok: true, projects };
  } catch (error) {
    return { ok: false, error: asanaErrorMessage(error) };
  }
}

/** The Asana workspace's projects, for the link picker. Owner and admin only, since only they link. */
export async function listAsanaProjects(slug: string): Promise<Result<{ projects: { gid: string; name: string }[] }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const r = await asanaProjects(c.ctx.m.workspaceId);
  return r.ok ? { ok: true, projects: r.projects.map((p) => ({ gid: p.gid, name: p.name })) } : r;
}

export type AsanaLink = { projectId: string; asanaProjectGid: string; name: string };

/** The links of one tracker project the caller can read, and whether they may change them. */
export async function loadProjectAsanaLinks(slug: string, projectId: string): Promise<Result<{ links: AsanaLink[]; canEdit: boolean; connected: boolean }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isId(projectId)) return { ok: false, error: "That project was not found." };
  const { data, error } = await c.ctx.db
    .from("project_asana_links")
    .select("project_id, asana_project_gid, name")
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("project_id", projectId)
    .order("name");
  if (error) return { ok: false, error: dbMessage(error) };
  const canEdit = atLeast(c.ctx.m.role, "admin");
  const connected = canEdit ? Boolean((await loadAsanaConnection(c.ctx.m.workspaceId).catch(() => null))?.token) : (data ?? []).length > 0;
  return {
    ok: true,
    canEdit,
    connected,
    links: (data ?? []).map((r) => ({ projectId: r.project_id as string, asanaProjectGid: r.asana_project_gid as string, name: (r.name as string) || "Asana project" })),
  };
}

/** Links Asana projects to a tracker project (owner and admin), and reads their tasks. */
export async function linkAsanaProjects(slug: string, projectId: string, gids: string[]): Promise<Result<{ linked: number }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isId(projectId) || !Array.isArray(gids) || gids.length === 0 || gids.length > 20 || !gids.every(isAsanaGid)) {
    return { ok: false, error: "Choose Asana projects from the list." };
  }
  const all = await asanaProjects(c.ctx.m.workspaceId);
  if (!all.ok) return all;
  const names = new Map(all.projects.map((p) => [p.gid, p.name]));
  if (!gids.every((g) => names.has(g))) return { ok: false, error: "That Asana project is not in the connected Asana workspace." };
  const { error } = await c.ctx.db
    .from("project_asana_links")
    .upsert(
      gids.map((g) => ({ project_id: projectId, asana_project_gid: g, workspace_id: c.ctx.m.workspaceId, name: names.get(g)!.slice(0, 500), created_by: c.ctx.m.memberId })),
      { onConflict: "project_id,asana_project_gid", ignoreDuplicates: true },
    );
  if (error) return { ok: false, error: dbMessage(error) };
  await refreshAsanaProjects(c.ctx.m.workspaceId, gids, { maxProjects: 20 });
  return { ok: true, linked: gids.length };
}

/** Confirms several suggested links at once, from the Link projects screen. */
export async function confirmAsanaLinks(slug: string, pairs: { projectId: string; asanaProjectGid: string }[]): Promise<Result<{ linked: number }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!Array.isArray(pairs) || pairs.length === 0 || pairs.length > 200) return { ok: false, error: "Choose the links to confirm." };
  if (!pairs.every((p) => isId(p?.projectId) && isAsanaGid(p?.asanaProjectGid))) return { ok: false, error: "Reload the page and try again." };
  const all = await asanaProjects(c.ctx.m.workspaceId);
  if (!all.ok) return all;
  const names = new Map(all.projects.map((p) => [p.gid, p.name]));
  const rows = pairs
    .filter((p) => names.has(p.asanaProjectGid))
    .map((p) => ({ project_id: p.projectId, asana_project_gid: p.asanaProjectGid, workspace_id: c.ctx.m.workspaceId, name: names.get(p.asanaProjectGid)!.slice(0, 500), created_by: c.ctx.m.memberId }));
  const { error } = await c.ctx.db.from("project_asana_links").upsert(rows, { onConflict: "project_id,asana_project_gid", ignoreDuplicates: true });
  if (error) return { ok: false, error: dbMessage(error) };
  await refreshAsanaProjects(c.ctx.m.workspaceId, rows.map((r) => r.asana_project_gid), { maxProjects: 40 });
  return { ok: true, linked: rows.length };
}

/** Removes one link. When no tracker project links that Asana project any more, its cached tasks go. */
export async function unlinkAsanaProject(slug: string, projectId: string, gid: string): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isId(projectId) || !isAsanaGid(gid)) return { ok: false, error: "That link was not found." };
  const { error } = await c.ctx.db.from("project_asana_links").delete().eq("project_id", projectId).eq("asana_project_gid", gid);
  return error ? { ok: false, error: dbMessage(error) } : { ok: true };
}

export type LinkRow = {
  projectId: string;
  projectName: string;
  clientName: string;
  clientLogoUrl: string | null;
  suggestion: LinkSuggestion | null;
};

export type LinkedRow = {
  projectId: string;
  projectName: string;
  clientName: string;
  clientLogoUrl: string | null;
  asanaProjectGid: string;
  asanaProjectName: string;
};

/** The Link projects screen: active client projects without a link, each with its suggested Asana project. */
export async function loadLinkScreen(
  slug: string,
): Promise<Result<{ rows: LinkRow[]; linked: LinkedRow[]; asanaProjects: { gid: string; name: string }[]; linkedCount: number }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const [projectsRes, linksRes, all] = await Promise.all([
    db
      .from("projects")
      .select("id, name, type, client:clients!inner(name, logo_path)")
      .eq("workspace_id", m.workspaceId)
      .is("archived_at", null)
      .neq("type", "time_off"),
    db.from("project_asana_links").select("project_id, asana_project_gid, name").eq("workspace_id", m.workspaceId),
    asanaProjects(m.workspaceId),
  ]);
  if (!all.ok) return all;
  if (projectsRes.error) return { ok: false, error: dbMessage(projectsRes.error) };
  const linkedProjects = new Set((linksRes.data ?? []).map((l) => l.project_id as string));
  const linkedGidSet = new Set((linksRes.data ?? []).map((l) => l.asana_project_gid as string));
  const projectRows = (projectsRes.data ?? []).map((p) => {
    const client = (p.client as unknown as { name: string; logo_path: string | null } | null) ?? { name: "", logo_path: null };
    return { id: p.id as string, name: p.name as string, clientName: client.name, clientLogoUrl: logoUrl(client.logo_path) };
  });
  const byId = new Map(projectRows.map((p) => [p.id, p]));
  const unlinked = projectRows.filter((p) => !linkedProjects.has(p.id));
  const free = all.projects.filter((p) => !linkedGidSet.has(p.gid));
  const suggestions = new Map(suggestLinks(unlinked, free).map((s) => [s.projectId, s]));
  const rows = unlinked
    .map((p) => ({ projectId: p.id, projectName: p.name, clientName: p.clientName, clientLogoUrl: p.clientLogoUrl, suggestion: suggestions.get(p.id) ?? null }))
    .sort((a, b) => Number(!a.suggestion) - Number(!b.suggestion) || a.clientName.localeCompare(b.clientName) || a.projectName.localeCompare(b.projectName));
  const linked: LinkedRow[] = (linksRes.data ?? [])
    .map((l) => {
      const p = byId.get(l.project_id as string);
      if (!p) return null;
      return {
        projectId: p.id,
        projectName: p.name,
        clientName: p.clientName,
        clientLogoUrl: p.clientLogoUrl,
        asanaProjectGid: l.asana_project_gid as string,
        asanaProjectName: (l.name as string) || "Asana project",
      };
    })
    .filter((r): r is LinkedRow => r !== null)
    .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.projectName.localeCompare(b.projectName));
  return { ok: true, rows, linked, asanaProjects: all.projects.map((p) => ({ gid: p.gid, name: p.name })), linkedCount: linkedProjects.size };
}

/**
 * The picker's tasks for a tracker project: the open tasks of its linked Asana projects that the
 * caller can read, the caller's own first. Reads Asana again when the cache is older than a few
 * minutes. Returns no tasks when the project has no link.
 */
export async function loadAsanaTasks(slug: string, projectId: string): Promise<Result<{ linked: boolean; tasks: PickerAsanaTask[] }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isId(projectId)) return { ok: false, error: "That project was not found." };
  const { db, m } = c.ctx;
  const { data: links } = await db.from("project_asana_links").select("asana_project_gid").eq("workspace_id", m.workspaceId).eq("project_id", projectId);
  const gids = (links ?? []).map((l) => l.asana_project_gid as string);
  if (gids.length === 0) return { ok: true, linked: false, tasks: [] };
  // The caller can read these links, so refreshing their cache reveals nothing new to them.
  await refreshAsanaProjects(m.workspaceId, gids, { maxProjects: 10 }).catch(() => null);
  const { data, error } = await db
    .from("asana_tasks")
    .select("asana_task_gid, name, section_name, due_on, assignee_email, completed, permalink_url")
    .eq("workspace_id", m.workspaceId)
    .in("asana_project_gid", gids)
    .eq("completed", false)
    .limit(2000);
  if (error) return { ok: false, error: dbMessage(error) };
  const { data: me } = await db.from("members").select("email").eq("id", m.memberId).maybeSingle();
  const seen = new Set<string>();
  const tasks: PickerAsanaTask[] = [];
  for (const r of data ?? []) {
    if (seen.has(r.asana_task_gid as string)) continue;
    seen.add(r.asana_task_gid as string);
    tasks.push({
      gid: r.asana_task_gid as string,
      name: r.name as string,
      sectionName: (r.section_name as string | null) ?? null,
      dueOn: (r.due_on as string | null) ?? null,
      assigneeEmail: (r.assignee_email as string | null) ?? null,
      completed: r.completed === true,
      permalinkUrl: (r.permalink_url as string | null) ?? null,
    });
  }
  return { ok: true, linked: true, tasks: sortPickerTasks(tasks, (me?.email as string | undefined) ?? null) };
}

/**
 * The task a pasted Asana URL names, when it belongs to an Asana project linked to this tracker
 * project. Looks in the cache first, then asks Asana and caches it.
 */
export async function resolveAsanaTaskUrl(slug: string, projectId: string, text: string): Promise<Result<{ task: PickerAsanaTask | null }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const gid = taskGidFromUrl(text);
  if (!gid || !isId(projectId)) return { ok: true, task: null };
  const { db, m } = c.ctx;
  const { data: links } = await db.from("project_asana_links").select("asana_project_gid").eq("workspace_id", m.workspaceId).eq("project_id", projectId);
  const gids = (links ?? []).map((l) => l.asana_project_gid as string);
  if (gids.length === 0) return { ok: false, error: "This project has no Asana project linked." };
  const read = async () =>
    (await db.from("asana_tasks").select("asana_task_gid, name, section_name, due_on, assignee_email, completed, permalink_url").eq("workspace_id", m.workspaceId).eq("asana_task_gid", gid).in("asana_project_gid", gids).limit(1)).data?.[0];
  let row = await read();
  if (!row) {
    const conn = await loadAsanaConnection(m.workspaceId);
    if (!conn?.token) return { ok: false, error: NOT_CONNECTED };
    try {
      const api = await getTask(conn.token, gid);
      const projectGid = (api.memberships ?? []).map((x) => x?.project?.gid).find((g): g is string => typeof g === "string" && gids.includes(g));
      if (!projectGid) return { ok: false, error: "That task is not in an Asana project linked to this project." };
      const cached = toCachedTask(api, projectGid, conn.estimateFieldGid ? { gid: conn.estimateFieldGid, unit: conn.estimateUnit } : null);
      if (cached) await writeProjectTasks(m.workspaceId, projectGid, [cached], false);
    } catch (error) {
      return { ok: false, error: asanaErrorMessage(error) };
    }
    row = await read();
  }
  if (!row) return { ok: false, error: "That task is not in an Asana project linked to this project." };
  return {
    ok: true,
    task: {
      gid: row.asana_task_gid as string,
      name: row.name as string,
      sectionName: (row.section_name as string | null) ?? null,
      dueOn: (row.due_on as string | null) ?? null,
      assigneeEmail: (row.assignee_email as string | null) ?? null,
      completed: row.completed === true,
      permalinkUrl: (row.permalink_url as string | null) ?? null,
    },
  };
}

