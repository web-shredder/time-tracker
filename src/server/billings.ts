"use server";

import { refresh } from "next/cache";
import { addMonths, monthOf } from "@/domain/reports/dates";
import type { ProjectType } from "@/domain/reports/filter";
import { MAX_CENTS } from "@/domain/money";
import { todayIn } from "@/domain/week";
import { context, dbMessage, fail, isId, NO_PERMISSION, type Ctx, type Result } from "./act";
import { loadWorkspace } from "./time-data";

// Amounts billed per project per month (migration 0036). Owners and admins write them; owners,
// admins and a manager of the project read them. Writes go through the caller's own client, so
// row-level security decides. A month that is closed for time still takes a billed amount.

export type BillingCell = {
  projectId: string;
  /** YYYY-MM-01. */
  month: string;
  /** Whole cents, 0 or more; null removes the month's billed amount. */
  amountCents: number | null;
  note?: string;
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])-01$/;
const MAX_CELLS = 400;
const MAX_NOTE = 500;

function checkCell(c: BillingCell): string | null {
  if (!c || !isId(c.projectId)) return "Choose a project.";
  if (typeof c.month !== "string" || !MONTH.test(c.month)) return "Choose a month.";
  if (c.amountCents !== null && (!Number.isSafeInteger(c.amountCents) || c.amountCents < 0 || c.amountCents > MAX_CENTS)) {
    return "Enter an amount from $0 to $10,000,000.";
  }
  if (c.note !== undefined && (typeof c.note !== "string" || c.note.length > MAX_NOTE)) return `Keep the note under ${MAX_NOTE} characters.`;
  return null;
}

async function write(ctx: Ctx, cells: BillingCell[]): Promise<Result> {
  const ws = ctx.m.workspaceId;
  const set = cells.filter((c) => c.amountCents !== null);
  const clear = cells.filter((c) => c.amountCents === null);
  if (set.length) {
    // Existing rows are updated (amount, and the note when the cell carries one); new ones are
    // inserted. The table grants update on amount_cents and note only, so no upsert.
    const { data: existing, error: readError } = await ctx.db
      .from("project_billings")
      .select("project_id, month")
      .eq("workspace_id", ws)
      .in("project_id", [...new Set(set.map((c) => c.projectId))])
      .in("month", [...new Set(set.map((c) => c.month))]);
    if (readError) return fail(dbMessage(readError));
    const has = new Set((existing ?? []).map((r) => `${r.project_id}|${String(r.month).slice(0, 10)}`));
    const inserts = set.filter((c) => !has.has(`${c.projectId}|${c.month}`));
    if (inserts.length) {
      const { error } = await ctx.db.from("project_billings").insert(
        inserts.map((c) => ({
          workspace_id: ws,
          project_id: c.projectId,
          month: c.month,
          amount_cents: c.amountCents,
          note: (c.note ?? "").trim(),
          created_by: ctx.m.memberId,
        })),
      );
      if (error) return fail(dbMessage(error, "That month already has a billed amount. Reload the page."));
    }
    for (const c of set.filter((x) => has.has(`${x.projectId}|${x.month}`))) {
      const { data, error } = await ctx.db
        .from("project_billings")
        .update({ amount_cents: c.amountCents, ...(c.note !== undefined ? { note: c.note.trim() } : {}) })
        .eq("workspace_id", ws)
        .eq("project_id", c.projectId)
        .eq("month", c.month)
        .select("month");
      if (error) return fail(dbMessage(error));
      if (!data?.length) return fail(NO_PERMISSION);
    }
  }
  for (const c of clear) {
    const { error } = await ctx.db.from("project_billings").delete().eq("workspace_id", ws).eq("project_id", c.projectId).eq("month", c.month);
    if (error) return fail(dbMessage(error));
  }
  return { ok: true };
}

/** Sets (or, with amountCents null, removes) one project's billed amount for one month. Owner and admin. */
export async function setProjectBilling(slug: string, cell: BillingCell): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const invalid = checkCell(cell);
  if (invalid) return fail(invalid);
  const r = await write(c.ctx, [cell]);
  if (r.ok) refresh();
  return r;
}

