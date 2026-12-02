"use server";

import { typeChangeError } from "@/domain/projects/type-change";
import { refresh } from "next/cache";
import { kindOfProjectType, type TaskKind } from "@/domain/tasks/standard";
import { parseOptionalMoney, parseHours, MAX_CENTS } from "@/domain/money";
import { readBudgetFields, type BudgetFields } from "./budget-fields";
import { atLeast, cleanName, context, dbMessage, fail, isDate, isId, monthStart, NO_PERMISSION, type Ctx, type Result } from "./act";
import { setClientWebsite } from "./clients";
import { normalizeDomain } from "./logos/hosts";
import { logoUrl } from "./logos/url";

/** A task's kind from its group record (migration 0029); a task without a group counts as client work. */
function kindOfTask(t: { group?: unknown }): TaskKind {
  const g = (Array.isArray(t.group) ? t.group[0] : t.group) as { kind?: string } | null | undefined;
  return g?.kind === "internal" ? "internal" : g?.kind === "time_off" ? "time_off" : "client";
}

export type ProjectType = "retainer" | "fixed_fee" | "hourly" | "internal" | "time_off";
const TYPES: ProjectType[] = ["retainer", "fixed_fee", "hourly", "internal", "time_off"];

export type BudgetKind = "none" | "hours" | "dollars";

/** Fields typed in the project form. Amounts arrive as typed and are parsed here. */
export type ProjectInput = {
  clientId: string;
  name: string;
  openToAll: boolean;
  /** Fixed fee and hourly only: the total fee (fixed fee) or the cap (hourly), in dollars; empty for none. */
  fee?: string;
  /** Fixed fee and hourly only: the hours budget; empty for none. */
  budgetHours?: string;
  /** "estimated" when the hours budget is an accepted estimate from the fee; otherwise "set". */
  budgetSource?: "set" | "estimated";
  /** Older form of the budget: one of hours or dollars. Used when fee and budgetHours are both left out. */
  budgetKind?: BudgetKind;
  budget?: string;
  startsOn?: string;
  endsOn?: string;
};

export type NewProjectInput = ProjectInput & {
  type: ProjectType;
  /** Retainer only. */
  terms?: TermsInput;
};

export type TermsInput = {
  /** "2026-11" or "2026-11-01". */
  startMonth: string;
  monthlyHours: string;
  monthlyFee: string;
  rolloverMonths: number;
};

type ProjectRow = {
  client_id: string;
  name: string;
  open_to_all: boolean;
  budget_minutes: number | null;
  budget_minutes_source: "set" | "estimated" | null;
  budget_cents: number | null;
  starts_on: string | null;
  ends_on: string | null;
};

function readProject(input: ProjectInput, type: ProjectType): { ok: true; row: ProjectRow } | { ok: false; error: string } {
  if (!isId(input?.clientId)) return fail("Choose a client.");
  const name = cleanName(input.name, "project name");
  if (!name.ok) return name;

  let budget: BudgetFields = { budgetMinutes: null, budgetSource: null, budgetCents: null, startsOn: null, endsOn: null };

  if (type === "fixed_fee" || type === "hourly") {
    if (input.fee === undefined && input.budgetHours === undefined && input.budgetKind !== undefined) {
      // The older form: one budget, in hours or in dollars.
      const kind = input.budgetKind;
      if (kind !== "none" && kind !== "hours" && kind !== "dollars") return fail("Choose a budget type.");
      const legacy = readBudgetFields(
        { fee: kind === "dollars" ? input.budget : "", budgetHours: kind === "hours" ? input.budget : "", startsOn: input.startsOn, endsOn: input.endsOn },
        type,
      );
      if (!legacy.ok) return fail(legacy.error.replace(/^(Total fee|Cap|Hours budget):/, "Budget:"));
      budget = legacy.value;
    } else {
      const b = readBudgetFields(input, type);
      if (!b.ok) return b;
      budget = b.value;
    }
  }

  return {
    ok: true,
    row: {
      client_id: input.clientId,
      name: name.value,
      open_to_all: input.openToAll === true,
      budget_minutes: budget.budgetMinutes,
      budget_minutes_source: budget.budgetSource,
      budget_cents: budget.budgetCents,
      starts_on: budget.startsOn,
      ends_on: budget.endsOn,
    },
  };
}

