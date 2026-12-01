"use server";

import { refresh } from "next/cache";
import { context, fail, type Result } from "../act";

// Timesheet reminder settings (migration 0044). The workspace's settings: owner and admin, through
// the workspaces_update policy. A person's own switch: member_prefs, their own row only.

export type ReminderSettingsInput = { enabled: boolean; weekday: number; hour: number; thresholdPercent: string };

export async function saveReminderSettings(slug: string, input: ReminderSettingsInput): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  const weekday = Number(input?.weekday);
  const hour = Number(input?.hour);
  const threshold = Number(String(input?.thresholdPercent ?? "").replace(/%\s*$/, "").trim());
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return fail("Choose a day.");
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return fail("Choose a time.");
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 90) return fail("Enter a whole percent from 0 to 90.");
  const { data, error } = await c.ctx.db
    .from("workspaces")
    .update({ reminder_enabled: input.enabled === true, reminder_weekday: weekday, reminder_hour: hour, reminder_threshold_percent: threshold })
    .eq("id", c.ctx.m.workspaceId)
    .select("id");
  if (error || !data?.length) return fail("The reminder settings could not be saved. Try again.");
  refresh();
  return { ok: true };
}

/** Turns the signed-in person's own timesheet reminder on or off. */
export async function setOwnReminder(slug: string, on: boolean): Promise<Result> {
  if (typeof on !== "boolean") return fail("Choose on or off.");
  const c = await context(slug);
  if (!c.ok) return c;
  const { error } = await c.ctx.db
    .from("member_prefs")
    .upsert({ member_id: c.ctx.m.memberId, reminder_off: !on, updated_at: new Date().toISOString() });
  return error ? fail("The setting could not be saved. Try again.") : { ok: true };
}
