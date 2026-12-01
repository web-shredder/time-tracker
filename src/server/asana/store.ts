import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CachedTask } from "@/domain/asana/tasks";
import { createServiceSupabase } from "@/lib/supabase/service";
import { decryptToken, encryptToken, readTokenKey } from "../calendar/crypto";

// The Asana connection and the task cache. The API role has no privilege on asana_connections,
// and asana_tasks and asana_project_syncs are written only here, so these run with the secret key.
// Every function takes the workspace id from the caller's checked membership (never from the
// browser). The token is decrypted only here and never leaves the server or reaches a log.

const db = (): SupabaseClient => createServiceSupabase();

/** True when the token key is set, so a token can be stored. */
export function asanaEnabled(): boolean {
  return readTokenKey() !== null;
}

/** The token key or a thrown error the actions turn into a sentence. */
function key(): Buffer {
  const k = readTokenKey();
  if (!k) throw new Error("CALENDAR_TOKEN_KEY is not set.");
  return k;
}

export type AsanaConnectionRow = {
  workspaceId: string;
  asanaWorkspaceGid: string;
  estimateFieldGid: string | null;
  estimateUnit: "hours" | "minutes";
  token: string | null;
};

/** The workspace's connection with its decrypted token (null when it does not decrypt), or null. */
export async function loadAsanaConnection(workspaceId: string): Promise<AsanaConnectionRow | null> {
  const { data, error } = await db()
    .from("asana_connections")
    .select("asana_workspace_gid, token_ciphertext, estimate_field_gid, estimate_unit")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw new Error("Could not read the Asana connection.");
  if (!data) return null;
  let token: string | null = null;
  try {
    token = decryptToken(data.token_ciphertext as string, key(), workspaceId);
  } catch {
    token = null;
  }
  return {
    workspaceId,
    asanaWorkspaceGid: data.asana_workspace_gid as string,
    estimateFieldGid: (data.estimate_field_gid as string | null) ?? null,
    estimateUnit: data.estimate_unit === "minutes" ? "minutes" : "hours",
    token,
  };
}

export async function saveAsanaConnection(input: {
  workspaceId: string;
  memberId: string;
  token: string;
  asanaWorkspaceGid: string;
  asanaWorkspaceName: string;
  asanaUserName: string | null;
}): Promise<boolean> {
  const { error } = await db()
    .from("asana_connections")
    .upsert(
      {
        workspace_id: input.workspaceId,
        asana_workspace_gid: input.asanaWorkspaceGid,
        asana_workspace_name: input.asanaWorkspaceName.slice(0, 300) || "Asana workspace",
        asana_user_name: input.asanaUserName?.slice(0, 300) ?? null,
        token_ciphertext: encryptToken(input.token, key(), input.workspaceId),
        connected_by: input.memberId,
        connected_at: new Date().toISOString(),
        last_error: null,
      },
      { onConflict: "workspace_id" },
    );
  return !error;
}

export async function setEstimateField(workspaceId: string, field: { gid: string; name: string; unit: "hours" | "minutes" } | null): Promise<boolean> {
  const { error } = await db()
    .from("asana_connections")
    .update({ estimate_field_gid: field?.gid ?? null, estimate_field_name: field?.name ?? null, estimate_unit: field?.unit ?? "hours" })
    .eq("workspace_id", workspaceId);
  if (error) return false;
  // Estimates are read on the next complete read of each project.
  await db().from("asana_project_syncs").update({ full_synced_at: null }).eq("workspace_id", workspaceId);
  return true;
}

export async function setConnectionStatus(workspaceId: string, lastError: string | null, syncedAt?: string): Promise<void> {
  await db()
    .from("asana_connections")
    .update({ last_error: lastError, ...(syncedAt ? { last_synced_at: syncedAt } : {}) })
    .eq("workspace_id", workspaceId);
}

/**
 * Disconnects: deletes the token, the cached tasks, the read times and the links. Task names
 * already stored on entries and usage entries stay.
 */
export async function deleteAsanaConnection(workspaceId: string): Promise<void> {
  const client = db();
  await client.from("project_asana_links").delete().eq("workspace_id", workspaceId);
  await client.from("asana_tasks").delete().eq("workspace_id", workspaceId);
  await client.from("asana_project_syncs").delete().eq("workspace_id", workspaceId);
  await client.from("asana_connections").delete().eq("workspace_id", workspaceId);
}