type TermsRow = { effective_from: string; monthly_minutes: number; monthly_fee_cents: number | null; rollover_months: number };

function readTerms(input: TermsInput | undefined): { ok: true; row: TermsRow } | { ok: false; error: string } {
  if (!input) return fail("Enter the retainer's monthly hours and start month.");
  const month = monthStart(input.startMonth);
  if (!month) return fail("Choose a start month.");
  const hours = parseHours(input.monthlyHours ?? "", 2000);
  if (!hours.ok) return fail(`Monthly hours: ${hours.error}.`);
  const fee = parseOptionalMoney(input.monthlyFee ?? "");
  if (!fee.ok) return fail(`Monthly fee: ${fee.error}.`);
  const rollover = Number(input.rolloverMonths ?? 0);
  if (!Number.isInteger(rollover) || rollover < 0 || rollover > 3) return fail("Choose a rollover of none or 1 to 3 months.");
  return {
    ok: true,
    row: { effective_from: month, monthly_minutes: hours.value, monthly_fee_cents: fee.value, rollover_months: rollover },
  };
}

export async function createProject(slug: string, input: NewProjectInput): Promise<Result<{ id: string }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!TYPES.includes(input?.type)) return fail("Choose a project type.");
  const p = readProject(input, input.type);
  if (!p.ok) return p;
  const terms = input.type === "retainer" ? readTerms(input.terms) : null;
  if (terms && !terms.ok) return terms;

  const { data, error } = await db
    .from("projects")
    .insert({ workspace_id: m.workspaceId, type: input.type, ...p.row })
    .select("id")
    .single();
  if (error) return fail(dbMessage(error));
  const id = data.id as string;

  const undo = async (message: string) => {
    await db.from("projects").delete().eq("id", id);
    return fail(message);
  };

  if (terms?.ok) {
    const { error: termsError } = await db
      .from("retainer_terms")
      .insert({ workspace_id: m.workspaceId, project_id: id, ...terms.row });
    if (termsError) return undo(dbMessage(termsError));
  }

  // A new project receives the standard list for its kind (client work, internal or time off).
  // A workspace without a standard list keeps the older rule: the tasks marked "added to new projects".
  const { data: allTasks, error: tasksError } = await db
    .from("tasks")
    .select("id, billable_default, add_to_new_projects, is_standard, task_group, group:task_groups!tasks_group_fkey(kind)")
    .eq("workspace_id", m.workspaceId)
    .is("archived_at", null);
  if (tasksError) return undo(dbMessage(tasksError));
  const kind = kindOfProjectType(input.type);
  const standard = (allTasks ?? []).filter((t) => t.is_standard);
  const tasks = standard.length
    ? standard.filter((t) => kindOfTask(t) === kind)
    : (allTasks ?? []).filter((t) => t.add_to_new_projects);
  if (tasks.length) {
    const nonBillable = kind !== "client";
    const { error: ptError } = await db.from("project_tasks").insert(
      tasks.map((t) => ({
        project_id: id,
        task_id: t.id,
        workspace_id: m.workspaceId,
        billable: nonBillable ? false : t.billable_default,
      })),
    );
    if (ptError) return undo(dbMessage(ptError));
  }

  refresh();
  return { ok: true, id };
}

