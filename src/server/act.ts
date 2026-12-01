import "server-only";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { requireMember, type Membership, type Role } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";

// Shared parts of the management server actions. Each action derives the workspace from the
// slug through requireMember and writes with the signed-in person's client, so row-level
// security decides; the role checks here only give a plainer message first.

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

export const NO_PERMISSION = "You do not have permission to change this.";

const RANK: Record<Role, number> = { member: 0, manager: 1, admin: 2, owner: 3 };

export function atLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export type Ctx = { m: Membership; db: SupabaseClient };

/** The caller's membership and database client, or a refusal when their role is below min. */
export async function context(slug: string, min: Role = "member"): Promise<{ ok: true; ctx: Ctx } | { ok: false; error: string }> {
  if (typeof slug !== "string" || slug === "") return { ok: false, error: "Choose a workspace." };
  const m = await requireMember(slug);
  if (!atLeast(m.role, min)) return { ok: false, error: NO_PERMISSION };
  return { ok: true, ctx: { m, db: await createServerSupabase() } };
}

export function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/** A plain-language message for a database error. */
export function dbMessage(error: PostgrestError, unique?: string): string {
  const text = `${error.message} ${error.details ?? ""}`;
  if (error.code === "42501" || /row-level security|permission denied/i.test(text)) {
    // Messages raised on purpose by the database functions are already plain.
    if (/^(Only|Sign in|Your|A member row)/.test(error.message)) return error.message;
    return NO_PERMISSION;
  }
  if (error.code === "23505") return unique ?? "That already exists.";
  if (/month_locked/.test(error.message)) return "This month is closed.";
  if (/project_archived/.test(error.message)) return "This project is archived. Choose another project.";
  if (error.code === "P0001" || error.code === "22023") return error.message;
  if (error.code === "23503") return "That record no longer exists. Reload the page.";
  console.error("Database error in a management action", error.code, error.message);
  return "Could not save the change. Try again.";
}

export function cleanName(value: unknown, what: string, max = 200): { ok: true; value: string } | { ok: false; error: string } {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (text === "") return { ok: false, error: `Enter a ${what}.` };
  if (text.length > max) return { ok: false, error: `Keep the ${what} under ${max} characters.` };
  return { ok: true, value: text };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** "2026-11" or "2026-11-01" as the first day of that month, or null. */
export function monthStart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(value);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return `${match[1]}-${match[2]}-01`;
}
