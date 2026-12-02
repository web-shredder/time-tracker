"use server";

// Server actions of the guided Harvest import (Settings > Import). Owner only: every action
// checks the caller's role on the server from the session, because the import writes cost rates.
//
// The Harvest token arrives with each request, is used for that request only and is never
// stored, logged or returned; every error message has it removed. The browser keeps it in
// component state between steps, so a reload asks for it again.
//
// Writes go through the service connection (the import is service-level, see import.ts); the
// workspace and the person always come from the session, never from the browser.

import { refuseDemo } from "@/server/demo/guard";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { refresh } from "next/cache";
import { createRateLimiter } from "./assistant/rate-limit";
import { checkConnection, harvestSource, HarvestHttpError, type HarvestConnection } from "./harvest/client";
import { cleanAccountId, cleanToken, redactToken } from "./harvest/credentials";
import {
  IMPORT_TABLES,
  ImportBusyError,
  importSteps,
  loadHarvest,
  READ_PHASES,
  runImport,
  WRITE_PHASES,
  selectData,
  WorkspacePendingDeletionError,
  type Excluded,
  type ImportSelection,
  type ImportTable,
  type TableCounts,
} from "./harvest/import";
import { BUDGET_SECONDS, estimatedWriteSeconds, fitsInRequest } from "./harvest/limits";
import { buildPreview, compactReconciliation, type ImportPreview, type RunComparison, type WorkspaceFacts } from "./harvest/preview";
import { phaseColumns, phaseLabel } from "./harvest/progress";
import { claimRun, createRun, updateRun, type RunScope, type TrackerDb } from "./harvest/run-tracker";
import { openImportSession, sessionUrl } from "./harvest/session";
import { context, dbMessage, fail, isDate, isId, type Ctx, type Result } from "./act";

export type ImportOptions = { activeOnly: boolean; from: string | null; people: "invite" | "placeholder" };

export type RunSummary = {
  options: ImportOptions;
  tables: { table: ImportTable; counts: TableCounts }[];
  excluded: Excluded;
  skipped: { closedMonth: number; zeroHours: number; runningTimers: number; other: number };
  overOneDay: number;
  entriesRead: number;
  readSeconds: number;
  writeSeconds: number;
  comparison: RunComparison | null;
};

export type TaskMappingRow = { taskId: string; kind: "client" | "internal" | "time_off"; targetId?: string | null; keepGroupId?: string | null };

// Per person, per server instance (docs/runbook.md describes the same limit for the assistant).
const checkLimiter = createRateLimiter(20, 10 * 60_000);
const previewLimiter = createRateLimiter(8, 10 * 60_000);

const NOT_SET_UP = "The import is not set up on this server: DATABASE_URL is missing.";

async function owner(slug: string): Promise<{ ok: true; ctx: Ctx } | { ok: false; error: string }> {
  const c = await context(slug, "owner");
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db
    .from("workspaces")
    .select("deletion_requested_at")
    .eq("id", c.ctx.m.workspaceId)
    .maybeSingle();
  if (error || !data) return fail("Could not read the workspace. Reload the page.");
  if (data.deletion_requested_at) {
    return fail("This workspace is scheduled for deletion and is read-only. Cancel the deletion in Settings to import.");
  }
  return c;
}

function readCreds(input: { accountId?: unknown; token?: unknown }) {
  const accountId = cleanAccountId(input?.accountId);
  if (!accountId) return fail("Enter the Harvest account ID, a number like 123456.");
  const token = cleanToken(input?.token);
  if (!token) return fail("Paste the whole personal access token from Harvest.");
  return { ok: true as const, creds: { accountId, token } };
}

function readOptions(input: unknown): ImportOptions | null {
  const o = (input ?? {}) as Record<string, unknown>;
  const from = o.from === null || o.from === undefined || o.from === "" ? null : o.from;
  if (from !== null && !isDate(from)) return null;
  if (o.people !== "invite" && o.people !== "placeholder") return null;
  return { activeOnly: o.activeOnly === true, from: from as string | null, people: o.people };
}

const selection = (o: ImportOptions): ImportSelection => ({ activeOnly: o.activeOnly, from: o.from, people: o.people });

