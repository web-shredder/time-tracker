// Column widths a person set on a table: validation shared by the server action and the
// browser cache. A table key names one table ("reports.retainers"); widths map a column key to
// a whole number of pixels.

export type TableWidths = Record<string, number>;
export type TablePrefs = Record<string, TableWidths>;

export const TABLE_KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const COLUMN_KEY = /^[A-Za-z0-9_-]{1,40}$/;
export const MIN_COLUMN_WIDTH = 32;
export const MAX_COLUMN_WIDTH = 2000;
const MAX_COLUMNS = 40;

/** The widths with every bad key or value dropped, or null when nothing valid is left. */
export function cleanWidths(value: unknown): TableWidths | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: TableWidths = {};
  let n = 0;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (n >= MAX_COLUMNS) break;
    if (!COLUMN_KEY.test(key) || typeof raw !== "number" || !Number.isFinite(raw)) continue;
    out[key] = Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(raw)));
    n++;
  }
  return n > 0 ? out : null;
}
