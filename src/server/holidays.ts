"use server";

import { refresh } from "next/cache";
import { usFederalHolidays } from "@/domain/holidays";
import { cleanName, context, dbMessage, fail, isDate, type Result } from "./act";

// Company holidays (migration 0033). Every member reads them; owners and admins change them.
// Writes go through the caller's own client, so row-level security decides.

export type HolidayRow = { date: string; name: string };

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** Adds one holiday. A date that already has a holiday is refused. Owner and admin. */
export async function addHoliday(slug: string, date: string, name: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isDate(date)) return fail("Enter a real date.");
  const clean = cleanName(name, "holiday name", 120);
  if (!clean.ok) return clean;
  const { error } = await c.ctx.db
    .from("workspace_holidays")
    .insert({ workspace_id: c.ctx.m.workspaceId, holiday_on: date, name: clean.value });
  if (error) return fail(dbMessage(error, "That date already has a holiday."));
  refresh();
  return { ok: true };
}

/** Removes the holiday on one date. Owner and admin. */
export async function removeHoliday(slug: string, date: string): Promise<Result> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!isDate(date)) return fail("Choose a holiday.");
  const { error } = await c.ctx.db.from("workspace_holidays").delete().eq("workspace_id", c.ctx.m.workspaceId).eq("holiday_on", date);
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true };
}

/**
 * Adds the United States federal holidays observed in `year`. Dates that already have a
 * holiday keep theirs. Returns how many were added. Owner and admin.
 */
export async function addFederalHolidays(slug: string, year: number): Promise<Result<{ added: number }>> {
  const c = await context(slug, "admin");
  if (!c.ok) return c;
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) return fail("Choose a year.");
  const rows = usFederalHolidays(year).map((h) => ({ workspace_id: c.ctx.m.workspaceId, holiday_on: h.date, name: h.name }));
  const { data, error } = await c.ctx.db
    .from("workspace_holidays")
    .upsert(rows, { onConflict: "workspace_id,holiday_on", ignoreDuplicates: true })
    .select("holiday_on");
  if (error) return fail(dbMessage(error));
  refresh();
  return { ok: true, added: data?.length ?? 0 };
}