/** Sets several cells at once, such as a pasted column. Owner and admin. */
export async function setBillingCells(slug: string, cells: BillingCell[]): Promise<Result<{ saved: number }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!Array.isArray(cells) || cells.length === 0) return fail("Nothing to save.");
  if (cells.length > MAX_CELLS) return fail(`Save at most ${MAX_CELLS} amounts at once.`);
  for (const cell of cells) {
    const invalid = checkCell(cell);
    if (invalid) return fail(invalid);
  }
  const r = await write(c.ctx, cells);
  if (!r.ok) return r;
  refresh();
  return { ok: true, saved: cells.length };
}

export type BillingGridProject = {
  id: string;
  name: string;
  type: ProjectType;
  clientId: string;
  clientName: string;
  groupIds: string[];
};

export type BillingGrid = {
  /** Oldest first: the current month and the 11 before it. */
  months: string[];
  currentMonth: string;
  projects: BillingGridProject[];
  /**
   * Billed amounts and notes, by "projectId|month". invoiced: the amount comes from sent invoices
   * (migration 0053), which take precedence over a typed amount (typedCents, kept underneath).
   */
  billed: Record<string, { cents: number; note: string; invoiced?: boolean; typedCents?: number | null }>;
  /** Retainers' standing fees from their terms, by "projectId|month". */
  standing: Record<string, number>;
  clients: { id: string; name: string }[];
  groups: { id: string; name: string; color: number }[];
};

/**
 * The Billing screen's grid: active client-work projects (retainer, fixed fee, hourly) by row and
 * the last 12 months by column, with the billed amounts and each retainer's standing fee. Owner
 * and admin.
 */
export async function loadBillingGrid(slug: string): Promise<Result<{ grid: BillingGrid }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const ws = await loadWorkspace(db, m.workspaceId);
  const currentMonth = monthOf(todayIn(ws.timezone));
  const months = Array.from({ length: 12 }, (_, i) => addMonths(currentMonth, i - 11));
  const [projects, billings, terms, groups, links] = await Promise.all([
    db
      .from("projects")
      .select("id, name, type, client_id, client:clients!inner(name, archived_at)")
      .eq("workspace_id", m.workspaceId)
      .is("archived_at", null)
      .in("type", ["retainer", "fixed_fee", "hourly"]),
    db.from("project_billings").select("*").eq("workspace_id", m.workspaceId).gte("month", months[0]).lte("month", currentMonth),
    db.from("retainer_terms").select("project_id, effective_from, monthly_fee_cents").eq("workspace_id", m.workspaceId).order("effective_from"),
    db.from("project_groups").select("id, name, color").eq("workspace_id", m.workspaceId).is("archived_at", null).order("sort_order"),
    db.from("project_group_links").select("group_id, project_id").eq("workspace_id", m.workspaceId),
  ]);
  for (const r of [projects, billings, terms, groups, links]) if (r.error) return fail("The billing grid could not be loaded. Try again.");

  const groupsOf = new Map<string, string[]>();
  for (const l of links.data ?? []) groupsOf.set(l.project_id as string, [...(groupsOf.get(l.project_id as string) ?? []), l.group_id as string]);
  type P = { id: string; name: string; type: ProjectType; client_id: string; client: { name: string; archived_at: string | null } };
  const list: BillingGridProject[] = ((projects.data ?? []) as unknown as P[])
    .filter((p) => p.client.archived_at === null)
    .map((p) => ({ id: p.id, name: p.name, type: p.type, clientId: p.client_id, clientName: p.client.name, groupIds: groupsOf.get(p.id) ?? [] }))
    .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name));

  const billed: BillingGrid["billed"] = {};
  for (const b of billings.data ?? []) {
    const invoiced = b.invoiced_cents !== null && b.invoiced_cents !== undefined;
    billed[`${b.project_id}|${String(b.month).slice(0, 10)}`] = {
      cents: Number(b.amount_cents),
      note: (b.note as string) ?? "",
      ...(invoiced ? { invoiced: true, typedCents: b.typed_cents === null ? null : Number(b.typed_cents) } : {}),
    };
  }

  // The terms that apply to a month: the newest starting on or before its first day, or else the
  // first that starts inside it (as report_retainer_months chooses them).
  const termsOf = new Map<string, { from: string; fee: number | null }[]>();
  for (const t of terms.data ?? []) {
    const id = t.project_id as string;
    termsOf.set(id, [...(termsOf.get(id) ?? []), { from: String(t.effective_from).slice(0, 10), fee: t.monthly_fee_cents === null ? null : Number(t.monthly_fee_cents) }]);
  }
  const standing: BillingGrid["standing"] = {};
  for (const p of list) {
    if (p.type !== "retainer") continue;
    const ts = termsOf.get(p.id) ?? [];
    for (const month of months) {
      const next = addMonths(month, 1);
      const before = ts.filter((t) => t.from <= month).at(-1);
      const inside = ts.find((t) => t.from > month && t.from < next);
      const t = before ?? inside;
      if (t && t.fee !== null) standing[`${p.id}|${month}`] = t.fee;
    }
  }

  const clientMap = new Map(list.map((p) => [p.clientId, p.clientName]));
  return {
    ok: true,
    grid: {
      months,
      currentMonth,
      projects: list,
      billed,
      standing,
      clients: [...clientMap].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      groups: (groups.data ?? []).map((g) => ({ id: g.id as string, name: g.name as string, color: g.color as number })),
    },
  };
}

