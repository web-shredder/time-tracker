"use server";

import { refresh } from "next/cache";
import type { Role } from "@/lib/session";
import { parseHours } from "@/domain/money";
import { cleanName, context, dbMessage, fail, isId, NO_PERMISSION, type Ctx, type Result } from "./act";

const ROLES: Role[] = ["owner", "admin", "manager", "member"];
const LAST_OWNER = "A workspace needs at least one owner. Make another person an owner first.";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkRole(ctx: Ctx, role: unknown): string | null {
  if (!ROLES.includes(role as Role)) return "Choose a role.";
  if (role === "owner" && ctx.m.role !== "owner") return "Only an owner can make someone an owner.";
  return null;
}

/** Adds a person with no login. The row links to their account when they sign in with Google. */
export async function inviteMember(slug: string, email: string, name: string, role: Role): Promise<Result<{ id: string }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const address = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!EMAIL.test(address) || address.length > 254) return fail("Enter an email address, like name@example.com.");
  const n = cleanName(name, "name", 120);
  if (!n.ok) return n;
  const roleError = checkRole(c.ctx, role);
  if (roleError) return fail(roleError);

  const { data, error } = await c.ctx.db
    .from("members")
    .insert({ workspace_id: c.ctx.m.workspaceId, email: address, name: n.value, role })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, "Someone with this email is already in the workspace."));
  refresh();
  return { ok: true, id: data.id as string };
}

export type MemberInput = {
  name: string;
  role: Role;
  weeklyHours: string;
  /** "Tracks time": off leaves the person out of capacity, utilization and the missing-time list. Unchanged when omitted. */
  tracksTime?: boolean;
};

type Target = { id: string; role: Role; archived_at: string | null; user_id: string | null; removed_at: string | null };

async function readTarget(ctx: Ctx, id: string): Promise<Target | null> {
  const { data } = await ctx.db
    .from("members")
    .select("id, role, archived_at, user_id, removed_at")
    .eq("workspace_id", ctx.m.workspaceId)
    .eq("id", id)
    .maybeSingle();
  return (data as Target | null) ?? null;
}

/** True when another active owner who can sign in would remain. */
async function anotherOwner(ctx: Ctx, id: string): Promise<boolean> {
  const { count } = await ctx.db
    .from("members")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", ctx.m.workspaceId)
    .eq("role", "owner")
    .is("archived_at", null)
    .not("user_id", "is", null)
    .neq("id", id);
  return (count ?? 0) > 0;
}

export async function updateMember(slug: string, id: string, input: MemberInput): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a person.");
  const n = cleanName(input?.name, "name", 120);
  if (!n.ok) return n;
  const hours = parseHours(input.weeklyHours ?? "", 168);
  if (!hours.ok) return fail(`Weekly hours: ${hours.error}.`);

  const target = await readTarget(c.ctx, id);
  if (!target || target.removed_at) return fail("That person is no longer in the workspace.");
  if (target.role === "owner" && c.ctx.m.role !== "owner") return fail("Only an owner can change an owner.");
  if (input.role !== target.role) {
    const roleError = checkRole(c.ctx, input.role);
    if (roleError) return fail(roleError);
    if (target.role === "owner" && !target.archived_at && !(await anotherOwner(c.ctx, id))) return fail(LAST_OWNER);
  }

  const { data, error } = await c.ctx.db
    .from("members")
    .update({
      name: n.value,
      role: input.role,
      weekly_capacity_minutes: hours.value,
      ...(typeof input.tracksTime === "boolean" ? { tracks_time: input.tracksTime } : {}),
    })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/** Archives the person, or restores them when archived is false. Their entries stay. */
export async function archiveMember(slug: string, id: string, archived = true): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a person.");
  const target = await readTarget(c.ctx, id);
  if (!target || target.removed_at) return fail("That person is no longer in the workspace.");
  if (target.role === "owner" && c.ctx.m.role !== "owner") return fail("Only an owner can change an owner.");
  if (archived && target.id === c.ctx.m.memberId) return fail("You cannot archive yourself.");
  if (archived && target.role === "owner" && !target.archived_at && !(await anotherOwner(c.ctx, id))) {
    return fail(LAST_OWNER);
  }

  const { data, error } = await c.ctx.db
    .from("members")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}
