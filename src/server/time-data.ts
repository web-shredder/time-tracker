import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pickerTasks } from "@/domain/tasks/picker";
import { childClientName } from "@/domain/groups/rollup";
import { utcToZoned } from "@/domain/zoned";
import { getSession, type Membership, type Role } from "@/lib/session";
import { assignProjectColors } from "@/ui/projectColors";
import { logoUrl } from "./logos/url";
import type { Entry, Labels, Person, PickerProject } from "./time-types";

export type WorkspaceSettings = {
  id: string;
  timezone: string;
  weekStartsOn: 0 | 1;
  notesRequired: boolean;
};

/** The caller's membership in the workspace with this slug, or null. Never redirects. */
export async function membershipFor(slug: string): Promise<Membership | null> {
  const session = await getSession();
  return session?.memberships.find((m) => m.slug === slug) ?? null;
}

export async function loadWorkspace(supabase: SupabaseClient, workspaceId: string): Promise<WorkspaceSettings> {
  const { data, error } = await supabase
    .from("workspaces")
    .select("id, timezone, week_starts_on, notes_required")
    .eq("id", workspaceId)
    .single();
  if (error || !data) throw new Error(`Could not read the workspace: ${error?.message ?? "not found"}`);
  return {
    id: data.id,
    timezone: data.timezone,
    weekStartsOn: data.week_starts_on === 0 ? 0 : 1,
    notesRequired: data.notes_required,
  };
}

/** Active people in the workspace, sorted by name. */
export async function loadPeople(supabase: SupabaseClient, workspaceId: string): Promise<Person[]> {
  const { data, error } = await supabase
    .from("members")
    .select("id, name, email, weekly_capacity_minutes, avatar_url")
    .eq("workspace_id", workspaceId)
    .is("archived_at", null)
    .order("name");
  if (error) throw new Error(`Could not read people: ${error.message}`);
  return (data ?? []).map((m) => ({
    id: m.id,
    name: m.name || m.email,
    email: m.email,
    weeklyCapacityMinutes: m.weekly_capacity_minutes,
    avatarUrl: (m.avatar_url as string | null) ?? null,
  }));
}

type ProjectRow = {
  id: string;
  created_at: string;
  name: string;
  type: string;
  open_to_all: boolean;
  archived_at: string | null;
  client: { name: string; archived_at: string | null; logo_path: string | null; parent_id: string | null } | null;
  project_tasks: {
    billable: boolean | null;
    task: {
      id: string;
      name: string;
      archived_at: string | null;
      description: string | null;
      task_group: string | null;
      group_id: string | null;
      sort_order: number | null;
      group: { sort_order: number } | null;
      billable_default: boolean | null;
    } | null;
  }[];
  project_members: { member_id: string; is_manager: boolean }[];
  project_task_group_hides: { group_id: string }[];
};

/** Days of the person's entries read for "Recent" (30) and for the last task per project (120). */
const RECENT_DAYS = 30;
const LAST_TASK_DAYS = 120;

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/**
 * Projects for the pickers and labels for the calendar.
 * `projects` holds the projects `memberId` may log to: open to all or assigned, not archived,
 * client not archived, with the project's tasks that are not archived in picker order (group,
 * then sort order), the person's most used tasks on it in the last 30 days and the task of their
 * latest entry on it in the last 120 days. Sorted by client, then name.
 * `labels` names every project and task in the workspace, so older entries still draw.
 * Colors come from assignProjectColors over all projects, oldest first.
 */
