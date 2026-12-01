import type { Metadata } from "next";
import { kindOfProjectType, type TaskKind } from "@/domain/tasks/standard";
import { matchTemplate } from "@/domain/tasks/templates";
import { atLeast } from "@/server/act";
import { pageAccess, readFailed } from "../_manage/access";
import { TasksScreen, type OffListProject, type TaskGroupRow, type TaskRow } from "./TasksScreen";

export const metadata: Metadata = { title: "Tasks" };

// Reads the session, so the page renders per request.
export const instant = false;

const USAGE_DAYS = 90;
const PAGE = 1000;

/** The ISO date n days before today. Outside the component, so render stays pure. */
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

type TaskData = {
  id: string;
  name: string;
  description: string | null;
  task_group: string | null;
  group_id: string | null;
  sort_order: number | null;
  billable_default: boolean;
  is_standard: boolean;
  archived_at: string | null;
  merged_into: string | null;
  harvest_id: number | null;
  project_tasks: { project_id: string }[];
};

type ProjectData = {
  id: string;
  name: string;
  type: string;
  client: { name: string } | null;
  project_tasks: { task_id: string }[];
};

export default async function TasksPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { m, db } = await pageAccess(slug, "manager");
  const from = daysAgo(USAGE_DAYS);

  const [tasks, projects, groupRows] = await Promise.all([
    db
      .from("tasks")
      .select(
        "id, name, description, task_group, group_id, sort_order, billable_default, is_standard, archived_at, merged_into, harvest_id, project_tasks(project_id)",
      )
      .eq("workspace_id", m.workspaceId)
      .returns<TaskData[]>(),
    db
      .from("projects")
      .select("id, name, type, client:clients(name), project_tasks(task_id)")
      .eq("workspace_id", m.workspaceId)
      .is("archived_at", null)
      .returns<ProjectData[]>(),
    db.from("task_groups").select("id, name, kind, sort_order").eq("workspace_id", m.workspaceId).order("sort_order").order("name"),
  ]);
  if (groupRows.error) readFailed("task groups", groupRows.error.message);
  const groups: TaskGroupRow[] = (groupRows.data ?? []).map((g) => ({
    id: g.id as string,
    name: g.name as string,
    kind: g.kind as TaskGroupRow["kind"],
    sortOrder: Number(g.sort_order),
  }));
  const kindOfGroupId = (id: string | null): TaskKind => {
    const k = groups.find((g) => g.id === id)?.kind;
    return k === "internal" ? "internal" : k === "time_off" ? "time_off" : "client";
  };
  if (tasks.error) readFailed("tasks", tasks.error.message);
  if (projects.error) readFailed("projects", projects.error.message);

  // Minutes per task in the last 90 days, read in pages of 1,000 entries.
  const minutes = new Map<string, number>();
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db
      .from("time_entries")
      .select("task_id, minutes")
      .eq("workspace_id", m.workspaceId)
      .gte("entry_date", from)
      .order("id")
      .range(offset, offset + PAGE - 1);
    if (error) readFailed("entries", error.message);
    for (const e of data ?? []) minutes.set(e.task_id, (minutes.get(e.task_id) ?? 0) + e.minutes);
    if (!data || data.length < PAGE) break;
  }

  const all = tasks.data ?? [];
  const names = new Map(all.map((t) => [t.id, t.name]));
  const rows: TaskRow[] = all.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    group: t.task_group,
    groupId: t.group_id,
    groupOrder: groups.find((g) => g.id === t.group_id)?.sortOrder ?? null,
    sortOrder: t.sort_order,
    billableDefault: t.billable_default,
    standard: t.is_standard,
    archived: t.archived_at !== null,
    mergedInto: t.merged_into ? (names.get(t.merged_into) ?? null) : null,
    projects: t.project_tasks.length,
    minutes90: minutes.get(t.id) ?? 0,
  }));

  // Active projects whose active tasks differ from the standard list for their kind.
  const active = new Set(all.filter((t) => t.archived_at === null).map((t) => t.id));
  const standardByKind = new Map<string, Set<string>>();
  for (const t of all) {
    if (!t.is_standard || t.archived_at !== null) continue;
    const kind = kindOfGroupId(t.group_id);
    if (!standardByKind.has(kind)) standardByKind.set(kind, new Set());
    standardByKind.get(kind)!.add(t.id);
  }
  const offList: OffListProject[] = [];
  for (const p of projects.data ?? []) {
    const want = standardByKind.get(kindOfProjectType(p.type));
    if (!want) continue;
    const have = new Set(p.project_tasks.map((pt) => pt.task_id).filter((id) => active.has(id)));
    const missing = [...want].filter((id) => !have.has(id)).length;
    const extra = [...have].filter((id) => !want.has(id)).length;
    if (missing || extra) offList.push({ id: p.id, name: p.name, clientName: p.client?.name ?? "", missing, extra });
  }
  offList.sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name));

  // Imported Harvest tasks not yet on the standard list or merged into it (Settings > Import, step 4).
  const unmapped = all.filter((t) => t.harvest_id !== null && !t.is_standard && t.merged_into === null && t.archived_at === null).length;

  // On this screen the client work list can be swapped for a named list only while the workspace
  // has no time entries and no running timer. (The database allows it while no entry uses the list
  // being replaced, which the import screen uses before imported tasks are mapped.) Owners only.
  const clientIds = all.filter((t) => t.is_standard && t.archived_at === null && kindOfGroupId(t.group_id) === "client").map((t) => t.id);
  let template: { current: string | null; canSwap: boolean } | null = null;
  if (m.role === "owner" && clientIds.length > 0) {
    const [used, timers] = await Promise.all([
      db.from("time_entries").select("id", { count: "exact", head: true }).eq("workspace_id", m.workspaceId),
      db.from("timers").select("member_id", { count: "exact", head: true }).eq("workspace_id", m.workspaceId),
    ]);
    if (used.error) readFailed("entries", used.error.message);
    template = {
      current: matchTemplate(all.filter((t) => clientIds.includes(t.id)).map((t) => t.name))?.key ?? null,
      canSwap: (used.count ?? 0) === 0 && (timers.count ?? 0) === 0,
    };
  }

  return (
    <TasksScreen
      slug={slug}
      rows={rows}
      groups={groups}
      offList={offList}
      canManageGroups={atLeast(m.role, "admin")}
      unmappedImported={unmapped}
      isOwner={m.role === "owner"}
      template={template}
    />
  );
}