export async function updateProject(slug: string, id: string, input: ProjectInput): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(id)) return fail("Choose a project.");
  const { data: current, error: readError } = await db
    .from("projects")
    .select("type")
    .eq("workspace_id", m.workspaceId)
    .eq("id", id)
    .maybeSingle();
  if (readError) return fail(dbMessage(readError));
  if (!current) return fail("That project no longer exists.");
  const p = readProject(input, current.type as ProjectType);
  if (!p.ok) return p;

  const { data, error } = await db
    .from("projects")
    .update(p.row)
    .eq("workspace_id", m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/**
 * Changes a project's type between retainer, fixed fee and hourly (typeChangeError). Owner and
 * admin. A project that becomes a retainer drops its budget and dates, which a retainer does not
 * have; its monthly terms are added on the Terms tab or in the same assistant proposal.
 */
export async function changeProjectType(slug: string, id: string, type: ProjectType): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(id)) return fail("Choose a project.");
  const { data: current, error: readError } = await db.from("projects").select("type").eq("workspace_id", m.workspaceId).eq("id", id).maybeSingle();
  if (readError) return fail(dbMessage(readError));
  if (!current) return fail("That project no longer exists.");
  const refused = typeChangeError(m.role, current.type as string, type);
  if (refused) return fail(refused);
  if (current.type === type) return { ok: true };
  const { data, error } = await db
    .from("projects")
    .update({ type, ...(type === "retainer" ? { budget_minutes: null, budget_cents: null, starts_on: null, ends_on: null } : {}) })
    .eq("workspace_id", m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/** Archives the project, or restores it when archived is false. Its entries stay. */
export async function archiveProject(slug: string, id: string, archived = true): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a project.");
  const { data, error } = await c.ctx.db
    .from("projects")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("workspace_id", c.ctx.m.workspaceId)
    .eq("id", id)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

/** Makes the project's task list exactly these tasks, each with its billable flag. */
export async function setProjectTasks(
  slug: string,
  projectId: string,
  tasks: { taskId: string; billable: boolean }[],
): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  if (!Array.isArray(tasks) || tasks.some((t) => !isId(t?.taskId))) return fail("Choose tasks from the list.");
  if (new Set(tasks.map((t) => t.taskId)).size !== tasks.length) return fail("A task is listed twice.");

  const { data: existing, error: readError } = await db
    .from("project_tasks")
    .select("task_id, billable")
    .eq("workspace_id", m.workspaceId)
    .eq("project_id", projectId);
  if (readError) return fail(dbMessage(readError));

  const wanted = new Set(tasks.map((t) => t.taskId));
  const removed = (existing ?? []).filter((r) => !wanted.has(r.task_id as string)).map((r) => r.task_id as string);
  if (removed.length) {
    const { data, error } = await db
      .from("project_tasks")
      .delete()
      .eq("project_id", projectId)
      .in("task_id", removed)
      .select("task_id");
    if (error) return fail(dbMessage(error));
    if ((data?.length ?? 0) !== removed.length) return fail(NO_PERMISSION);
  }

  const before = new Map((existing ?? []).map((r) => [r.task_id as string, r.billable as boolean | null]));
  const changed = tasks.filter((t) => before.get(t.taskId) !== (t.billable === true));
  if (changed.length) {
    const { data, error } = await db
      .from("project_tasks")
      .upsert(
        changed.map((t) => ({
          project_id: projectId,
          task_id: t.taskId,
          workspace_id: m.workspaceId,
          billable: t.billable === true,
        })),
        { onConflict: "project_id,task_id" },
      )
      .select("task_id");
    if (error) return fail(dbMessage(error));
    if ((data?.length ?? 0) !== changed.length) return fail(NO_PERMISSION);
  }

  refresh();
  return { ok: true };
}

/**
 * Makes the project's people exactly these rows. isManager changes need an owner or admin.
 * A person on the project only through a team (project_members.direct false) is listed like
 * anyone else; removing their row is refused by the screen, and if it is removed the database
 * keeps them through the team (migration 0026).
 * rateCents is the person's billable rate on this project, or null to use the project rate or
 * their default.
 */