/** A plain sentence for a failure to read Harvest, without the token. */
function harvestMessage(error: unknown, token: string): string {
  if (error instanceof HarvestHttpError) {
    if (error.status === 401) {
      return "Harvest refused the token. Copy the whole token from the Harvest Developers page and paste it again.";
    }
    if (error.status === 403) {
      return "Harvest refused the account ID or the token. Check that the account ID is the one shown next to this token.";
    }
    if (error.status === 404) return "Harvest has no account with that ID for this token. Check the account ID.";
    if (error.status >= 500) return `Harvest returned an error (HTTP ${error.status}). Try again in a few minutes.`;
    return `Harvest returned HTTP ${error.status} for ${error.path.split("?")[0]}. Try again.`;
  }
  const message = redactToken(error instanceof Error ? error.message : String(error), token);
  if (/rate limited/.test(message)) return "Harvest is limiting requests. Wait a minute and try again.";
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(message)) {
    return "Could not reach Harvest. Check the connection and try again.";
  }
  if (/HARVEST_API_BASE_URL/.test(message)) return "The import is not set up correctly on this server (HARVEST_API_BASE_URL).";
  console.error("Reading Harvest failed:", message);
  return "Could not read Harvest. Try again.";
}

function nonAdminMessage(c: HarvestConnection): string {
  const who = c.personName || "This person";
  return (
    `${who} is not a Harvest administrator, so this token cannot read other people, their rates or their time. ` +
    `An import with it would hold only ${who}'s own entries, without rates. ` +
    "Ask a Harvest administrator to create a token, or sign in to Harvest as an administrator and create one."
  );
}

/** Runs fn with one short-lived service connection for small reads and writes. */
async function withSql<T>(fn: (db: TrackerDb) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error(NOT_SET_UP);
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    return await fn({ query: async (q, params) => [...(await sql.unsafe(q, params as never[]))] as Record<string, unknown>[] });
  } finally {
    await sql.end();
  }
}

/** Step 1: checks the token and says whose it is and whether it can import everything. */
export async function checkHarvestConnection(
  slug: string,
  input: { accountId: string; token: string },
): Promise<Result<{ connection: HarvestConnection; accountId: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  if (!checkLimiter.take(`${c.ctx.m.memberId}:check`)) return fail("Too many checks in a short time. Wait a few minutes and try again.");
  const r = readCreds(input);
  if (!r.ok) return r;
  try {
    return { ok: true, connection: await checkConnection(r.creds), accountId: r.creds.accountId };
  } catch (error) {
    return fail(harvestMessage(error, r.creds.token));
  }
}

async function readWorkspaceFacts(workspaceId: string): Promise<WorkspaceFacts> {
  return withSql(async (db) => {
    const ws = [workspaceId];
    const ids = async (table: string) =>
      (await db.query(`select harvest_id::text as h from public.${table} where workspace_id = $1 and harvest_id is not null`, ws)).map(
        (r) => r.h as string,
      );
    const members = await db.query(
      `select lower(email::text) as email, harvest_id::text as h, user_id, archived_at is not null as archived, name
       from public.members where workspace_id = $1 and removed_at is null`,
      ws,
    );
    const locks = await db.query("select month::text as m from public.month_locks where workspace_id = $1", ws);
    return {
      members: members.map((m) => ({
        email: m.email as string,
        harvestId: (m.h as string | null) ?? null,
        userId: (m.user_id as string | null) ?? null,
        archived: m.archived === true,
        name: m.name as string,
      })),
      lockedMonths: locks.map((r) => r.m as string),
      existing: {
        clients: await ids("clients"),
        projects: await ids("projects"),
        tasks: await ids("tasks"),
        entries: await ids("time_entries"),
      },
    };
  });
}

/**
 * Step 2: reads the whole Harvest account and the workspace, and says what the import would do
 * with these options. Writes nothing.
 */
export async function previewHarvestImport(
  slug: string,
  input: { accountId: string; token: string; options: ImportOptions },
): Promise<Result<{ preview: ImportPreview; readSeconds: number; fits: boolean; estimateSeconds: number }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  if (!previewLimiter.take(`${c.ctx.m.memberId}:preview`)) {
    return fail("Too many previews in a short time. Wait a few minutes and try again.");
  }
  const r = readCreds(input);
  if (!r.ok) return r;
  const options = readOptions(input?.options);
  if (!options) return fail("Choose the import options again.");
  const started = Date.now();
  let data;
  try {
    const connection = await checkConnection(r.creds);
    if (!connection.isAdmin) return fail(nonAdminMessage(connection));
    data = await loadHarvest(harvestSource(r.creds, { from: options.from }));
  } catch (error) {
    return fail(harvestMessage(error, r.creds.token));
  }
  const readSeconds = (Date.now() - started) / 1000;
  try {
    const selected = selectData(data, selection(options));
    const preview = buildPreview(selected.data, selected.excluded, await readWorkspaceFacts(c.ctx.m.workspaceId));
    const entries = selected.data.timeEntries.length;
    return {
      ok: true,
      preview,
      readSeconds,
      fits: fitsInRequest(readSeconds, entries),
      estimateSeconds: Math.round(readSeconds + estimatedWriteSeconds(entries)),
    };
  } catch (error) {
    console.error("Import preview failed:", error instanceof Error ? error.message : error);
    return fail("Could not read the workspace. Try again.");
  }
}

