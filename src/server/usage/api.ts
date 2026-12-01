import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseBody, resolveItem, type Lookup, type ResolvedUsage } from "@/domain/usage/api";
import { todayIn } from "@/domain/week";
import { createServiceSupabase } from "@/lib/supabase/service";
import { createRateLimiter } from "../assistant/rate-limit";
import { bearerToken, hashApiToken } from "./tokens";

// POST /api/w/<slug>/usage: AI usage entries from an agent or script, with a workspace API token
// (scope usage:write). The token decides the workspace; the slug in the path must be that
// workspace's. Names are resolved against the workspace's active projects, their task lists and its
// people; the rows are written by public.usage_api_insert (service role), which applies the month
// lock, the archived project rule and the cost trigger, and returns the existing entry for an
// external_id posted before. A token is limited to REQUESTS_PER_MINUTE requests a minute on each
// server instance.

export const REQUESTS_PER_MINUTE = 60;
const limiter = createRateLimiter(REQUESTS_PER_MINUTE, 60_000);

export type ApiResult = { status: number; body: unknown; headers?: Record<string, string> };

type TokenRow = { token_id: string; workspace_id: string; slug: string; scopes: string[]; created_by: string | null; read_only: boolean };

const err = (status: number, error: string, headers?: Record<string, string>): ApiResult => ({ status, body: { error }, headers });

async function loadLookup(db: SupabaseClient, ws: string): Promise<Lookup> {
  const [projects, links, members] = await Promise.all([
    db.from("projects").select("id, name, client:clients!inner(name)").eq("workspace_id", ws).is("archived_at", null),
    db.from("project_tasks").select("project_id, task:tasks!inner(id, name, archived_at)").eq("workspace_id", ws),
    db.from("members").select("id, email").eq("workspace_id", ws).is("archived_at", null).is("removed_at", null),
  ]);
  if (projects.error || links.error || members.error) throw new Error("lookup");
  const tasksBy = new Map<string, { id: string; name: string }[]>();
  for (const l of links.data ?? []) {
    const t = l.task as unknown as { id: string; name: string; archived_at: string | null };
    if (!t || t.archived_at) continue;
    const list = tasksBy.get(l.project_id as string) ?? [];
    list.push({ id: t.id, name: t.name });
    tasksBy.set(l.project_id as string, list);
  }
  return {
    projects: (projects.data ?? []).map((p) => ({
      id: p.id as string,
      name: p.name as string,
      clientName: (p.client as unknown as { name: string }).name,
      tasks: tasksBy.get(p.id as string) ?? [],
    })),
    members: (members.data ?? []).map((m) => ({ id: m.id as string, email: String(m.email) })),
  };
}

export async function postUsage(slug: string, authorization: string | null, body: unknown): Promise<ApiResult> {
  const token = bearerToken(authorization);
  if (!token) return err(401, "Send a workspace API token: Authorization: Bearer tt_...");
  if (!limiter.take(hashApiToken(token).slice(0, 16))) {
    return err(429, `Too many requests. A token may send ${REQUESTS_PER_MINUTE} requests a minute; batch up to 500 entries per request.`, { "Retry-After": "60" });
  }
  const db = createServiceSupabase();
  const { data: auth, error: authError } = await db.rpc("api_token_authenticate", { p_hash: hashApiToken(token) });
  if (authError) return err(500, "The token could not be checked. Try again.");
  const row = (Array.isArray(auth) ? auth[0] : null) as TokenRow | null;
  // The same answer for an unknown, revoked or other workspace's token.
  if (!row || row.slug !== slug) return err(401, "This token is not valid for this workspace. It may be revoked, or its creator is no longer an owner or admin.");
  if (!row.scopes.includes("usage:write")) return err(403, "This token does not have the usage:write scope.");
  if (row.read_only) return err(409, "This workspace is scheduled for deletion and is read-only.");

  const parsed = parseBody(body);
  if (!parsed.ok) return err(400, parsed.error);

  const { data: ws } = await db.from("workspaces").select("timezone").eq("id", row.workspace_id).single();
  const today = todayIn((ws?.timezone as string) ?? "UTC");
  let lookup: Lookup;
  try {
    lookup = await loadLookup(db, row.workspace_id);
  } catch {
    return err(500, "The workspace could not be read. Try again.");
  }

  const results: { index: number; status: "created" | "existing" | "error"; id: string | null; error?: string }[] = [];
  const toInsert: { index: number; row: ResolvedUsage }[] = [];
  parsed.items.forEach((item, index) => {
    const r = resolveItem(item, lookup, today);
    if (r.ok) toInsert.push({ index, row: r.row });
    else results.push({ index, status: "error", id: null, error: r.error });
  });
  if (toInsert.length) {
    const { data, error } = await db.rpc("usage_api_insert", {
      p_ws: row.workspace_id,
      p_source: "api",
      p_created_by: null,
      p_rows: toInsert.map((x) => x.row),
    });
    if (error) {
      if (/scheduled for deletion/.test(error.message)) return err(409, "This workspace is scheduled for deletion and is read-only.");
      return err(500, "The entries could not be saved. Try again.");
    }
    for (const r of (data ?? []) as { idx: number; status: "created" | "existing" | "error"; id: string | null; error: string | null }[]) {
      const original = toInsert[r.idx];
      results.push({ index: original.index, status: r.status, id: r.id, ...(r.error ? { error: r.error } : {}) });
    }
  }
  results.sort((a, b) => a.index - b.index);
  const counts = {
    created: results.filter((r) => r.status === "created").length,
    existing: results.filter((r) => r.status === "existing").length,
    errors: results.filter((r) => r.status === "error").length,
  };
  // 201 when anything was created, 200 when everything existed, 422 when nothing was saved.
  const status = counts.created > 0 ? 201 : counts.errors === results.length ? 422 : 200;
  return { status, body: { ...counts, results } };
}