export async function setProjectMembers(
  slug: string,
  projectId: string,
  rows: { memberId: string; isManager: boolean; rateCents: number | null }[],
): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  if (!Array.isArray(rows) || rows.some((r) => !isId(r?.memberId))) return fail("Choose people from the list.");
  if (new Set(rows.map((r) => r.memberId)).size !== rows.length) return fail("A person is listed twice.");
  for (const r of rows) {
    if (r.rateCents !== null && (!Number.isInteger(r.rateCents) || r.rateCents < 0 || r.rateCents > MAX_CENTS)) {
      return fail("Enter each rate as a dollar amount, like 150.");
    }
  }
  const canSetManager = atLeast(m.role, "admin");

  const [{ data: existing, error: e1 }, { data: rates, error: e2 }] = await Promise.all([
    db.from("project_members").select("member_id, is_manager").eq("workspace_id", m.workspaceId).eq("project_id", projectId),
    db.from("project_member_rates").select("member_id, rate_cents").eq("workspace_id", m.workspaceId).eq("project_id", projectId),
  ]);
  if (e1) return fail(dbMessage(e1));
  if (e2) return fail(dbMessage(e2));

  const before = new Map((existing ?? []).map((r) => [r.member_id as string, r.is_manager as boolean]));
  const rateBefore = new Map((rates ?? []).map((r) => [r.member_id as string, r.rate_cents as number]));
  const wanted = new Map(rows.map((r) => [r.memberId, r]));

  const removed = [...before.keys()].filter((id) => !wanted.has(id));
  const added = rows.filter((r) => !before.has(r.memberId));
  const flagChanged = rows.filter((r) => before.has(r.memberId) && before.get(r.memberId) !== (r.isManager === true));

  if (!canSetManager) {
    if (flagChanged.length || added.some((r) => r.isManager) || removed.some((id) => before.get(id))) {
      return fail("Only an owner or admin can change who manages a project.");
    }
  }

  if (removed.length) {
    const { data, error } = await db
      .from("project_members")
      .delete()
      .eq("project_id", projectId)
      .in("member_id", removed)
      .select("member_id");
    if (error) return fail(dbMessage(error));
    if ((data?.length ?? 0) !== removed.length) return fail(NO_PERMISSION);
  }

  if (added.length) {
    const { error } = await db.from("project_members").insert(
      added.map((r) => ({
        project_id: projectId,
        member_id: r.memberId,
        workspace_id: m.workspaceId,
        is_manager: r.isManager === true,
      })),
    );
    if (error) return fail(dbMessage(error, "That person is already on the project."));
  }

  for (const r of flagChanged) {
    const { data, error } = await db
      .from("project_members")
      // A manager is always on the project directly, so removing a team never removes them.
      .update(r.isManager === true ? { is_manager: true, direct: true } : { is_manager: false })
      .eq("project_id", projectId)
      .eq("member_id", r.memberId)
      .select("member_id");
    if (error) return fail(dbMessage(error));
    if (!data?.length) return fail(NO_PERMISSION);
  }

  const rateUpserts = rows.filter((r) => r.rateCents !== null && rateBefore.get(r.memberId) !== r.rateCents);
  const rateDeletes = rows.filter((r) => r.rateCents === null && rateBefore.has(r.memberId)).map((r) => r.memberId);
  if (rateUpserts.length) {
    const { data, error } = await db
      .from("project_member_rates")
      .upsert(
        rateUpserts.map((r) => ({
          project_id: projectId,
          member_id: r.memberId,
          workspace_id: m.workspaceId,
          rate_cents: r.rateCents,
        })),
        { onConflict: "project_id,member_id" },
      )
      .select("member_id");
    if (error) return fail(dbMessage(error));
    if ((data?.length ?? 0) !== rateUpserts.length) return fail(NO_PERMISSION);
  }
  if (rateDeletes.length) {
    const { error } = await db
      .from("project_member_rates")
      .delete()
      .eq("project_id", projectId)
      .in("member_id", rateDeletes);
    if (error) return fail(dbMessage(error));
  }

  refresh();
  return { ok: true };
}

