"use server";

import { refresh } from "next/cache";
import { renewalStart, type Renewal } from "@/domain/contracts";
import { context, dbMessage, fail, isDate, isId, NO_PERMISSION, type Result } from "./act";

// Contract actions. Each writes with the caller's own client, so row-level security limits them
// to owners, admins and a manager on projects they manage (migration 0015).

export type ContractInput = {
  startsOn: string;
  /** Empty for an open-ended contract. */
  endsOn: string;
  renewal: Renewal;
  /** Auto renewal only; typed text. */
  renewalTermMonths: string;
  noticeDays: string;
  ownerMemberId: string | null;
  notes: string;
  documentUrl: string;
};

type ContractRow = {
  starts_on: string;
  ends_on: string | null;
  renewal: Renewal;
  renewal_term_months: number | null;
  notice_days: number;
  owner_member_id: string | null;
  notes: string;
  document_url: string | null;
};

const RENEWALS: Renewal[] = ["auto", "manual", "none"];

function wholeNumber(text: string, min: number, max: number): number | null {
  const t = String(text ?? "").trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

function readContract(input: ContractInput): { ok: true; row: ContractRow } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return fail("Enter the contract dates.");
  if (!isDate(input.startsOn)) return fail("Enter a start date.");
  const endsOn = String(input.endsOn ?? "").trim();
  if (endsOn && !isDate(endsOn)) return fail("Enter a real end date, or leave it empty for no end date.");
  if (endsOn && endsOn < input.startsOn) return fail("The end date is before the start date.");
  if (!RENEWALS.includes(input.renewal)) return fail("Choose how the contract renews.");
  let term: number | null = null;
  if (input.renewal === "auto") {
    if (!endsOn) return fail("A contract that renews automatically needs an end date.");
    term = wholeNumber(input.renewalTermMonths, 1, 120);
    if (term === null) return fail("Enter the renewal term in months, from 1 to 120.");
  }
  const notice = wholeNumber(input.noticeDays, 0, 730);
  if (notice === null) return fail("Enter the notice period in days, from 0 to 730.");
  if (input.ownerMemberId !== null && input.ownerMemberId !== "" && !isId(input.ownerMemberId)) return fail("Choose a responsible person.");
  const notes = String(input.notes ?? "").trim();
  if (notes.length > 4000) return fail("Keep the notes under 4,000 characters.");
  const url = String(input.documentUrl ?? "").trim();
  if (url) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.protocol !== "https:" || url.length > 2048 || /[\s"'<>\\]/.test(url)) {
      return fail("Enter the agreement link as an https:// address.");
    }
  }
  return {
    ok: true,
    row: {
      starts_on: input.startsOn,
      ends_on: endsOn || null,
      renewal: input.renewal,
      renewal_term_months: term,
      notice_days: notice,
      owner_member_id: input.ownerMemberId || null,
      notes,
      document_url: url || null,
    },
  };
}

/** Adds a contract to the project, or saves changes to contractId. */
export async function saveContract(slug: string, projectId: string, input: ContractInput, contractId?: string): Promise<Result<{ id: string }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  if (contractId !== undefined && !isId(contractId)) return fail("Choose a contract.");
  const r = readContract(input);
  if (!r.ok) return r;

  if (contractId) {
    const { data, error } = await db
      .from("project_contracts")
      .update(r.row)
      .eq("workspace_id", m.workspaceId)
      .eq("project_id", projectId)
      .eq("id", contractId)
      .select("id");
    if (error) return fail(dbMessage(error, "Another contract on this project starts on that date."));
    if (!data?.length) return fail(NO_PERMISSION);
    refresh();
    return { ok: true, id: contractId };
  }

  const { data, error } = await db
    .from("project_contracts")
    .insert({ workspace_id: m.workspaceId, project_id: projectId, ...r.row })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, "Another contract on this project starts on that date."));
  refresh();
  return { ok: true, id: data.id as string };
}

/** Records the next contract after fromId, which must be the project's current contract. */
export async function renewContract(slug: string, fromId: string, input: ContractInput): Promise<Result<{ id: string }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(fromId)) return fail("Choose a contract.");
  const r = readContract(input);
  if (!r.ok) return r;
  const { data: prev, error: readError } = await db
    .from("project_contracts")
    .select("project_id, ends_on")
    .eq("workspace_id", m.workspaceId)
    .eq("id", fromId)
    .maybeSingle();
  if (readError) return fail(dbMessage(readError));
  if (!prev) return fail(NO_PERMISSION);
  if (prev.ends_on && r.row.starts_on <= (prev.ends_on as string)) {
    return fail(`The renewal starts after the current contract ends. Choose ${renewalStart(prev.ends_on as string)} or later.`);
  }
  const { data, error } = await db
    .from("project_contracts")
    .insert({ workspace_id: m.workspaceId, project_id: prev.project_id, renewed_from: fromId, ...r.row })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error, "This contract is already renewed."));
  refresh();
  return { ok: true, id: data.id as string };
}

/** Ends the contract on endsOn: sets the end date and stops it from renewing. */
export async function endContract(slug: string, contractId: string, endsOn: string): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(contractId)) return fail("Choose a contract.");
  if (!isDate(endsOn)) return fail("Enter the last day of the contract.");
  const { data: row, error: readError } = await db
    .from("project_contracts")
    .select("starts_on")
    .eq("workspace_id", m.workspaceId)
    .eq("id", contractId)
    .maybeSingle();
  if (readError) return fail(dbMessage(readError));
  if (!row) return fail(NO_PERMISSION);
  if (endsOn < (row.starts_on as string)) return fail("The end date is before the contract starts.");
  const { data, error } = await db
    .from("project_contracts")
    .update({ ends_on: endsOn, renewal: "none", renewal_term_months: null })
    .eq("workspace_id", m.workspaceId)
    .eq("id", contractId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}
