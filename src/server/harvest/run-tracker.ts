// Writes one import's progress row (migration 0034) through a connection that is not the import's
// own (its transaction hides its writes until commit). The connection is a service-level one, so
// every statement is scoped to the workspace and member the server took from the session, never
// to ids from the browser alone: a run id from another workspace or person matches no row.

export type TrackerDb = { query: (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]> };
export type RunScope = { runId: string; workspaceId: string; memberId: string };

const COLUMNS = ["status", "phase_kind", "phase", "step", "steps", "records", "inserted", "updated", "skipped", "finished_at"] as const;

/** Creates the run row for the caller and returns its server-made id. */
export async function createRun(db: TrackerDb, scope: Omit<RunScope, "runId">, runId: string, dryRun: boolean): Promise<string> {
  await db.query(
    `insert into public.import_runs (id, workspace_id, member_id, dry_run) values ($1, $2, $3, $4)`,
    [runId, scope.workspaceId, scope.memberId, dryRun],
  );
  return runId;
}

/**
 * Claims a run the caller created and has not started: true only when the row exists in the
 * caller's workspace, belongs to the caller, is running and has no step yet.
 */
export async function claimRun(db: TrackerDb, scope: RunScope): Promise<boolean> {
  const rows = await db.query(
    `update public.import_runs set updated_at = now()
     where id = $1 and workspace_id = $2 and member_id = $3 and status = 'running' and step = 0
     returning id`,
    [scope.runId, scope.workspaceId, scope.memberId],
  );
  return rows.length === 1;
}

/** Sets columns on the caller's run. Returns the number of rows changed (0 or 1). */
export async function updateRun(db: TrackerDb, scope: RunScope, columns: Partial<Record<(typeof COLUMNS)[number], unknown>>): Promise<number> {
  const keys = COLUMNS.filter((k) => k in columns);
  if (!keys.length) return 0;
  const sets = keys.map((k, i) => `${k} = $${i + 4}`).join(", ");
  const rows = await db.query(
    `update public.import_runs set ${sets}, updated_at = now()
     where id = $1 and workspace_id = $2 and member_id = $3 returning id`,
    [scope.runId, scope.workspaceId, scope.memberId, ...keys.map((k) => columns[k] ?? null)],
  );
  return rows.length;
}