/** Adds a terms row from its start month. Earlier months keep the terms that applied to them. */
export async function addRetainerTerms(slug: string, projectId: string, input: TermsInput): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  const t = readTerms(input);
  if (!t.ok) return t;

  const { data: project } = await db
    .from("projects")
    .select("type")
    .eq("workspace_id", m.workspaceId)
    .eq("id", projectId)
    .maybeSingle();
  if (project?.type !== "retainer") return fail("Only a retainer has terms.");

  const { data: latest, error: readError } = await db
    .from("retainer_terms")
    .select("effective_from")
    .eq("project_id", projectId)
    .order("effective_from", { ascending: false })
    .limit(1);
  if (readError) return fail(dbMessage(readError));
  const last = latest?.[0]?.effective_from as string | undefined;
  if (last && t.row.effective_from <= last) {
    return fail("Choose a start month after the current terms begin.");
  }

  const { error } = await db
    .from("retainer_terms")
    .insert({ workspace_id: m.workspaceId, project_id: projectId, ...t.row });
  if (error) return fail(dbMessage(error, "Terms already start in that month."));
  refresh();
  return { ok: true };
}

/** Edits the first terms row, which is allowed only while no later row exists. */
export async function updateRetainerTerms(slug: string, termsId: string, input: TermsInput): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(termsId)) return fail("Choose terms to edit.");
  const t = readTerms(input);
  if (!t.ok) return t;

  const { data: row, error: readError } = await db
    .from("retainer_terms")
    .select("project_id")
    .eq("workspace_id", m.workspaceId)
    .eq("id", termsId)
    .maybeSingle();
  if (readError) return fail(dbMessage(readError));
  if (!row) return fail(NO_PERMISSION);
  const { count } = await db
    .from("retainer_terms")
    .select("id", { count: "exact", head: true })
    .eq("project_id", row.project_id);
  if ((count ?? 0) > 1) return fail("These terms have later terms. Use Change terms instead.");

  const { data, error } = await db.from("retainer_terms").update(t.row).eq("id", termsId).select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}

// ---- One-step create: the client when new, the project, terms, rate, people, tasks and contract.

export type OneStepClient = { id: string } | { name: string; website?: string };

export type OneStepContract = {
  /** Defaults to the project's start: the retainer's start month, the start date, or today. */
  startsOn?: string;
  /** Empty for no end date. */
  endsOn: string;
  renewal: "auto" | "manual" | "none";
  /** Auto renewal only; typed text. */
  renewalTermMonths?: string;
  noticeDays: string;
};

export type OneStepProjectInput = {
  client: OneStepClient;
  name: string;
  type: ProjectType;
  openToAll?: boolean;
  /** Fixed fee and hourly only: the total fee or cap and the hours budget, as typed (see ProjectInput). */
  fee?: string;
  budgetHours?: string;
  budgetSource?: "set" | "estimated";
  /** Older form of the budget (see ProjectInput). */
  budgetKind?: BudgetKind;
  budget?: string;
  startsOn?: string;
  endsOn?: string;
  /** Retainer only. */
  terms?: TermsInput;
  /** One billable rate for the whole project, typed in dollars. Empty for none. Never a cost rate. */
  projectRate?: string;
  /** The people assigned. A manager who creates the project is added as its manager by the database. */
  people?: { memberId: string; isManager: boolean }[];
  /** The project's tasks; left out for the workspace's standard list for the project's kind. */
  tasks?: { taskId: string; billable: boolean }[];
  contract?: OneStepContract | null;
  /** Teams whose people join the project through the team. */
  teamIds?: string[];
  /** The project's groups. */
  groupIds?: string[];
};

export type OneStepResult = Result<{ id: string; clientId: string; clientCreated: boolean; clientName: string }>;

