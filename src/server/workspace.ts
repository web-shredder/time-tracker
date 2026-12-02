"use server";

import { refuseDemo } from "@/server/demo/guard";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refresh } from "next/cache";
import { fetchSiteIcon } from "./logos/fetch-icon";
import { normalizeDomain } from "./logos/hosts";
import { logoUrl, removeLogo, storeLogo } from "./logos/store";
import { readLogoUpload } from "./logos/upload";
import { cleanName, context, dbMessage, fail, monthStart, NO_PERMISSION, type Result } from "./act";

export type WorkspaceInput = {
  name: string;
  timezone: string;
  weekStartsOn: number;
  notesRequired: boolean;
  billableTargetPct: string;
};

function timeZones(): Set<string> {
  return new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]);
}

export async function updateWorkspace(slug: string, input: WorkspaceInput): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const name = cleanName(input?.name, "workspace name", 80);
  if (!name.ok) return name;
  if (!timeZones().has(input.timezone)) return fail("Choose a time zone from the list.");
  if (input.weekStartsOn !== 0 && input.weekStartsOn !== 1) return fail("Choose Sunday or Monday.");
  const pctText = String(input.billableTargetPct ?? "").trim().replace(/%$/, "");
  const pct = Number(pctText);
  if (pctText === "" || !Number.isInteger(pct) || pct < 0 || pct > 100) {
    return fail("Enter a billable target from 0 to 100 percent.");
  }

  const { data, error } = await c.ctx.db
    .from("workspaces")
    .update({
      name: name.value,
      timezone: input.timezone,
      week_starts_on: input.weekStartsOn,
      notes_required: input.notesRequired === true,
      billable_target_pct: pct,
    })
    .eq("id", c.ctx.m.workspaceId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/** Lets people whose Google email is at the caller's own domain join as members. */
export async function addWorkspaceDomain(slug: string): Promise<Result<{ domain: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db.rpc("add_workspace_domain", { ws: c.ctx.m.workspaceId });
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, domain: String(data) };
}

export async function removeWorkspaceDomain(slug: string, domain: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (typeof domain !== "string" || domain.trim() === "") return fail("Choose a domain.");
  const { error } = await c.ctx.db.rpc("remove_workspace_domain", { ws: c.ctx.m.workspaceId, domain });
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true };
}

/** Closes a month: entries dated in it can no longer be created, edited or deleted. */
export async function closeMonth(slug: string, month: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const start = monthStart(month);
  if (!start) return fail("Choose a month.");
  const { error } = await c.ctx.db
    .from("month_locks")
    .insert({ workspace_id: c.ctx.m.workspaceId, month: start, locked_by: c.ctx.m.memberId });
  if (error && error.code !== "23505") return fail(dbMessage(error));
  refresh();
  return { ok: true };
}

/** Reopens a closed month. The database records who reopened it in the audit log. */
export async function reopenMonth(slug: string, month: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const start = monthStart(month);
  if (!start) return fail("Choose a month.");
  const { error } = await c.ctx.db
    .from("month_locks")
    .delete()
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("month", start);
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true };
}

type WorkspaceLogoRow = { id: string; logo_path: string | null };

/** The workspace row read through the person's own client, so row-level security decides. */
async function readWorkspaceLogo(db: SupabaseClient, workspaceId: string): Promise<WorkspaceLogoRow | null> {
  const { data } = await db
    .from("workspaces")
    .select("id, logo_path")
    .eq("id", workspaceId)
    .maybeSingle<WorkspaceLogoRow>();
  return data ?? null;
}

async function saveWorkspaceLogo(
  db: SupabaseClient,
  row: WorkspaceLogoRow,
  path: string,
  source: "fetched" | "uploaded",
): Promise<Result> {
  const { data, error } = await db
    .from("workspaces")
    .update({ logo_path: path, logo_source: source, logo_updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .select("id");
  if (error || !data?.length) {
    await removeLogo(path);
    return fail(error ? dbMessage(error) : NO_PERMISSION);
  }
  if (row.logo_path && row.logo_path !== path) await removeLogo(row.logo_path);
  return { ok: true };
}

/** Fetches the icon of the workspace's first domain as its logo, replacing the current logo. */
export async function refreshWorkspaceLogo(slug: string): Promise<Result<{ domain: string; logoUrl: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const row = await readWorkspaceLogo(db, m.workspaceId);
  if (!row) return fail(NO_PERMISSION);

  const { data: domains, error } = await db
    .from("workspace_domains")
    .select("domain")
    .eq("workspace_id", m.workspaceId)
    .order("created_at")
    .order("domain")
    .limit(1);
  if (error) return fail(dbMessage(error));
  const host = normalizeDomain(domains?.[0]?.domain ?? null);
  if (!host) return fail("Add the workspace's domain first.");

  const icon = await fetchSiteIcon(host);
  if (!icon) return fail(`Could not read an icon from ${host}. Upload a logo instead.`);
  let path: string;
  try {
    path = await storeLogo(m.workspaceId, icon);
  } catch (e) {
    console.error("Storing a fetched workspace logo failed", e instanceof Error ? e.message : e);
    return fail("Could not save the logo. Try again.");
  }
  const saved = await saveWorkspaceLogo(db, row, path, "fetched");
  if (!saved.ok) return saved;
  refresh();
  return { ok: true, domain: host, logoUrl: logoUrl(path)! };
}

/** Replaces the workspace logo with an uploaded PNG, JPEG or WebP image up to 1 MB (form field "file"). */
export async function uploadWorkspaceLogo(slug: string, formData: FormData): Promise<Result<{ logoUrl: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const upload = await readLogoUpload(formData);
  if (!upload.ok) return upload;
  const row = await readWorkspaceLogo(db, m.workspaceId);
  if (!row) return fail(NO_PERMISSION);
  let path: string;
  try {
    path = await storeLogo(m.workspaceId, upload.file);
  } catch (e) {
    console.error("Storing an uploaded workspace logo failed", e instanceof Error ? e.message : e);
    return fail("Could not save the image. Try again.");
  }
  const saved = await saveWorkspaceLogo(db, row, path, "uploaded");
  if (!saved.ok) return saved;
  refresh();
  return { ok: true, logoUrl: logoUrl(path)! };
}

/** Removes the workspace logo. */
export async function removeWorkspaceLogo(slug: string): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const row = await readWorkspaceLogo(db, m.workspaceId);
  if (!row) return fail(NO_PERMISSION);
  const { data, error } = await db
    .from("workspaces")
    .update({ logo_path: null, logo_source: null, logo_updated_at: new Date().toISOString() })
    .eq("id", m.workspaceId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  await removeLogo(row.logo_path);
  refresh();
  return { ok: true };
}
