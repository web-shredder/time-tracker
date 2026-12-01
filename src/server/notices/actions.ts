"use server";

import { refresh } from "next/cache";
import { context, dbMessage, fail, isId, type Result } from "../act";

// The caller's own read state for notices. Row-level security limits each update to the
// caller's notice_reads rows, and the grant limits it to read_at and dismissed_at.

async function update(slug: string, ids: string[] | "all", patch: { read_at?: string; dismissed_at?: string }): Promise<Result> {
  const c = await context(slug);
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (ids !== "all" && (!ids.length || ids.length > 200 || !ids.every(isId))) return fail("Choose a notice.");
  let q = db.from("notice_reads").update(patch).eq("workspace_id", m.workspaceId).eq("member_id", m.memberId);
  if (ids === "all") q = q.is("read_at", null);
  else q = q.in("notice_id", ids);
  const { error } = await q;
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true };
}

export async function markNoticesRead(slug: string, ids: string[]): Promise<Result> {
  return update(slug, ids, { read_at: new Date().toISOString() });
}

export async function markAllNoticesRead(slug: string): Promise<Result> {
  return update(slug, "all", { read_at: new Date().toISOString() });
}

export async function dismissNotice(slug: string, id: string): Promise<Result> {
  const now = new Date().toISOString();
  return update(slug, [id], { read_at: now, dismissed_at: now });
}