export type ProjectBillingMonth = { month: string; cents: number | null; note: string; standingCents: number | null };

/**
 * One project's billing by month for its Billing tab: the billed months, and for a retainer each
 * month of its terms from the earliest billed month or terms month (at most 24 back) to now.
 * Owner and admin, and a manager of the project (row-level security returns their rows only).
 */
export async function loadProjectBillings(slug: string, projectId: string): Promise<Result<{ months: ProjectBillingMonth[]; currentMonth: string }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(projectId)) return fail("Choose a project.");
  const { db, m } = c.ctx;
  const ws = await loadWorkspace(db, m.workspaceId);
  const currentMonth = monthOf(todayIn(ws.timezone));
  const [rows, terms] = await Promise.all([
    db.from("project_billings").select("month, amount_cents, note").eq("workspace_id", m.workspaceId).eq("project_id", projectId).order("month", { ascending: false }),
    db.from("retainer_terms").select("effective_from, monthly_fee_cents").eq("workspace_id", m.workspaceId).eq("project_id", projectId).order("effective_from"),
  ]);
  if (rows.error || terms.error) return fail("The billed amounts could not be loaded. Try again.");
  const byMonth = new Map<string, ProjectBillingMonth>();
  for (const r of rows.data ?? []) {
    const month = String(r.month).slice(0, 10);
    byMonth.set(month, { month, cents: Number(r.amount_cents), note: (r.note as string) ?? "", standingCents: null });
  }
  const ts = (terms.data ?? []).map((t) => ({ from: String(t.effective_from).slice(0, 10), fee: t.monthly_fee_cents === null ? null : Number(t.monthly_fee_cents) }));
  if (ts.length) {
    const earliest = [monthOf(ts[0].from), ...byMonth.keys()].sort()[0];
    const start = earliest > addMonths(currentMonth, -23) ? earliest : addMonths(currentMonth, -23);
    for (let month = start; month <= currentMonth; month = addMonths(month, 1)) {
      const next = addMonths(month, 1);
      const t = ts.filter((x) => x.from <= month).at(-1) ?? ts.find((x) => x.from > month && x.from < next);
      if (!t) continue;
      const row = byMonth.get(month) ?? { month, cents: null, note: "", standingCents: null };
      row.standingCents = t.fee;
      byMonth.set(month, row);
    }
  }
  return { ok: true, currentMonth, months: [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)) };
}