export async function loadPicker(
  supabase: SupabaseClient,
  workspaceId: string,
  memberId: string,
  /** The signed-in person, when the picker feeds the entry dialog: marks the projects where they may set billable. */
  viewer?: { memberId: string; role: Role },
): Promise<{ projects: PickerProject[]; labels: Labels }> {
  const [projectsResult, tasksResult, usageResult, parentsResult] = await Promise.all([
    supabase
      .from("projects")
      .select(
        "id, name, type, created_at, open_to_all, archived_at, client:clients!inner(name, archived_at, logo_path, parent_id), project_tasks(billable, task:tasks!inner(id, name, archived_at, description, task_group, group_id, sort_order, billable_default, group:task_groups!tasks_group_fkey(sort_order))), project_members(member_id, is_manager), project_task_group_hides(group_id)",
      )
      .eq("workspace_id", workspaceId)
      .returns<ProjectRow[]>(),
    supabase.from("tasks").select("id, name, description").eq("workspace_id", workspaceId),
    supabase
      .from("time_entries")
      .select("project_id, task_id, minutes, entry_date")
      .eq("workspace_id", workspaceId)
      .eq("member_id", memberId)
      .gte("entry_date", daysAgo(LAST_TASK_DAYS))
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(5000),
    // Parent clients' names, for "Child, under Parent" headings in the project picker.
    supabase.from("clients").select("id, name").eq("workspace_id", workspaceId),
  ]);
  if (parentsResult.error) throw new Error(`Could not read clients: ${parentsResult.error.message}`);
  const clientNames = new Map((parentsResult.data ?? []).map((c) => [c.id as string, c.name as string]));
  if (projectsResult.error) throw new Error(`Could not read projects: ${projectsResult.error.message}`);
  if (tasksResult.error) throw new Error(`Could not read tasks: ${tasksResult.error.message}`);
  if (usageResult.error) throw new Error(`Could not read recent entries: ${usageResult.error.message}`);

  const labels: Labels = { projects: {}, tasks: {}, taskDescriptions: {} };
  for (const t of tasksResult.data ?? []) {
    labels.tasks[t.id] = t.name;
    if (t.description) labels.taskDescriptions![t.id] = t.description;
  }

  // Per project: the latest entry's task, and minutes and last date per task in the last 30 days.
  const recentFrom = daysAgo(RECENT_DAYS);
  const lastTask = new Map<string, string>();
  const usage = new Map<string, Map<string, { taskId: string; minutes: number; lastDate: string }>>();
  for (const e of usageResult.data ?? []) {
    if (!lastTask.has(e.project_id)) lastTask.set(e.project_id, e.task_id);
    if (e.entry_date < recentFrom) continue;
    const byTask = usage.get(e.project_id) ?? new Map();
    const u = byTask.get(e.task_id) ?? { taskId: e.task_id, minutes: 0, lastDate: e.entry_date };
    u.minutes += e.minutes;
    if (e.entry_date > u.lastDate) u.lastDate = e.entry_date;
    byTask.set(e.task_id, u);
    usage.set(e.project_id, byTask);
  }

  const rows = [...(projectsResult.data ?? [])].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  );
  const colors = assignProjectColors(rows.map((p) => p.id));
  const projects: PickerProject[] = [];
  for (const p of rows) {
    const clientName = p.client?.name ?? "";
    const color = colors.get(p.id)!;
    const clientLogoUrl = logoUrl(p.client?.logo_path);
    labels.projects[p.id] = { name: p.name, clientName, color, clientLogoUrl };
    const loggable =
      p.archived_at === null &&
      p.client?.archived_at === null &&
      (p.open_to_all || p.project_members.some((pm) => pm.member_id === memberId));
    if (!loggable) continue;
    // A group the project hides drops out of its picker, except the person's Recent tasks.
    const { tasks, recentTaskIds: recent } = pickerTasks(
      p.project_tasks
        .filter((pt) => pt.task !== null && pt.task.archived_at === null)
        .map((pt) => ({ ...pt.task!, projectBillable: pt.billable }))
        .map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          group: t.task_group,
          groupId: t.group_id,
          groupOrder: t.group?.sort_order ?? null,
          sortOrder: t.sort_order,
          // The billable setting an entry on this task takes (migration 0048, app.default_entry_fields).
          billable: p.type === "internal" || p.type === "time_off" ? false : (t.projectBillable ?? t.billable_default ?? true),
        })),
      new Set((p.project_task_group_hides ?? []).map((h) => h.group_id)),
      [...(usage.get(p.id)?.values() ?? [])],
    );
    projects.push({
      id: p.id,
      name: p.name,
      clientName,
      clientGroupName: childClientName(clientName, p.client?.parent_id ? clientNames.get(p.client.parent_id) : null),
      color,
      tasks,
      clientLogoUrl,
      type: p.type,
      recentTaskIds: recent,
      lastTaskId: lastTask.get(p.id) ?? null,
      ...(viewer
        ? {
            canSetBillable:
              viewer.role === "owner" ||
              viewer.role === "admin" ||
              (viewer.role === "manager" && p.project_members.some((pm) => pm.member_id === viewer.memberId && pm.is_manager)),
          }
        : {}),
    });
  }
  projects.sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name));
  return { projects, labels };
}

