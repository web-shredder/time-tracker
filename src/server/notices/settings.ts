"use server";

import { refresh } from "next/cache";
import { DEADLINE_MILESTONES, END_MILESTONES, type NoticeSettings } from "@/domain/contracts";
import { context, dbMessage, fail, NO_PERMISSION, type Result } from "../act";

/** Saves which contract milestones create notices, and whether managers receive them. Owner and admin. */
export async function updateNoticeSettings(slug: string, input: NoticeSettings): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!input || typeof input !== "object") return fail("Choose the notices to send.");
  const pick = (values: unknown, allowed: number[]) =>
    Array.isArray(values) && values.every((v) => allowed.includes(v as number)) ? [...new Set(values as number[])].sort((a, b) => b - a) : null;
  const deadline = pick(input.deadlineDays, DEADLINE_MILESTONES);
  const end = pick(input.endDays, END_MILESTONES);
  if (!deadline || !end) return fail("Choose the notices from the list.");
  const { data, error } = await c.ctx.db
    .from("workspaces")
    .update({
      notice_deadline_days: deadline,
      notice_end_days: end,
      notice_on_expiry: input.onExpiry === true,
      notice_on_renewal: input.onRenewal === true,
      notice_managers: input.managers === true,
      ...(input.budgetEmail === undefined ? {} : { notice_budget_email: input.budgetEmail === true }),
    })
    .eq("id", c.ctx.m.workspaceId)
    .select("id");
  if (error) return fail(dbMessage(error));
  if (!data?.length) return fail(NO_PERMISSION);
  refresh();
  return { ok: true };
}
