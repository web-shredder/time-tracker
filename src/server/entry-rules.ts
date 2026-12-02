import { DAY_MINUTES, formatDuration } from "../domain/duration";
import { isIsoDate } from "../domain/zoned";
import type { SaveEntryInput } from "./time-types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NOTE_MAX = 2000;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export type CleanEntry = {
  id?: string;
  memberId: string;
  projectId: string;
  taskId: string;
  entryDate: string;
  minutes: number;
  note: string;
  startsAt: string | null;
  endsAt: string | null;
};

/**
 * Checks a saveEntry input from the browser. Returns the cleaned input or a plain-language error.
 * `maxMinutes` is DAY_MINUTES except when the caller has checked that the entry being updated is
 * an imported entry over one day (see maxMinutesFor in domain/duration).
 */
export function validateEntryInput(
  input: SaveEntryInput,
  notesRequired: boolean,
  maxMinutes: number = DAY_MINUTES,
): { ok: true; entry: CleanEntry } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "The entry is incomplete." };
  if (input.id !== undefined && !isUuid(input.id)) return { ok: false, error: "That entry was not found." };
  if (!isUuid(input.memberId)) return { ok: false, error: "Choose a person." };
  if (!isUuid(input.projectId)) return { ok: false, error: "Choose a project." };
  if (!isUuid(input.taskId)) return { ok: false, error: "Choose a task." };
  if (typeof input.entryDate !== "string" || !isIsoDate(input.entryDate)) {
    return { ok: false, error: "Enter a real date." };
  }
  if (!Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > maxMinutes) {
    return { ok: false, error: `Enter a duration from 0:01 to ${formatDuration(maxMinutes)}.` };
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > NOTE_MAX) return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` };
  if (notesRequired && note === "") return { ok: false, error: "Add a note. This workspace requires one." };

  const hasStart = input.startsAt !== undefined && input.startsAt !== null && input.startsAt !== "";
  const hasEnd = input.endsAt !== undefined && input.endsAt !== null && input.endsAt !== "";
  if (hasStart !== hasEnd) return { ok: false, error: "Enter both a start and an end time, or neither." };
  let startsAt: string | null = null;
  let endsAt: string | null = null;
  if (hasStart && hasEnd) {
    const s = Date.parse(String(input.startsAt));
    const e = Date.parse(String(input.endsAt));
    if (!Number.isFinite(s) || !Number.isFinite(e)) return { ok: false, error: "Enter a real start time." };
    if (e <= s) return { ok: false, error: "The end time must be after the start time." };
    if ((e - s) / 60_000 !== input.minutes) {
      return { ok: false, error: "The duration must match the start and end times." };
    }
    startsAt = new Date(s).toISOString();
    endsAt = new Date(e).toISOString();
  }

  return {
    ok: true,
    entry: {
      id: input.id,
      memberId: input.memberId,
      projectId: input.projectId,
      taskId: input.taskId,
      entryDate: input.entryDate,
      minutes: input.minutes,
      note,
      startsAt,
      endsAt,
    },
  };
}

/** Turns a database error into a sentence for the person. */
export function friendlyDbError(error: { message?: string; code?: string } | null, fallback: string): string {
  if (!error) return fallback;
  // The public demo (migration 0057) refuses every write with this message.
  if (error.message === "The demo is read-only.") return error.message;
  if (error.message === "month_locked") return "This month is closed.";
  if (error.message === "project_archived") return "This project is archived. Choose another project.";
  if (error.code === "42501" || /row-level security/i.test(error.message ?? "")) {
    return "You do not have access to that project.";
  }
  if (error.code === "23503") return "That project, task or person is not in this workspace.";
  return fallback;
}
