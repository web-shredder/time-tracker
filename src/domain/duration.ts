export type ParsedDuration = { ok: true; minutes: number } | { ok: false; error: string };

const ERROR = "Enter hours, like 1.5 or 1:30";

/** The longest entry a person can add: one day. */
export const DAY_MINUTES = 1440;
/**
 * The longest imported entry the database accepts (migration 0011): one week. Only an existing
 * imported entry over one day may keep a duration above DAY_MINUTES when it is edited.
 */
export const LONG_ENTRY_MAX_MINUTES = 10080;

/** An entry over 24 hours. Only the Harvest import writes these. */
export function isLongEntry(minutes: number): boolean {
  return minutes > DAY_MINUTES;
}

/** The longest duration an entry may be saved with: 24 hours, or one week for an entry already over 24 hours. */
export function maxMinutesFor(existingMinutes: number | null | undefined): number {
  return existingMinutes != null && isLongEntry(existingMinutes) ? LONG_ENTRY_MAX_MINUTES : DAY_MINUTES;
}

function refuse(): ParsedDuration {
  return { ok: false, error: ERROR };
}

function toResult(minutes: number, max: number): ParsedDuration {
  const rounded = Math.round(minutes);
  if (!Number.isFinite(rounded) || rounded < 1) return refuse();
  if (rounded > max) {
    return max === DAY_MINUTES ? refuse() : { ok: false, error: `Enter a duration up to ${formatDuration(max)}` };
  }
  return { ok: true, minutes: rounded };
}

/** Reads a duration. `max` is DAY_MINUTES unless an existing entry over one day is being edited. */
export function parseDuration(input: string, max: number = DAY_MINUTES): ParsedDuration {
  const text = input.trim().toLowerCase();
  if (text === "") return refuse();

  // Decimal hours: "1.5", ".25", "2"
  if (/^(\d+(\.\d*)?|\.\d+)$/.test(text)) return toResult(parseFloat(text) * 60, max);

  // h:mm
  const clock = /^(\d+):(\d{2})$/.exec(text);
  if (clock) {
    const mins = Number(clock[2]);
    if (mins > 59) return refuse();
    return toResult(Number(clock[1]) * 60 + mins, max);
  }

  // "45m", "2h", "2h 15m", "2h15m"
  const units = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?$/.exec(text);
  if (units && (units[1] !== undefined || units[2] !== undefined)) {
    return toResult(Number(units[1] ?? 0) * 60 + Number(units[2] ?? 0), max);
  }

  return refuse();
}

export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}
