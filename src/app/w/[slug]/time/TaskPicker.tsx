"use client";

import { useCallback, useMemo } from "react";
import { filterTasks, groupLabel, preselectTask, RECENT_GROUP, type TaskInfo } from "@/domain/tasks/picker";
import type { PickerProject, PickerTask } from "@/server/time-types";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";

const info = (t: PickerTask): TaskInfo => ({
  id: t.id,
  name: t.name,
  description: t.description ?? null,
  group: t.group ?? null,
  sortOrder: t.sortOrder ?? null,
  groupOrder: t.groupOrder ?? null,
});

const option = (t: PickerTask, extra: Partial<ComboboxOption> = {}): ComboboxOption => ({
  value: t.id,
  label: t.name,
  description: t.description ?? undefined,
  ...extra,
});

/** Picker options: the person's recent tasks on the project, then every task under its group. */
export function taskOptions(project: PickerProject | null): ComboboxOption[] {
  if (!project) return [];
  const byId = new Map(project.tasks.map((t) => [t.id, t]));
  const recent = (project.recentTaskIds ?? []).map((id) => byId.get(id)).filter((t): t is PickerTask => !!t);
  return [
    ...recent.map((t) => option(t, { group: RECENT_GROUP, key: `recent:${t.id}` })),
    // A task of a group the project hides is listed under Recent only.
    ...project.tasks.filter((t) => !t.recentOnly).map((t) => option(t, { group: groupLabel(info(t)) })),
  ];
}

// The task each project was last given in this browser tab, so switching projects back and forth
// keeps the person's choice. The server's lastTaskId covers a new tab.
const chosen = new Map<string, string>();

/** Remembers the person's task choice on a project. */
export function rememberTask(projectId: string, taskId: string) {
  chosen.set(projectId, taskId);
}

/**
 * The task to select when the person chooses `project`: their last choice on it, then their latest
 * entry's task on it, then `current` when the project lists it; otherwise none.
 */
export function taskForProject(project: PickerProject | undefined, current: string | null): string | null {
  if (!project) return null;
  const ids = project.tasks.map((t) => t.id);
  return preselectTask(ids, chosen.get(project.id) ?? project.lastTaskId, current);
}

type Props = {
  project: PickerProject | null;
  value: string | null;
  onChange: (taskId: string) => void;
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  placeholder?: string;
};

/**
 * The task picker: a 32px field that opens the project's tasks grouped under their headings,
 * with Recent first and the active task's description under the list. Typing filters by name,
 * then by words in the description.
 */
export function TaskPicker({ project, value, onChange, placeholder, ...rest }: Props) {
  const options = useMemo(() => taskOptions(project), [project]);
  const tasks = useMemo(() => new Map((project?.tasks ?? []).map((t) => [t.id, t])), [project]);
  const filter = useCallback(
    (all: ComboboxOption[], query: string) => {
      if (!query.trim()) return all;
      // A filtered list is flat, best match first, each task once with its group at the end.
      return filterTasks([...tasks.values()].map(info), query).map((t) =>
        option(tasks.get(t.id)!, { meta: groupLabel(t) }),
      );
    },
    [tasks],
  );
  return (
    <Combobox
      {...rest}
      options={options}
      value={value && tasks.has(value) ? value : null}
      onChange={(taskId) => {
        if (project) rememberTask(project.id, taskId);
        onChange(taskId);
      }}
      filter={filter}
      layout="columns"
      fullWidthGroup={RECENT_GROUP}
      details
      showGroup={false}
      disabled={!project}
      placeholder={project ? (placeholder ?? "Task") : "Choose a project first"}
      emptyText="No task matches. Try a word from the description."
    />
  );
}