export const ENTRY_COLUMNS =
  "id, member_id, project_id, task_id, entry_date, minutes, note, starts_at, ends_at, calendar_id, calendar_event_id, calendar_starts_at, calendar_ends_at, asana_task_gid, asana_task_name, billable";

export type EntryRow = {
  id: string;
  member_id: string;
  project_id: string;
  task_id: string;
  entry_date: string;
  minutes: number;
  note: string;
  starts_at: string | null;
  ends_at: string | null;
  calendar_id?: string | null;
  calendar_event_id?: string | null;
  calendar_starts_at?: string | null;
  calendar_ends_at?: string | null;
  asana_task_gid?: string | null;
  asana_task_name?: string | null;
  billable?: boolean;
};

/** Converts a database row to the calendar shape. Times that do not fall on the entry's date draw as untimed. */
export function toEntry(row: EntryRow, timezone: string): Entry {
  let start: number | null = null;
  let end: number | null = null;
  if (row.starts_at && row.ends_at) {
    const s = utcToZoned(row.starts_at, timezone);
    const e = utcToZoned(row.ends_at, timezone);
    const endMinutes = e.date === s.date ? e.minutes : e.minutes === 0 ? 1440 : null;
    if (s.date === row.entry_date && endMinutes !== null && endMinutes > s.minutes) {
      start = s.minutes;
      end = endMinutes;
    }
  }
  return {
    id: row.id,
    memberId: row.member_id,
    projectId: row.project_id,
    taskId: row.task_id,
    entryDate: row.entry_date,
    minutes: row.minutes,
    note: row.note,
    start,
    end,
    asana: row.asana_task_gid ? { gid: row.asana_task_gid, name: row.asana_task_name ?? "" } : null,
    ...(row.billable !== undefined ? { billable: row.billable } : {}),
    calendar:
      row.calendar_id && row.calendar_event_id
        ? {
            calendarId: row.calendar_id,
            eventId: row.calendar_event_id,
            startsAt: row.calendar_starts_at ? new Date(row.calendar_starts_at).toISOString() : null,
            endsAt: row.calendar_ends_at ? new Date(row.calendar_ends_at).toISOString() : null,
          }
        : null,
  };
}

/** A person's entries between two dates, inclusive, ordered by date and start. */
export async function loadEntries(
  supabase: SupabaseClient,
  workspace: WorkspaceSettings,
  memberId: string,
  from: string,
  to: string,
): Promise<Entry[]> {
  const { data, error } = await supabase
    .from("time_entries")
    .select(ENTRY_COLUMNS)
    .eq("workspace_id", workspace.id)
    .eq("member_id", memberId)
    .gte("entry_date", from)
    .lte("entry_date", to)
    .order("entry_date")
    .order("starts_at", { nullsFirst: true })
    .order("created_at")
    .returns<EntryRow[]>();
  if (error) throw new Error(`Could not read entries: ${error.message}`);
  return (data ?? []).map((row) => toEntry(row, workspace.timezone));
}
