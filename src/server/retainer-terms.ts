"use server";

// The Retainer terms table (Reports > Retainers > Retainer terms): every active retainer with the
// terms that apply now, edited in place, so the fees of many retainers can be entered in one
// sitting, such as after a Harvest import (Harvest stores no monthly fee).
//
// A row edits the retainer's latest terms row: the one that applies from its start month on. A
// retainer with no terms gets its first row. Earlier terms rows keep the months they cover; a
// change from a later month (Change terms) stays on the project's Terms tab.
// Owner and admin edit every row; a manager edits the retainers they manage (row-level security,
// app.can_edit_project) and sees the others read-only.

import { refresh } from "next/cache";
import { addMonths, monthOf } from "@/domain/reports/dates";
import { parseHours, parseOptionalMoney } from "@/domain/money";
import { todayIn } from "@/domain/week";
import { atLeast, context, dbMessage, fail, isId, monthStart, NO_PERMISSION, type Result } from "./act";
import { logoUrl } from "./logos/url";
import { loadWorkspace } from "./time-data";

export type RetainerTermsRow = {
  projectId: string;
  projectName: string;
  clientName: string;
  clientLogoUrl: string | null;
  /** The latest terms row, or null when the retainer has none. */
  termsId: string | null;
  /** "YYYY-MM-01". */
  startMonth: string | null;
  /** The month before which the start month may not move: the previous terms row's start, or null. */
  earliestStart: string | null;
  monthlyMinutes: number | null;
  monthlyFeeCents: number | null;
  /** Later terms rows exist after the current month (the row shown is a future change). */
  scheduled: boolean;
  canEdit: boolean;
};

export type RetainerTermsTable = { rows: RetainerTermsRow[]; currentMonth: string };

type TermsRead = { id: string; project_id: string; effective_from: string; monthly_minutes: number; monthly_fee_cents: number | null };

export async function loadRetainerTerms(slug: string): Promise<Result<{ table: RetainerTermsTable }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const ws = await loadWorkspace(db, m.workspaceId);
  const currentMonth = monthOf(todayIn(ws.timezone));
  const [projects, terms, managed] = await Promise.all([
    db
      .from("projects")
      .select("id, name, client:clients!inner(name, logo_path, archived_at)")
      .eq("workspace_id", m.workspaceId)
      .eq("type", "retainer")
      .is("archived_at", null),
    db
      .from("retainer_terms")
      .select("id, project_id, effective_from, monthly_minutes, monthly_fee_cents")
      .eq("workspace_id", m.workspaceId)
      .order("effective_from"),
    db.from("project_members").select("project_id").eq("member_id", m.memberId).eq("is_manager", true),
  ]);
  for (const r of [projects, terms, managed]) if (r.error) return fail("The retainer terms could not be loaded. Try again.");

  const editsAll = atLeast(m.role, "admin");
  const manages = new Set((managed.data ?? []).map((r) => r.project_id as string));
  const byProject = new Map<string, TermsRead[]>();
  for (const t of (terms.data ?? []) as TermsRead[]) byProject.set(t.project_id, [...(byProject.get(t.project_id) ?? []), t]);

  type P = { id: string; name: string; client: { name: string; logo_path: string | null; archived_at: string | null } };
  const rows: RetainerTermsRow[] = ((projects.data ?? []) as unknown as P[])
    .filter((p) => p.client.archived_at === null)
    .map((p) => {
      const list = byProject.get(p.id) ?? [];
      const latest = list.at(-1) ?? null;
      const previous = list.length > 1 ? list.at(-2)! : null;
      const start = latest ? String(latest.effective_from).slice(0, 10) : null;
      return {
        projectId: p.id,
        projectName: p.name,
        clientName: p.client.name,
        clientLogoUrl: logoUrl(p.client.logo_path),
        termsId: latest?.id ?? null,
        startMonth: start,
        earliestStart: previous ? addMonths(String(previous.effective_from).slice(0, 10), 1) : null,
        monthlyMinutes: latest ? Number(latest.monthly_minutes) : null,
        monthlyFeeCents: latest?.monthly_fee_cents === null || latest?.monthly_fee_cents === undefined ? null : Number(latest.monthly_fee_cents),
        scheduled: start !== null && start > currentMonth && list.length > 1,
        canEdit: editsAll || manages.has(p.id),
      };
    })
    .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.projectName.localeCompare(b.projectName));
  return { ok: true, table: { rows, currentMonth } };
}

export type RetainerTermsPatch = {
  /** As typed: "40", "7.5", "7:30". */
  monthlyHours: string;
  /** As typed; empty for no fee. */
  monthlyFee: string;
  /** "YYYY-MM" or "YYYY-MM-01". */
  startMonth: string;
};

/**
 * Saves one row of the table: updates the retainer's latest terms row, or adds its first one.
 * Rollover stays as it is (none for a new row).
 */
export async function saveRetainerTerms(slug: string, projectId: string, patch: RetainerTermsPatch): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a retainer.");
  const month = monthStart(patch?.startMonth ?? "");
  if (!month) return fail("Choose a start month.");
  const hours = parseHours(patch.monthlyHours ?? "", 2000);
  if (!hours.ok) return fail(`Monthly hours: ${hours.error}.`);
  const fee = parseOptionalMoney(patch.monthlyFee ?? "");
  if (!fee.ok) return fail(`Monthly fee: ${fee.error}.`);

  const { data: project, error: projectError } = await db
    .from("projects")
    .select("type")
    .eq("workspace_id", m.workspaceId)
    .eq("id", projectId)
    .maybeSingle();
  if (projectError) return fail(dbMessage(projectError));
  if (project?.type !== "retainer") return fail("Only a retainer has terms.");

  const { data: list, error: readError } = await db
    .from("retainer_terms")
    .select("id, effective_from")
    .eq("project_id", projectId)
    .order("effective_from", { ascending: false })
    .limit(2);
  if (readError) return fail(dbMessage(readError));
  const [latest, previous] = (list ?? []) as { id: string; effective_from: string }[];
  if (previous && month <= String(previous.effective_from).slice(0, 10)) {
    return fail("Choose a start month after the earlier terms begin.");
  }

  const row = { effective_from: month, monthly_minutes: hours.value, monthly_fee_cents: fee.value };
  if (latest) {
    const { data, error } = await db.from("retainer_terms").update(row).eq("id", latest.id).select("id");
    if (error) return fail(dbMessage(error));
    if (!data?.length) return fail(NO_PERMISSION);
  } else {
    const { data, error } = await db
      .from("retainer_terms")
      .insert({ workspace_id: m.workspaceId, project_id: projectId, rollover_months: 0, ...row })
      .select("id");
    if (error) return fail(dbMessage(error, NO_PERMISSION));
    if (!data?.length) return fail(NO_PERMISSION);
  }
  refresh();
  return { ok: true };
}
