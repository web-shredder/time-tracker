import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apiError, FORBIDDEN_ROLE, NOT_FOUND, type ApiError } from "@/domain/harvest-api/errors";
import type { Route } from "@/domain/harvest-api/routes";
import type { Grants, Role } from "@/domain/harvest-api/serialize";
import { rpcRows } from "../reports/shared";

// What every /api/v2 handler gets: the token's person and workspace, a Supabase client that acts
// as that person (row-level security applies to everything it reads and writes), the request, and
// the audit hook for writes.

export type Ctx = {
  db: SupabaseClient;
  ws: string;
  slug: string;
  accountId: number;
  tokenId: string;
  memberId: string;
  role: Role;
  scopes: string[];
  grants: Grants;
  timezone: string;
  readOnly: boolean;
  url: URL;
  query: URLSearchParams;
  params: Record<string, string>;
  body: Record<string, unknown>;
  origin: string;
  route: Route;
  /** Records a successful write in the audit log with the token id. */
  audit(entity: string, entityId: string | null, detail?: Record<string, unknown>): Promise<void>;
};

export type Ok = { status: number; body?: unknown; headers?: Record<string, string> };
export type Out = Ok | ApiError;

export const ok = (body: unknown, status = 200): Ok => ({ status, body });
export const empty = (): Ok => ({ status: 200 });
export const notFound = (): ApiError => apiError(404, NOT_FOUND);
export const refused = (message = FORBIDDEN_ROLE): ApiError => apiError(403, message);
export const invalid = (message: string): ApiError => apiError(422, message);

export const isManagerUp = (role: Role) => role === "owner" || role === "admin" || role === "manager";
export const isAdminUp = (role: Role) => role === "owner" || role === "admin";

export function rows<T>(ctx: Ctx, fn: string, args: Record<string, unknown> = {}): Promise<T[]> {
  return rpcRows<T>(ctx.db, fn, { p_ws: ctx.ws, ...args });
}

export type Kind = "user" | "client" | "project" | "task" | "time_entry" | "task_assignment" | "user_assignment" | "role" | "billable_rate" | "contact";

/**
 * The record behind an integer id, read with the person's own client: an id of another workspace,
 * or of a record the person cannot read, is not found.
 */
export async function resolveId(ctx: Ctx, kind: Kind, value: unknown): Promise<{ ref: string; ref2: string } | null> {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const { data, error } = await ctx.db
    .from("api_ids")
    .select("ref, ref2")
    .eq("workspace_id", ctx.ws)
    .eq("kind", kind)
    .eq("int_id", n)
    .maybeSingle();
  if (error) throw new Error(`api_ids: ${error.message}`);
  return data ? { ref: data.ref as string, ref2: data.ref2 as string } : null;
}

/** The integer of a record the person can read, or null. */
export async function intOf(ctx: Ctx, kind: Kind, ref: string, ref2?: string): Promise<number | null> {
  let q = ctx.db.from("api_ids").select("int_id").eq("workspace_id", ctx.ws).eq("kind", kind).eq("ref", ref);
  if (ref2) q = q.eq("ref2", ref2);
  const { data } = await q.maybeSingle();
  return data ? Number(data.int_id) : null;
}
