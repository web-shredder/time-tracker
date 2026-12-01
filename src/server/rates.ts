"use server";

import { refresh } from "next/cache";
import { MAX_CENTS } from "@/domain/money";
import { costVisibleTo } from "@/domain/reports/cost";
import { context, dbMessage, fail, isDate, isId, NO_PERMISSION, type Result } from "./act";

/**
 * Adds a person's default billable or cost rate from a date. Entries on or after that date
 * that are not in a closed month take the new rate. Owner and admin add billable rates; only an
 * owner adds cost rates, because they come from salaries (the database refuses the rest).
 */
export async function addMemberRate(
  slug: string,
  memberId: string,
  kind: "billable" | "cost",
  cents: number,
  effectiveFrom: string,
): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isId(memberId)) return fail("Choose a person.");
  if (kind !== "billable" && kind !== "cost") return fail("Choose billable or cost.");
  if (kind === "cost" && !costVisibleTo(c.ctx.m.role)) return fail(NO_PERMISSION);
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_CENTS) return fail("Enter the rate as a dollar amount, like 150.");
  if (!isDate(effectiveFrom)) return fail("Enter the date the rate starts, like 2026-11-01.");

  const { error } = await c.ctx.db.from("member_rates").insert({
    workspace_id: c.ctx.m.workspaceId,
    member_id: memberId,
    kind,
    cents,
    effective_from: effectiveFrom,
  });
  if (error) return fail(dbMessage(error, `A ${kind} rate already starts on that date.`));
  refresh();
  return { ok: true };
}

/** Sets one billable rate for the whole project, or clears it with null. */
export async function setProjectRate(slug: string, projectId: string, cents: number | null): Promise<Result> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (!isId(projectId)) return fail("Choose a project.");
  if (cents !== null && (!Number.isInteger(cents) || cents < 0 || cents > MAX_CENTS)) {
    return fail("Enter the rate as a dollar amount, like 150.");
  }

  if (cents === null) {
    const { error } = await db.from("project_rates").delete().eq("workspace_id", m.workspaceId).eq("project_id", projectId);
    if (error) return fail(dbMessage(error));
  } else {
    const { data, error } = await db
      .from("project_rates")
      .upsert({ project_id: projectId, workspace_id: m.workspaceId, rate_cents: cents }, { onConflict: "project_id" })
      .select("project_id");
    if (error) return fail(dbMessage(error));
    if (!data?.length) return fail(NO_PERMISSION);
  }
  refresh();
  return { ok: true };
}
