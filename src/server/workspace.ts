"use server";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { refresh } from "next/cache";
import { fetchSiteIcon } from "./logos/fetch-icon";
import { normalizeDomain } from "./logos/hosts";
import { logoUrl, removeLogo, storeLogo } from "./logos/store";
import { readLogoUpload } from "./logos/upload";
import { harvestSource } from "./harvest/client";
import { IMPORT_TABLES, runImport, type ImportTable, type TableCounts } from "./harvest/import";
import { phaseColumns } from "./harvest/progress";
import { claimRun, createRun, updateRun, type RunScope, type TrackerDb } from "./harvest/run-tracker";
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

export type ImportCounts = {
  dryRun: boolean;
  tables: { table: ImportTable; counts: TableCounts }[];
  skippedLocked: number;
  skippedZeroHours: number;
  skippedInvalid: number;
};

/**
 * Creates the progress row for an import the caller is about to start, and returns its id. The
 * import screen polls the row while runHarvestImport runs. Owner only, like the import.
 */
export async function startImportRun(slug: string, dryRun: boolean): Promise<Result<{ runId: string }>> {
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const url = process.env.DATABASE_URL;
  if (!url) return fail("The import is not set up on this server.");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const db: TrackerDb = { query: async (q, params) => [...(await sql.unsafe(q, params as never[]))] as Record<string, unknown>[] };
    const runId = await createRun(db, { workspaceId: c.ctx.m.workspaceId, memberId: c.ctx.m.memberId }, randomUUID(), dryRun !== false);
    return { ok: true, runId };
  } catch (e) {
    console.error("Could not create the import progress row", e instanceof Error ? e.message : e);
    return fail("Could not start the import. Try again.");
  } finally {
    await sql.end();
  }
}

/**
 * Imports a Harvest account into this workspace, or with dryRun does the whole import and rolls
 * it back. Owner only, because it writes cost rates. The token is used for this request and is never stored, logged
 * or returned.
 */
export async function runHarvestImport(
  slug: string,
  input: { accountId: string; token: string; dryRun: boolean; runId?: string },
): Promise<Result<{ result: ImportCounts }>> {
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const accountId = typeof input?.accountId === "string" ? input.accountId.trim() : "";
  const token = typeof input?.token === "string" ? input.token.trim() : "";
  if (!/^\d{1,12}$/.test(accountId)) return fail("Enter the Harvest account ID, a number like 123456.");
  if (token.length < 10 || token.length > 500 || /\s/.test(token)) return fail("Enter the Harvest personal access token.");
  const url = process.env.DATABASE_URL;
  if (!url) return fail("The import is not set up on this server.");

  // One connection, so begin, the import and commit or rollback run on the same session.
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  // A second connection for the progress row (migration 0034): the import's own transaction hides
  // its writes until it commits. Tracking starts only when the run id from startImportRun is the
  // caller's own unstarted run in this workspace; every write is scoped the same way. A failure to
  // write progress never stops the import.
  const runId = typeof input?.runId === "string" && /^[0-9a-f-]{36}$/i.test(input.runId) ? input.runId : null;
  const progressSql = runId ? postgres(url, { max: 1, prepare: false, onnotice: () => {} }) : null;
  const trackerDb: TrackerDb | null = progressSql
    ? { query: async (q, params) => [...(await progressSql.unsafe(q, params as never[]))] as Record<string, unknown>[] }
    : null;
  const scope: RunScope | null = runId ? { runId, workspaceId: c.ctx.m.workspaceId, memberId: c.ctx.m.memberId } : null;
  let tracking = false;
  if (trackerDb && scope) {
    try {
      tracking = await claimRun(trackerDb, scope);
    } catch (e) {
      console.error("Could not record import progress", e instanceof Error ? e.message : e);
    }
  }
  const track = async (columns: Record<string, unknown>) => {
    if (!tracking || !trackerDb || !scope) return;
    try {
      await updateRun(trackerDb, scope, columns);
    } catch (e) {
      console.error("Could not record import progress", e instanceof Error ? e.message : e);
    }
  };
  try {
    const db = {
      query: async (query: string, params?: unknown[]) =>
        [...(await sql.unsafe(query, (params ?? []) as never[]))] as Record<string, unknown>[],
    };
    const result = await runImport(db, c.ctx.m.workspaceId, harvestSource({ token, accountId }), {
      dryRun: input.dryRun !== false,
      actorMemberId: c.ctx.m.memberId,
      onPhase: (p) => track(phaseColumns(p)),
    });
    await track({ status: "finished", finished_at: new Date() });
    if (!result.dryRun) refresh();
    return {
      ok: true,
      result: {
        dryRun: result.dryRun,
        tables: IMPORT_TABLES.map((table) => ({ table, counts: result.tables[table] })),
        skippedLocked: result.skippedLocked,
        skippedZeroHours: result.skippedZeroHours,
        skippedInvalid: result.skippedInvalid,
      },
    };
  } catch (error) {
    await track({ status: "failed", finished_at: new Date() });
    const message = error instanceof Error ? error.message.split(token).join("[token]") : "";
    if (/HTTP (401|403)/.test(message)) return fail("Harvest refused the account ID or token. Check both and try again.");
    if (/rate limited/.test(message)) return fail("Harvest is limiting requests. Wait a few minutes and try again.");
    if (/^Harvest /.test(message)) return fail(`Harvest could not be read: ${message.replace(/^Harvest /, "")}.`);
    console.error("Harvest import failed:", message);
    return fail("The import stopped with an error and nothing was saved. Try again.");
  } finally {
    await sql.end();
    await progressSql?.end();
  }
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
