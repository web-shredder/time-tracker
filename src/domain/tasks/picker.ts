// How the task picker orders and filters a project's tasks.
//
// Without a query the picker shows the person's three most used tasks on the project in the last
// 30 days under "Recent", then every task under its group, groups in TASK_GROUPS order and tasks
// in their sort order. Typing filters by the task name first and by words in the description
// second, so "co" lists Content planning, Content writing and Client communication before tasks
// whose description says "content".

import { groupRank } from "./standard";

export type TaskInfo = {
  id: string;
  name: string;
  description: string | null;
  group: string | null;
  sortOrder: number | null;
  /** The group's position on the Tasks screen. Without it, groups sort in TASK_GROUPS order. */
  groupOrder?: number | null;
  /** The task's group is hidden on this project; the task is listed under Recent only. */
  recentOnly?: boolean;
};

export const RECENT_GROUP = "Recent";
export const RECENT_LIMIT = 3;
const OTHER_GROUP = "Other";

/** Tasks in picker order: group order, then sort order, then name. */
export function sortTasks<T extends TaskInfo>(tasks: T[]): T[] {
  const rank = (t: TaskInfo) => (t.group === null ? Number.MAX_SAFE_INTEGER : (t.groupOrder ?? groupRank(t.group)));
  return [...tasks].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.group ?? "").localeCompare(b.group ?? "") ||
      (a.sortOrder ?? 999) - (b.sortOrder ?? 999) ||
      a.name.localeCompare(b.name),
  );
}

/** The group heading a task shows under. */
export const groupLabel = (t: TaskInfo) => t.group ?? OTHER_GROUP;

/**
 * Up to three of the project's tasks, by the person's minutes on each in the last 30 days, most
 * first; ties go to the task used most recently. Tasks the project no longer lists are left out,
 * and so is a project with only a few tasks, where Recent would repeat the whole list.
 */
export function recentTaskIds(
  taskIds: string[],
  usage: { taskId: string; minutes: number; lastDate: string }[],
  limit = RECENT_LIMIT,
): string[] {
  if (taskIds.length <= limit + 1) return [];
  const allowed = new Set(taskIds);
  return usage
    .filter((u) => allowed.has(u.taskId) && u.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes || b.lastDate.localeCompare(a.lastDate))
    .slice(0, limit)
    .map((u) => u.taskId);
}

/**
 * A project's picker list when the project hides some task groups. Tasks of a hidden group are
 * left out, except those among the person's Recent tasks on the project (their most used in the
 * last 30 days), which stay with recentOnly set so the picker lists them under Recent only. Recent
 * is chosen from every task on the project, hidden or not, so hiding a group does not change it.
 */
export function pickerTasks<T extends TaskInfo & { groupId: string | null }>(
  tasks: T[],
  hiddenGroupIds: Set<string>,
  usage: { taskId: string; minutes: number; lastDate: string }[],
): { tasks: (T & { recentOnly?: boolean })[]; recentTaskIds: string[] } {
  const sorted = sortTasks(tasks);
  const recent = recentTaskIds(
    sorted.map((t) => t.id),
    usage,
  );
  const recentSet = new Set(recent);
  const out: (T & { recentOnly?: boolean })[] = [];
  for (const t of sorted) {
    const hidden = t.groupId !== null && hiddenGroupIds.has(t.groupId);
    if (!hidden) out.push(t);
    else if (recentSet.has(t.id)) out.push({ ...t, recentOnly: true });
  }
  return { tasks: out, recentTaskIds: recent };
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** The description's first sentence: what belongs in the task. The second names another task. */
export const describesWork = (description: string | null) => (description ?? "").split(/(?<=\.)\s+Use /)[0];

/**
 * The tasks matching the query, best first. A task matches when every word of the query starts a
 * word of its name or of the description's first sentence. Tiers: name starts with the query, a name word starts with it,
 * the name holds it, then description matches. Ties keep picker order.
 */
export function filterTasks<T extends TaskInfo>(tasks: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return sortTasks(tasks);
  const qWords = words(q);
  const scored: { task: T; tier: number; index: number }[] = [];
  sortTasks(tasks).forEach((task, index) => {
    const name = task.name.toLowerCase();
    const nameWords = words(task.name);
    const allWords = [...nameWords, ...words(describesWork(task.description))];
    let tier: number;
    if (name.startsWith(q)) tier = 0;
    else if (qWords.length > 0 && qWords.every((w) => nameWords.some((n) => n.startsWith(w)))) tier = 1;
    else if (name.includes(q)) tier = 2;
    else if (qWords.length > 0 && qWords.every((w) => allWords.some((n) => n.startsWith(w)))) tier = 3;
    else return;
    scored.push({ task, tier, index });
  });
  return scored.sort((a, b) => a.tier - b.tier || a.index - b.index).map((s) => s.task);
}

/**
 * The task to preselect when a project is chosen: the task the person chose last on the project
 * (in this session, else their latest entry on it), when the project still lists it; otherwise
 * the current task when the project lists it; otherwise none, so the person chooses.
 */
export function preselectTask(taskIds: string[], remembered: string | null | undefined, current: string | null): string | null {
  if (remembered && taskIds.includes(remembered)) return remembered;
  if (current && taskIds.includes(current)) return current;
  return null;
}