/** The tasks a new project of this type gets: the standard list for its kind, or the older "added to new projects" tasks. */
async function standardTasksFor(db: SupabaseLike, workspaceId: string, type: ProjectType) {
  const { data, error } = await db
    .from("tasks")
    .select("id, billable_default, add_to_new_projects, is_standard, task_group, group:task_groups!tasks_group_fkey(kind)")
    .eq("workspace_id", workspaceId)
    .is("archived_at", null);
  if (error) return { ok: false as const, error: dbMessage(error) };
  const kind = kindOfProjectType(type);
  const all = data ?? [];
  const standard = all.filter((t) => t.is_standard);
  const tasks = standard.length ? standard.filter((t) => kindOfTask(t) === kind) : all.filter((t) => t.add_to_new_projects);
  return { ok: true as const, tasks: tasks.map((t) => ({ taskId: t.id as string, billable: kind === "client" ? (t.billable_default as boolean) : false })) };
}

type SupabaseLike = Ctx["db"];

function readContractInput(input: OneStepContract, fallbackStart: string): { ok: true; row: Record<string, unknown> } | { ok: false; error: string } {
  const startsOn = input.startsOn && input.startsOn.trim() ? input.startsOn.trim() : fallbackStart;
  if (!isDate(startsOn)) return fail("Enter the contract's start date.");
  const endsOn = String(input.endsOn ?? "").trim();
  if (endsOn && !isDate(endsOn)) return fail("Enter a real contract end date, or leave it empty for no end date.");
  if (endsOn && endsOn < startsOn) return fail("The contract's end date is before its start date.");
  if (!["auto", "manual", "none"].includes(input.renewal)) return fail("Choose how the contract renews.");
  let term: number | null = null;
  if (input.renewal === "auto") {
    if (!endsOn) return fail("A contract that renews automatically needs an end date.");
    const t = String(input.renewalTermMonths ?? "").trim();
    term = /^\d+$/.test(t) ? Number(t) : NaN;
    if (!(term >= 1 && term <= 120)) return fail("Enter the renewal term in months, from 1 to 120.");
  }
  const n = String(input.noticeDays ?? "").trim();
  const notice = /^\d+$/.test(n) ? Number(n) : NaN;
  if (!(notice >= 0 && notice <= 730)) return fail("Enter the notice period in days, from 0 to 730.");
  return { ok: true, row: { starts_on: startsOn, ends_on: endsOn || null, renewal: input.renewal, renewal_term_months: term, notice_days: notice } };
}

/**
 * Creates the client when it is new, the project, its terms, project rate, people, tasks and
 * contract in one database transaction (public.create_project_with_client), so a failure leaves
 * nothing half-created. Owner, admin or manager. After the transaction a new client's website
 * icon is fetched as its logo; a failed fetch keeps the client without a logo.
 */
