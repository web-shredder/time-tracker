// Progress of an import started from the import screen (migration 0034). runHarvestImport writes
// public.import_runs through a second connection after each phase; the screen polls the row
// through GET /api/w/[slug]/import-runs/[id] and shows it with progressText.

import type { ImportPhase } from "./import";
import { STALE_MINUTES } from "./limits";

export type ImportRunRow = {
  status: "running" | "finished" | "failed";
  dry_run: boolean;
  phase_kind: "read" | "write" | null;
  phase: string | null;
  step: number;
  steps: number;
  records: number | null;
  inserted: number | null;
  updated: number | null;
  skipped: number | null;
};

/** The columns one phase sets. */
export function phaseColumns(p: ImportPhase): Partial<ImportRunRow> {
  if (p.kind === "read") {
    return { phase_kind: "read", phase: p.name, step: p.step, steps: p.steps, records: p.records, inserted: null, updated: null, skipped: null };
  }
  return {
    phase_kind: "write",
    phase: p.name,
    step: p.step,
    steps: p.steps,
    records: null,
    inserted: p.counts?.inserted ?? null,
    updated: p.counts?.updated ?? null,
    skipped: p.counts?.skipped ?? null,
  };
}

const READ_LABELS: Record<string, string> = {
  clients: "clients",
  tasks: "tasks",
  users: "people",
  projects: "projects",
  taskAssignments: "project tasks",
  userAssignments: "project people",
  timeEntries: "time entries",
};

const WRITE_LABELS: Record<string, string> = {
  clients: "Clients",
  tasks: "Tasks",
  members: "People",
  projects: "Projects",
  retainer_terms: "Retainer terms",
  project_rates: "Project rates",
  project_tasks: "Project tasks",
  project_members: "Project people",
  project_member_rates: "Person rates on projects",
  member_rates: "Person rates",
  time_entries: "Time entries",
  time_entry_money: "Entry billable rates",
  time_entry_costs: "Entry cost rates",
  reconcile: "Comparison with Harvest",
};

/** The plain name of a write phase, such as "Projects", for messages. */
export function phaseLabel(phase: string): string {
  return WRITE_LABELS[phase] ?? READ_LABELS[phase] ?? phase;
}

const n = (v: number | null) => (v ?? 0).toLocaleString("en-US");

/**
 * One line for the latest finished phase, such as "Step 9 of 20. Read 4,210 time entries from
 * Harvest." or "Step 17 of 20. Time entries: 4,180 new, 0 updated, 30 skipped."
 */
export function progressText(row: ImportRunRow | null): string | null {
  if (!row || !row.phase || row.step === 0) return null;
  const step = `Step ${row.step} of ${row.steps}.`;
  if (row.phase_kind === "read") {
    return `${step} Read ${n(row.records)} ${READ_LABELS[row.phase] ?? row.phase} from Harvest.`;
  }
  const label = WRITE_LABELS[row.phase] ?? row.phase;
  if (row.inserted === null) return `${step} ${label} done.`;
  return `${step} ${label}: ${n(row.inserted)} new, ${n(row.updated)} updated, ${n(row.skipped)} skipped.`;
}

const STALE_MS = STALE_MINUTES * 60_000;

export type RunRecord = ImportRunRow & {
  id: string;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  error: string | null;
  summary: unknown;
};

/** The run's state for the screen: a running row that stopped changing has stopped. */
export function runState(row: Pick<RunRecord, "status" | "updated_at">, now = Date.now()): "running" | "finished" | "failed" | "stopped" {
  if (row.status === "running" && now - new Date(row.updated_at).getTime() > STALE_MS) return "stopped";
  return row.status;
}

/** The columns the screen and the progress route read. */
export const RUN_COLUMNS =
  "id, status, dry_run, phase_kind, phase, step, steps, records, inserted, updated, skipped, started_at, updated_at, finished_at, error, summary";