export type SyncRow = { asanaProjectGid: string; syncedAt: string | null; fullSyncedAt: string | null };

export async function loadSyncRows(workspaceId: string, gids: string[]): Promise<Map<string, SyncRow>> {
  if (gids.length === 0) return new Map();
  const { data } = await db()
    .from("asana_project_syncs")
    .select("asana_project_gid, synced_at, full_synced_at")
    .eq("workspace_id", workspaceId)
    .in("asana_project_gid", gids);
  return new Map(
    (data ?? []).map((r) => [
      r.asana_project_gid as string,
      { asanaProjectGid: r.asana_project_gid as string, syncedAt: r.synced_at as string | null, fullSyncedAt: r.full_synced_at as string | null },
    ]),
  );
}

/** Every Asana project gid linked in the workspace. */
export async function linkedGids(workspaceId: string): Promise<string[]> {
  const { data } = await db().from("project_asana_links").select("asana_project_gid").eq("workspace_id", workspaceId);
  return [...new Set((data ?? []).map((r) => r.asana_project_gid as string))];
}

function taskRow(workspaceId: string, t: CachedTask, fetchedAt: string) {
  return {
    workspace_id: workspaceId,
    asana_project_gid: t.asanaProjectGid,
    asana_task_gid: t.asanaTaskGid,
    name: t.name,
    assignee_gid: t.assigneeGid,
    assignee_email: t.assigneeEmail,
    assignee_name: t.assigneeName,
    due_on: t.dueOn,
    start_on: t.startOn,
    completed: t.completed,
    completed_at: t.completedAt,
    estimate_minutes: t.estimateMinutes,
    section_gid: t.sectionGid,
    section_name: t.sectionName,
    permalink_url: t.permalinkUrl,
    modified_at: t.modifiedAt,
    fetched_at: fetchedAt,
  };
}

/** Writes one project's tasks. A complete read also deletes the cached tasks it did not return. */
export async function writeProjectTasks(workspaceId: string, gid: string, tasks: CachedTask[], complete: boolean): Promise<void> {
  const client = db();
  const now = new Date().toISOString();
  // Only while the project is still linked: a link removed during the read leaves no cache.
  const { count } = await client
    .from("project_asana_links")
    .select("project_id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .eq("asana_project_gid", gid);
  if (!count) return;
  for (let i = 0; i < tasks.length; i += 500) {
    const { error } = await client
      .from("asana_tasks")
      .upsert(tasks.slice(i, i + 500).map((t) => taskRow(workspaceId, t, now)), { onConflict: "workspace_id,asana_project_gid,asana_task_gid" });
    if (error) throw new Error("Could not save Asana tasks.");
  }
  if (complete) {
    const keep = new Set(tasks.map((t) => t.asanaTaskGid));
    const { data } = await client.from("asana_tasks").select("asana_task_gid").eq("workspace_id", workspaceId).eq("asana_project_gid", gid);
    const stale = (data ?? []).map((r) => r.asana_task_gid as string).filter((g) => !keep.has(g));
    for (let i = 0; i < stale.length; i += 200) {
      await client.from("asana_tasks").delete().eq("workspace_id", workspaceId).eq("asana_project_gid", gid).in("asana_task_gid", stale.slice(i, i + 200));
    }
  }
  await client.from("asana_project_syncs").upsert(
    { workspace_id: workspaceId, asana_project_gid: gid, synced_at: now, last_error: null, ...(complete ? { full_synced_at: now } : {}) },
    { onConflict: "workspace_id,asana_project_gid" },
  );
}

export async function markProjectError(workspaceId: string, gid: string, message: string): Promise<void> {
  await db()
    .from("asana_project_syncs")
    .upsert({ workspace_id: workspaceId, asana_project_gid: gid, last_error: message.slice(0, 500), synced_at: new Date().toISOString() }, { onConflict: "workspace_id,asana_project_gid" });
}

/** The workspaces with a connection, for the daily job. */
export async function connectedWorkspaces(): Promise<string[]> {
  const { data } = await db().from("asana_connections").select("workspace_id");
  return (data ?? []).map((r) => r.workspace_id as string);
}