export async function createProjectWithClient(slug: string, input: OneStepProjectInput): Promise<OneStepResult> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!input || typeof input !== "object") return fail("The project could not be read. Try again.");
  if (!TYPES.includes(input.type)) return fail("Choose a project type.");

  // The client.
  let client: Record<string, unknown>;
  let website: string | null = null;
  if (input.client && "id" in input.client) {
    if (!isId(input.client.id)) return fail("Choose a client.");
    client = { client_id: input.client.id };
  } else {
    const n = cleanName(input.client?.name, "client name");
    if (!n.ok) return n;
    const raw = String(input.client?.website ?? "").trim();
    if (raw) {
      website = normalizeDomain(raw);
      if (!website) return fail("Enter a website domain, like example.com.");
    }
    client = { client: { name: n.value, website_domain: website } };
  }

  // The project's own fields, checked by the same rules as the separate New project action.
  const p = readProject({ ...input, clientId: "00000000-0000-4000-8000-000000000000", openToAll: input.openToAll === true }, input.type);
  if (!p.ok) return p;
  const terms = input.type === "retainer" ? readTerms(input.terms) : null;
  if (terms && !terms.ok) return terms;

  let rateCents: number | null = null;
  if (input.projectRate && String(input.projectRate).trim()) {
    if (input.type === "internal" || input.type === "time_off") return fail("Internal and time off projects have no rate.");
    const r = parseOptionalMoney(String(input.projectRate));
    if (!r.ok) return fail(`Project rate: ${r.error}.`);
    rateCents = r.value;
  }

  const people = Array.isArray(input.people) ? input.people : [];
  if (people.some((x) => !isId(x?.memberId))) return fail("Choose people from the list.");
  if (new Set(people.map((x) => x.memberId)).size !== people.length) return fail("A person is listed twice.");
  if (people.some((x) => x.isManager) && !atLeast(m.role, "admin")) return fail("Only an owner or admin can change who manages a project.");

  let tasks = input.tasks;
  if (tasks !== undefined) {
    if (!Array.isArray(tasks) || tasks.some((t) => !isId(t?.taskId))) return fail("Choose tasks from the list.");
    if (new Set(tasks.map((t) => t.taskId)).size !== tasks.length) return fail("A task is listed twice.");
  } else {
    const std = await standardTasksFor(db, m.workspaceId, input.type);
    if (!std.ok) return fail(std.error);
    tasks = std.tasks;
  }

  let contract: Record<string, unknown> | null = null;
  if (input.contract) {
    if (input.type === "internal" || input.type === "time_off") return fail("Only a billable project has a contract.");
    const start = terms?.ok ? terms.row.effective_from : (p.row.starts_on ?? new Date().toISOString().slice(0, 10));
    const r = readContractInput(input.contract, start);
    if (!r.ok) return r;
    contract = r.row;
  }

  const payload = {
    ...client,
    project: {
      name: p.row.name,
      type: input.type,
      open_to_all: p.row.open_to_all,
      budget_minutes: p.row.budget_minutes,
      budget_cents: p.row.budget_cents,
      starts_on: p.row.starts_on,
      ends_on: p.row.ends_on,
    },
    ...(terms?.ok ? { terms: terms.row } : {}),
    ...(rateCents !== null ? { project_rate_cents: rateCents } : {}),
    people: people.map((x) => ({ member_id: x.memberId, is_manager: x.isManager === true })),
    tasks: tasks.map((t) => ({ task_id: t.taskId, billable: t.billable === true })),
    ...(contract ? { contract } : {}),
    teams: (input.teamIds ?? []).filter(isId),
    groups: (input.groupIds ?? []).filter(isId),
  };

  const { data, error } = await db.rpc("create_project_with_client", { p_ws: m.workspaceId, p: payload });
  if (error) return fail(dbMessage(error, "Another contract on this project starts on that date."));
  const out = data as { project_id: string; client_id: string; client_created: boolean; client_name: string };

  if (p.row.budget_minutes_source === "estimated") {
    // create_project_with_client stores a typed hours budget as set; an accepted estimate is marked after it.
    await db.from("projects").update({ budget_minutes_source: "estimated" }).eq("id", out.project_id);
  }

  if (out.client_created && website) {
    // The icon fetch runs after the transaction; the client is saved either way.
    await setClientWebsite(slug, out.client_id, website).catch(() => undefined);
  }
  refresh();
  return { ok: true, id: out.project_id, clientId: out.client_id, clientCreated: out.client_created, clientName: out.client_name };
}

export type DialogClient = { id: string; name: string; logoUrl: string | null };
export type DialogPerson = { id: string; name: string; avatarUrl: string | null; role: string };
export type DialogTask = { id: string; name: string; group: string | null; kind: "client" | "internal" | "time_off"; billable: boolean; standard: boolean };

export type DialogGroup = { id: string; name: string; color: number; memberIds?: string[] };

