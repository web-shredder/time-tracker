"use server";

import { refresh } from "next/cache";
import { templateByKey, templateSortOrder } from "@/domain/tasks/templates";
import { cleanName, context, dbMessage, fail, isId, NO_PERMISSION, type Result } from "./act";

/** groupId is a task group of the workspace (migration 0029); the database names the group on the task. */
export type TaskInput = { name: string; description: string; groupId: string; billableDefault: boolean };

const DESCRIPTION_MAX = 300;

function readTask(input: TaskInput) {
  const n = cleanName(input?.name, "task name", 80);
  if (!n.ok) return n;
  if (!isId(input?.groupId)) return fail("Choose a group.");
  const description = typeof input?.description === "string" ? input.description.trim().replace(/\s+/g, " ") : "";
  if (description.length > DESCRIPTION_MAX) return fail(`Shorten the description to ${DESCRIPTION_MAX} characters.`);
  return {
    ok: true as const,
    row: {
      name: n.value,
      description: description || null,
      group_id: input.groupId,
      billable_default: input.billableDefault === true,
    },
  };
}

/** Adds a task to the standard list, last in its group. Projects get it with "Apply the standard list". */
export async function createTask(slug: string, input: TaskInput): Promise<Result<{ id: string }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const t = readTask(input);
  if (!t.ok) return t;
  const { db, m } = c.ctx;
  const { data: last } = await db
    .from("tasks")
    .select("sort_order")
    .eq("workspace_id", m.workspaceId)
    .eq("group_id", t.row.group_id)
    .is("archived_at", null)
    .order("sort_order", { ascending: false, nullsFirst: false })
    .limit(1);
  const sortOrder = ((last?.[0]?.sort_order as number | null) ?? 0) + 1;
  const { data, error } = await db
    .from("tasks")
    .insert({ workspace_id: m.workspaceId, ...t.row, sort_order: sortOrder, is_standard: true, add_to_new_projects: false })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, id: data.id as string };
}

/** Saves the name, group, description and billable default. A task moved to another group goes last in it. */
export async function updateTask(slug: string, id: string, input: TaskInput): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a task.");
  const t = readTask(input);
  if (!t.ok) return t;
  const { db, m } = c.ctx;
  const { data: current } = await db.from("tasks").select("group_id").eq("workspace_id", m.workspaceId).eq("id", id).single();
  const row: Record<string, unknown> = { ...t.row };
  if (current && current.group_id !== t.row.group_id) {
    const { data: last } = await db
      .from("tasks")
      .select("sort_order")
      .eq("workspace_id", m.workspaceId)
      .eq("group_id", t.row.group_id)
      .order("sort_order", { ascending: false, nullsFirst: false })
      .limit(1);
    row.sort_order = ((last?.[0]?.sort_order as number | null) ?? 0) + 1;
  }
  const { data, error } = await db.from("tasks").update(row).eq("workspace_id", m.workspaceId).eq("id", id).select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/** Moves a task one place up or down inside its group. */
export async function moveTask(slug: string, id: string, direction: "up" | "down"): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id) || (direction !== "up" && direction !== "down")) return fail("Choose a task.");
  const { db, m } = c.ctx;
  const { data: task } = await db.from("tasks").select("group_id").eq("workspace_id", m.workspaceId).eq("id", id).single();
  if (!task || !task.group_id) return fail(NO_PERMISSION);
  const { data: siblings, error } = await db
    .from("tasks")
    .select("id, name, sort_order")
    .eq("workspace_id", m.workspaceId)
    .eq("group_id", task.group_id)
    .eq("is_standard", true)
    .is("archived_at", null);
  if (error) return fail(dbMessage(error));
  const list = [...(siblings ?? [])].sort(
    (a, b) => ((a.sort_order as number) ?? 999) - ((b.sort_order as number) ?? 999) || String(a.name).localeCompare(String(b.name)),
  );
  const i = list.findIndex((t) => t.id === id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= list.length) return { ok: true };
  [list[i], list[j]] = [list[j], list[i]];
  // Number the group 1, 2, 3 in its new order; only rows whose number changes are written.
  for (const [index, t] of list.entries()) {
    if (t.sort_order === index + 1) continue;
    const { error: e } = await db.from("tasks").update({ sort_order: index + 1 }).eq("workspace_id", m.workspaceId).eq("id", t.id);
    if (e) return fail(dbMessage(e));
  }
  refresh();
  return { ok: true };
}

/** Archives the task, or restores it when archived is false. Its entries keep it. */
export async function archiveTask(slug: string, id: string, archived = true): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a task.");
  const { data, error } = await c.ctx.db
    .from("tasks")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/**
 * Makes the task lists of these projects (every active project you can edit, when projectIds is
 * null) the standard list for their kind. Returns how many projects changed.
 */
export async function applyStandardList(slug: string, projectIds: string[] | null): Promise<Result<{ changed: number }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (projectIds !== null && (!Array.isArray(projectIds) || !projectIds.every(isId))) return fail("Choose projects.");
  const { data, error } = await c.ctx.db.rpc("apply_standard_tasks", {
    p_ws: c.ctx.m.workspaceId,
    ...(projectIds ? { p_projects: projectIds } : {}),
  });
  if (error) return fail(error.message === "not_allowed" ? NO_PERMISSION : dbMessage(error));
  refresh();
  return { ok: true, changed: Number(data ?? 0) };
}

/**
 * Replaces the workspace's client work standard tasks with a named list (templates.ts). Owner
 * only. The database refuses once time is logged to the current list (migration 0041).
 */
export async function chooseTaskTemplate(slug: string, key: string): Promise<Result<{ added: number }>> {
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const template = typeof key === "string" ? templateByKey(key) : undefined;
  if (!template) return fail("Choose a task list.");
  const tasks = template.tasks.map((t) => ({
    name: t.name,
    description: t.description,
    group: t.group,
    sort_order: templateSortOrder(template, t),
    billable: t.billable,
  }));
  const { data, error } = await c.ctx.db.rpc("use_task_template", { ws: c.ctx.m.workspaceId, template_tasks: tasks });
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, added: Number((data as { tasks_added: number }).tasks_added) };
}
