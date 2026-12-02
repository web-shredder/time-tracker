"use server";

import { refuseDemo } from "@/server/demo/guard";
import type { PostgrestError } from "@supabase/supabase-js";
import { refresh } from "next/cache";
import { createServerSupabase } from "@/lib/supabase/server";
import { context, fail, isId, type Result } from "@/server/act";
import { deletionDeps, prepareCalendarRevocation } from "./deps";
import { carryOutAccountDeletion, carryOutWorkspaceDeletion } from "./run";
import type { AccountPlan, RemovalSummary, WorkspaceDeletionSummary } from "./types";

// Server actions for self-serve deletion (migration 0040). Each check that matters runs in the
// database with the caller's own session: role, typed confirmation and the sign-in time. The
// secret key is used only after that check passed, to revoke Google tokens, remove files and
// delete the auth user.

type Fail = { ok: false; error: string; reauth?: boolean };

/** The database's message, which these functions write in plain words, with a flag when signing in again is the fix. */
function message(error: PostgrestError): Fail {
  if (error.hint === "reauth") return { ok: false, error: error.message, reauth: true };
  if (["P0001", "22023", "42501"].includes(error.code ?? "")) return { ok: false, error: error.message };
  console.error("Deletion action database error", error.code, error.message);
  return { ok: false, error: "Could not finish. Try again." };
}

export async function workspaceDeletionSummary(slug: string): Promise<Result<{ summary: WorkspaceDeletionSummary }> | Fail> {
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db.rpc("workspace_deletion_summary", { ws: c.ctx.m.workspaceId });
  if (error) return message(error);
  return { ok: true, summary: data as WorkspaceDeletionSummary };
}

/** Schedules the deletion of the workspace. Owner only; confirmName is the workspace name typed. */
export async function requestWorkspaceDeletion(slug: string, confirmName: string): Promise<Result<{ dueAt: string }> | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db.rpc("request_workspace_deletion", { ws: c.ctx.m.workspaceId, confirm_name: String(confirmName ?? "") });
  if (error) return message(error);
  refresh();
  return { ok: true, dueAt: String(data) };
}

export async function cancelWorkspaceDeletion(slug: string): Promise<Result | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const { error } = await c.ctx.db.rpc("cancel_workspace_deletion", { ws: c.ctx.m.workspaceId });
  if (error) return message(error);
  refresh();
  return { ok: true };
}

/** Deletes a workspace that is scheduled for deletion, now. The caller then leaves the workspace. */
export async function deleteWorkspaceNow(slug: string, confirmName: string): Promise<Result | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const ws = c.ctx.m.workspaceId;
  const { error } = await c.ctx.db.rpc("check_workspace_delete_now", { ws, confirm_name: String(confirmName ?? "") });
  if (error) return message(error);
  try {
    await carryOutWorkspaceDeletion(deletionDeps(), ws);
  } catch (e) {
    console.error("Delete now failed", e instanceof Error ? e.message : e);
    return fail("The workspace could not be deleted. It stays scheduled; the daily job tries again.");
  }
  return { ok: true };
}

export async function memberRemovalSummary(slug: string, memberId: string): Promise<Result<{ summary: RemovalSummary }> | Fail> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isId(memberId)) return fail("Choose a person.");
  const { data, error } = await c.ctx.db.rpc("member_removal_summary", { ws: c.ctx.m.workspaceId, member: memberId });
  if (error) return message(error);
  return { ok: true, summary: data as RemovalSummary };
}

/**
 * Removes a person, or the caller ("Leave workspace"). mode "keep" keeps their entries; "delete"
 * deletes them too (owner only, with the person's name typed). Their Google Calendar token is read
 * first and revoked once the database has accepted the removal.
 */
export async function removeMember(slug: string, memberId: string, mode: "keep" | "delete", confirmName?: string): Promise<Result<{ self: boolean }> | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "member");
  if (!c.ok) return c;
  if (!isId(memberId)) return fail("Choose a person.");
  if (mode !== "keep" && mode !== "delete") return fail("Choose whether to keep or delete their time.");
  const revoke = await prepareCalendarRevocation(memberId).catch(() => async () => {});
  const { error } = await c.ctx.db.rpc("remove_member", {
    ws: c.ctx.m.workspaceId,
    member: memberId,
    mode,
    confirm_name: confirmName ?? null,
  });
  if (error) return message(error);
  await revoke().catch(() => {});
  const self = memberId === c.ctx.m.memberId;
  if (!self) refresh();
  return { ok: true, self };
}

async function signedIn() {
  const db = await createServerSupabase();
  const {
    data: { user },
  } = await db.auth.getUser();
  return user ? { db, user } : null;
}

export async function accountDeletionPlan(): Promise<Result<{ plan: AccountPlan }> | Fail> {
  const s = await signedIn();
  if (!s) return fail("Sign in first.");
  const { data, error } = await s.db.rpc("account_deletion_plan");
  if (error) return message(error);
  return { ok: true, plan: data as AccountPlan };
}

/** Schedules the account deletion and signs the person out everywhere. Signing in again offers to cancel. */
export async function requestAccountDeletion(confirm: string): Promise<Result<{ dueAt: string }> | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const s = await signedIn();
  if (!s) return fail("Sign in first.");
  const { data, error } = await s.db.rpc("request_account_deletion", { confirm: String(confirm ?? "") });
  if (error) return message(error);
  await s.db.auth.signOut({ scope: "global" });
  return { ok: true, dueAt: String(data) };
}

export async function cancelAccountDeletion(): Promise<Result | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const s = await signedIn();
  if (!s) return fail("Sign in first.");
  const { error } = await s.db.rpc("cancel_account_deletion");
  if (error) return message(error);
  return { ok: true };
}

/** Deletes a scheduled account now, after "delete my account" is typed a second time. */
export async function deleteAccountNow(confirm: string): Promise<Result | Fail> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const s = await signedIn();
  if (!s) return fail("Sign in first.");
  const { error } = await s.db.rpc("check_account_delete_now", { confirm: String(confirm ?? "") });
  if (error) return message(error);
  try {
    await carryOutAccountDeletion(deletionDeps(), s.user.id);
  } catch (e) {
    console.error("Account delete now failed", e instanceof Error ? e.message : e);
    return fail("The account could not be deleted. It stays scheduled; the daily job tries again.");
  }
  await s.db.auth.signOut({ scope: "local" }).catch(() => {});
  return { ok: true };
}

/** For pages: the due date of the signed-in person's scheduled account deletion, or null. */
export async function accountDeletionDue(): Promise<string | null> {
  const s = await signedIn();
  if (!s) return null;
  const { data } = await s.db.rpc("account_deletion_status");
  return typeof data === "string" ? data : null;
}
