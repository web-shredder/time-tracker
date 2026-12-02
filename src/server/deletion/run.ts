import type { SupabaseClient } from "@supabase/supabase-js";

// Carrying out a deletion (migration 0040). The database functions delete the rows; this module
// does the parts outside the database first: Google Calendar tokens are revoked at Google, and the
// workspace's files are removed from the logos bucket. Every dependency is passed in, so tests run
// it with fakes and the cron route and the server actions run it with the secret key.

/** The part of a Storage bucket client this module uses. */
export type FileStore = {
  list(prefix: string, options: { limit: number; offset: number }): Promise<{ data: { name: string }[] | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ error: { message: string } | null }>;
};

export type DeletionDeps = {
  /** A client with the secret key. */
  service: SupabaseClient;
  /** The logos bucket. */
  files: FileStore;
  /** The private receipts bucket (expense receipts, migration 0053), laid out the same way. */
  receipts?: FileStore;
  /** Revokes the Google Calendar token of each member id that has one. Never throws. */
  revokeCalendars: (memberIds: string[]) => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 100;

/**
 * Removes every object under "<workspaceId>/" in the logos bucket and returns how many. Each
 * object the app writes is at <workspace id>/<uuid>.<ext> (src/server/logos/store.ts).
 */
export async function removeWorkspaceFiles(workspaceId: string, files: FileStore): Promise<number> {
  if (!UUID.test(workspaceId)) throw new Error("removeWorkspaceFiles: bad workspace id");
  let removed = 0;
  // Removed objects leave the listing, so each round reads the first page again.
  for (let round = 0; round < 10_000; round++) {
    const { data, error } = await files.list(workspaceId, { limit: PAGE, offset: 0 });
    if (error) throw new Error(`Could not list the workspace's files: ${error.message}`);
    const names = (data ?? []).map((f) => f.name).filter((n) => n && !n.includes("/"));
    if (names.length === 0) return removed;
    const res = await files.remove(names.map((n) => `${workspaceId}/${n}`));
    if (res.error) throw new Error(`Could not remove the workspace's files: ${res.error.message}`);
    removed += names.length;
  }
  throw new Error("removeWorkspaceFiles: too many rounds");
}

async function rpc<T>(service: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await service.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** Revokes calendar tokens, removes files, then deletes every row of the workspace. */
export async function carryOutWorkspaceDeletion(deps: DeletionDeps, workspaceId: string): Promise<unknown> {
  const members = await rpc<{ member_id: string }[]>(deps.service, "workspace_calendar_members", { ws: workspaceId });
  await deps.revokeCalendars((members ?? []).map((m) => m.member_id));
  await removeWorkspaceFiles(workspaceId, deps.files);
  if (deps.receipts) await removeWorkspaceFiles(workspaceId, deps.receipts);
  return rpc(deps.service, "execute_workspace_deletion", { ws: workspaceId });
}

/**
 * Revokes the person's calendar tokens, removes the files of the workspaces deleted with the
 * account, carries out the database part, then deletes the auth user, which ends every session.
 */
export async function carryOutAccountDeletion(deps: DeletionDeps, userId: string): Promise<unknown> {
  const targets = await rpc<{ workspace_ids: string[]; member_ids: string[] }>(deps.service, "account_deletion_targets", { p_user: userId });
  await deps.revokeCalendars(targets.member_ids ?? []);
  for (const ws of targets.workspace_ids ?? []) {
    await removeWorkspaceFiles(ws, deps.files);
    if (deps.receipts) await removeWorkspaceFiles(ws, deps.receipts);
  }
  const result = await rpc(deps.service, "execute_account_deletion", { p_user: userId });
  const { error } = await deps.service.auth.admin.deleteUser(userId);
  if (error && !/not.?found/i.test(error.message)) throw new Error(`Could not delete the account: ${error.message}`);
  return result;
}

export type JobRun = { kind: "workspace" | "account"; ok: boolean; error?: string };

/** The daily job: every workspace and account whose grace period is over. One failure does not stop the others. */
export async function runDueDeletions(deps: DeletionDeps): Promise<JobRun[]> {
  const runs: JobRun[] = [];
  const workspaces = await rpc<{ id: string }[]>(deps.service, "due_workspace_deletions", {});
  for (const w of workspaces ?? []) {
    try {
      await carryOutWorkspaceDeletion(deps, w.id);
      runs.push({ kind: "workspace", ok: true });
    } catch (e) {
      runs.push({ kind: "workspace", ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const accounts = await rpc<{ user_id: string }[]>(deps.service, "due_account_deletions", {});
  for (const a of accounts ?? []) {
    try {
      await carryOutAccountDeletion(deps, a.user_id);
      runs.push({ kind: "account", ok: true });
    } catch (e) {
      runs.push({ kind: "account", ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return runs;
}
