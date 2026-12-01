import type { TaskKind } from "@/domain/tasks/standard";
import type { ImportRunRow } from "@/server/harvest/progress";
import type { RunSummary } from "@/server/harvest-import";

/** An import run as the screen shows it. "stopped": still marked running, but its row stopped changing. */
export type RunView = ImportRunRow & {
  id: string;
  state: "running" | "finished" | "failed" | "stopped";
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  summary: RunSummary | null;
};

/** One imported task on one kind of project, with the suggested standard task. */
export type MappingRow = {
  taskId: string;
  name: string;
  /** null for a task with no entries; it is mapped as client work. */
  kind: TaskKind | null;
  entries: number;
  minutes: number;
  suggestion: { targetId: string; via: "name" | "synonym" | "similar" | "description" | "fallback"; matched?: string } | null;
};

export type StandardOption = { id: string; name: string; group: string };
export type GroupOption = { id: string; name: string };

export type TasksData = {
  rows: MappingRow[];
  /** The workspace's active standard tasks per kind, in picker order. */
  standard: Record<TaskKind, StandardOption[]>;
  /** The workspace's task groups per kind, for "Keep as its own task". */
  groups: Record<TaskKind, GroupOption[]>;
  /** The latest mapping that can still be undone. */
  mapping: { createdAt: string; moved: number; minutes: number; merged: number; kept: number } | null;
  /** The template the client work list matches, or null for a changed list. */
  template: string | null;
  /** True while no entry or timer uses a client work standard task, so the list can be swapped. */
  canSwapTemplate: boolean;
};

export type NextSteps = {
  /** People the import added who have not signed in. */
  invited: { name: string; email: string }[];
  /** Archived people from Harvest who only carry history. */
  placeholders: number;
  retainersWithoutFee: number;
  clientsWithoutWebsite: number;
  roles: { owner: number; admin: number; manager: number; member: number };
};

export type ImportPageData = {
  latest: RunView | null;
  /** The latest finished import, for "Last import". */
  lastFinished: { finishedAt: string; summary: RunSummary | null } | null;
  /** The workspace holds records from Harvest (from this screen or the command line). */
  imported: boolean;
  tasks: TasksData;
  next: NextSteps;
};