/**
 * Step 3, part one: records a running import for the caller with these options and returns its
 * id, so the screen can follow it. Refused while another import runs in the workspace.
 */
export async function startHarvestImport(slug: string, input: { options: ImportOptions }): Promise<Result<{ runId: string }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  const options = readOptions(input?.options);
  if (!options) return fail("Choose the import options again.");
  try {
    const runId = await withSql((db) =>
      createRun(db, { workspaceId: c.ctx.m.workspaceId, memberId: c.ctx.m.memberId }, randomUUID(), options),
    );
    return { ok: true, runId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/already running/.test(message)) return fail("An import is already running in this workspace. Wait for it to finish.");
    if (message === NOT_SET_UP) return fail(NOT_SET_UP);
    console.error("Could not record the import", message);
    return fail("Could not start the import. Try again.");
  }
}

/**
 * Step 3, part two: runs the import recorded by startHarvestImport, with the options stored on
 * that row. Reads Harvest first, then writes everything in one transaction and compares the
 * workspace with Harvest before it commits; on any error nothing is written.
 */
export async function runHarvestImport(
  slug: string,
  input: { accountId: string; token: string; runId: string },
): Promise<Result<{ summary: RunSummary }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  const r = readCreds(input);
  if (!r.ok) return r;
  if (!isId(input?.runId)) return fail("Start the import again.");
  const url = process.env.DATABASE_URL;
  if (!url) return fail(NOT_SET_UP);
  const scope: RunScope = { runId: input.runId, workspaceId: c.ctx.m.workspaceId, memberId: c.ctx.m.memberId };
  const token = r.creds.token;

  // The progress row is written through its own connection: the import's transaction hides its
  // writes until it commits.
  const progressSql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const tracker: TrackerDb = {
    query: async (q, params) => [...(await progressSql.unsafe(q, params as never[]))] as Record<string, unknown>[],
  };
  const track = async (columns: Parameters<typeof updateRun>[2]) => {
    try {
      await updateRun(tracker, scope, columns);
    } catch (e) {
      console.error("Could not record import progress", e instanceof Error ? e.message : e);
    }
  };
  const failRun = async (message: string) => {
    await track({ status: "failed", finished_at: new Date(), error: message });
    return fail(message);
  };

  let options: ImportOptions;
  try {
    if (!(await claimRun(tracker, scope))) {
      await progressSql.end();
      return fail("This import was already started or has stopped. Start it again.");
    }
    const [row] = await tracker.query("select options from public.import_runs where id = $1 and workspace_id = $2", [
      scope.runId,
      scope.workspaceId,
    ]);
    const stored = readOptions(row?.options);
    if (!stored) {
      const out = await failRun("The import options were not recorded. Start the import again.");
      await progressSql.end();
      return out;
    }
    options = stored;
  } catch (e) {
    console.error("Could not read the import row", e instanceof Error ? e.message : e);
    await progressSql.end();
    return fail("Could not start the import. Try again.");
  }

  const steps = importSteps({ readsHarvest: true, reconcile: true });
  const started = Date.now();
  try {
    // Read Harvest before opening the transaction, so no transaction waits on Harvest.
    let data;
    try {
      const connection = await checkConnection(r.creds);
      if (!connection.isAdmin) return await failRun(nonAdminMessage(connection));
      data = await loadHarvest(harvestSource(r.creds, { from: options.from }), undefined, (name, records, step) =>
        track(phaseColumns({ kind: "read", name, records, step, steps })),
      );
    } catch (error) {
      return await failRun(harvestMessage(error, token));
    }
    const readSeconds = (Date.now() - started) / 1000;
    const entriesRead = selectData(data, selection(options)).data.timeEntries.length;
    if (!fitsInRequest(readSeconds, entriesRead)) {
      return await failRun(
        `This account has ${entriesRead.toLocaleString("en-US")} time entries to import, more than the import screen ` +
          `writes within its ${BUDGET_SECONDS}-second limit, so nothing was saved. Choose a later earliest date, ` +
          "or ask the person who runs this installation to import with the command line (pnpm harvest:import).",
      );
    }

    const session = await openImportSession(sessionUrl(url, process.env.IMPORT_DATABASE_URL));
    const writeStarted = Date.now();
    // The write phases run in WRITE_PHASES order; the one after the last finished phase failed.
    let lastPhase: string | null = null;
    try {
      const result = await runImport(session.db, c.ctx.m.workspaceId, data, {
        dryRun: false,
        reconcile: true,
        actorMemberId: c.ctx.m.memberId,
        select: selection(options),
        onPhase: (p) => {
          lastPhase = p.name;
          return track(phaseColumns({ ...p, step: p.step + READ_PHASES.length, steps } as typeof p));
        },
      });
      const summary: RunSummary = {
        options,
        tables: IMPORT_TABLES.map((table) => ({ table, counts: result.tables[table] })),
        excluded: result.excluded,
        skipped: {
          closedMonth: result.skippedLocked,
          zeroHours: result.skippedZeroHours,
          runningTimers: result.skippedRunning,
          other: result.skippedInvalid,
        },
        overOneDay: result.overOneDay,
        entriesRead,
        readSeconds: Math.round(readSeconds * 10) / 10,
        writeSeconds: Math.round(((Date.now() - writeStarted) / 1000) * 10) / 10,
        comparison: result.reconciliation ? compactReconciliation(result.reconciliation) : null,
      };
      await track({ status: "finished", finished_at: new Date(), summary });
      refresh();
      return { ok: true, summary };
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { afterPhase: lastPhase });
    } finally {
      await session.close();
    }
  } catch (error) {
    if (error instanceof ImportBusyError) return await failRun("Another import is running in this workspace. Wait for it to finish.");
    if (error instanceof WorkspacePendingDeletionError) {
      return await failRun("This workspace is scheduled for deletion and is read-only. Nothing was saved.");
    }
    const message = redactToken(error instanceof Error ? error.message : String(error), token);
    console.error("Harvest import failed:", message);
    if (/connection (changed|closed)|terminat|ECONNRESET/i.test(message)) {
      return await failRun("The database connection dropped during the import, so nothing was saved. Run the import again.");
    }
    if (/statement timeout|canceling statement/i.test(message)) {
      return await failRun("The database took too long to write the import, so nothing was saved. Run the import again.");
    }
    const after = (error as { afterPhase?: string | null })?.afterPhase;
    const failedPhase = after ? WRITE_PHASES[(WRITE_PHASES as readonly string[]).indexOf(after) + 1] : WRITE_PHASES[0];
    const where = failedPhase ? `while writing ${phaseLabel(failedPhase).toLowerCase()}` : "while comparing with Harvest";
    if (/out of range|too long|value too large/i.test(message)) {
      return await failRun(
        `The import stopped ${where} because a value in Harvest is too large to store, such as a budget of millions of hours, ` +
          "so nothing was saved. Correct the value in Harvest and run the import again.",
      );
    }
    return await failRun(
      `The import stopped ${where} with a database error, so nothing was saved. Run it again; if it stops at the same step, ` +
        "ask the person who runs this installation to check the server log for \"Harvest import failed\".",
    );
  } finally {
    await progressSql.end();
  }
}