export type ProjectDialogData = {
  clients: DialogClient[];
  /** Active teams with their people, and active project groups. */
  teams: DialogGroup[];
  groups: DialogGroup[];
  people: DialogPerson[];
  tasks: DialogTask[];
  /** The tasks a new project of each kind gets when left as is. */
  standard: Record<"client" | "internal" | "time_off", string[]>;
  me: string;
  canSetManager: boolean;
};

/** What the New project dialog lists: active clients, active people and the task lists. Owner, admin or manager. */
export async function projectDialogData(slug: string): Promise<Result<{ data: ProjectDialogData }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const [clients, people, tasks, teams, teamMembers, groups] = await Promise.all([
    db.from("clients").select("id, name, logo_path").eq("workspace_id", m.workspaceId).is("archived_at", null).order("name"),
    db.from("members").select("id, name, email, avatar_url, role").eq("workspace_id", m.workspaceId).is("archived_at", null).order("name"),
    db
      .from("tasks")
      .select("id, name, task_group, sort_order, billable_default, add_to_new_projects, is_standard, group:task_groups!tasks_group_fkey(kind)")
      .eq("workspace_id", m.workspaceId)
      .is("archived_at", null)
      .order("sort_order"),
    db.from("teams").select("id, name, color").eq("workspace_id", m.workspaceId).is("archived_at", null).order("name"),
    db.from("team_members").select("team_id, member_id").eq("workspace_id", m.workspaceId),
    db.from("project_groups").select("id, name, color").eq("workspace_id", m.workspaceId).is("archived_at", null).order("sort_order").order("name"),
  ]);
  if (teams.error) return fail(dbMessage(teams.error));
  if (teamMembers.error) return fail(dbMessage(teamMembers.error));
  if (groups.error) return fail(dbMessage(groups.error));
  if (clients.error) return fail(dbMessage(clients.error));
  if (people.error) return fail(dbMessage(people.error));
  if (tasks.error) return fail(dbMessage(tasks.error));
  const list: DialogTask[] = (tasks.data ?? []).map((t) => ({
    id: t.id as string,
    name: t.name as string,
    group: (t.task_group as string | null) ?? null,
    kind: kindOfTask(t),
    billable: t.billable_default as boolean,
    standard: (t.is_standard as boolean) || (t.add_to_new_projects as boolean),
  }));
  const anyStandard = (tasks.data ?? []).some((t) => t.is_standard);
  const standardOf = (kind: DialogTask["kind"]) =>
    (tasks.data ?? [])
      .filter((t) => (anyStandard ? t.is_standard && kindOfTask(t) === kind : t.add_to_new_projects))
      .map((t) => t.id as string);
  return {
    ok: true,
    data: {
      clients: (clients.data ?? []).map((x) => ({ id: x.id as string, name: x.name as string, logoUrl: logoUrl(x.logo_path as string | null) })),
      teams: (teams.data ?? []).map((t) => ({
        id: t.id as string,
        name: t.name as string,
        color: Number(t.color),
        memberIds: (teamMembers.data ?? []).filter((r) => r.team_id === t.id).map((r) => r.member_id as string),
      })),
      groups: (groups.data ?? []).map((g) => ({ id: g.id as string, name: g.name as string, color: Number(g.color) })),
      people: (people.data ?? []).map((x) => ({
        id: x.id as string,
        name: (x.name as string) || (x.email as string),
        avatarUrl: (x.avatar_url as string | null) ?? null,
        role: x.role as string,
      })),
      tasks: list,
      standard: { client: standardOf("client"), internal: standardOf("internal"), time_off: standardOf("time_off") },
      me: m.memberId,
      canSetManager: atLeast(m.role, "admin"),
    },
  };
}

/** Renames the project. Its other fields stay as they are. */
export async function renameProject(slug: string, id: string, name: string): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  if (!isId(id)) return fail("Choose a project.");
  const n = cleanName(name, "project name");
  if (!n.ok) return n;
  const { data, error } = await c.ctx.db.from("projects").update({ name: n.value }).eq("workspace_id", c.ctx.m.workspaceId).eq("id", id).select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}
