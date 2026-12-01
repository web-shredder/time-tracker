"use server";

import { cleanWidths, TABLE_KEY } from "@/domain/table-widths";
import { context, fail, type Result } from "./act";

/**
 * Saves the column widths the person set on one table, or deletes the row when widths is null
 * (Reset column widths). Row-level security limits the write to the person's own membership.
 */
export async function saveTableWidths(slug: string, tableKey: string, widths: unknown): Promise<Result> {
  if (typeof tableKey !== "string" || !TABLE_KEY.test(tableKey)) return fail("Unknown table.");
  const c = await context(slug);
  if (!c.ok) return c;
  const { m, db } = c.ctx;
  if (widths === null) {
    const { error } = await db.from("member_table_prefs").delete().eq("member_id", m.memberId).eq("table_key", tableKey);
    return error ? fail("Could not reset the column widths.") : { ok: true };
  }
  const clean = cleanWidths(widths);
  if (!clean) return fail("Column widths are not valid.");
  const { error } = await db
    .from("member_table_prefs")
    .upsert({ member_id: m.memberId, table_key: tableKey, widths: clean, updated_at: new Date().toISOString() });
  return error ? fail("Could not save the column widths.") : { ok: true };
}