/** Step 4: moves imported tasks' entries onto the standard list, or keeps tasks in a group. */
export async function applyTaskMapping(slug: string, rows: TaskMappingRow[]): Promise<Result<{ moved: number; merged: number; kept: number }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 2000) return fail("Choose a task for each imported task.");
  const mapping = [];
  for (const row of rows) {
    if (!isId(row?.taskId) || !["client", "internal", "time_off"].includes(row?.kind)) return fail("Reload the page and try again.");
    const target = isId(row.targetId) ? row.targetId : null;
    const keep = isId(row.keepGroupId) ? row.keepGroupId : null;
    if ((target === null) === (keep === null)) return fail("Choose a standard task or a group for each imported task.");
    mapping.push({ task_id: row.taskId, kind: row.kind, target_id: target, keep_group_id: keep });
  }
  const { data, error } = await c.ctx.db.rpc("apply_task_mapping", { ws: c.ctx.m.workspaceId, mapping });
  if (error) return fail(dbMessage(error));
  const d = data as { entries_moved: number; tasks_merged: number; tasks_kept: number };
  refresh();
  return { ok: true, moved: d.entries_moved, merged: d.tasks_merged, kept: d.tasks_kept };
}

/** Puts the latest task mapping back exactly as it was. */
export async function undoTaskMapping(slug: string): Promise<Result<{ restored: number }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  const { data, error } = await c.ctx.db.rpc("undo_task_mapping", { ws: c.ctx.m.workspaceId });
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, restored: (data as { entries_restored: number }).entries_restored };
}

/** Keeps the task mapping: the option to undo it goes away. */
export async function dismissTaskMapping(slug: string): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const c = await owner(slug);
  if (!c.ok) return c;
  const { error } = await c.ctx.db.rpc("dismiss_task_mapping", { ws: c.ctx.m.workspaceId });
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true };
}
