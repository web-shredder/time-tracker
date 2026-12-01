/**
 * Which calendar events the Time screen suggests as entries, and with what. Pure: the caller
 * passes the cached events, the person's entries for the range, their remembered assignments
 * (calendar_rules) and settings, and a check that a project and task can still be logged to.
 *
 * An event is suggested when it is in the range, not dismissed, not linked to an entry, not
 * hidden by a "Never suggest events named X" rule, not shown as free (unless included), not
 * all-day (unless included), at most 8 hours long, does not cross midnight in the workspace zone,
 * and no entry on the same day overlaps it by more than half its length.
 */

import { utcToZoned } from "../zoned";
import type { CachedEvent } from "./events";
import { normalizeTitle } from "./title";

/** Events longer than this are not suggested. */
export const MAX_EVENT_MINUTES = 480;
/** Durations round to this many minutes. */
export const ROUND_TO = 5;

export type SuggestEvent = CachedEvent & { dismissed?: boolean };

export type SuggestEntry = {
  id: string;
  entryDate: string;
  start: number | null;
  end: number | null;
  minutes: number;
  calendarEventId: string | null;
  calendarId: string | null;
};

export type SuggestRule = {
  id: string;
  kind: "title" | "recurring";
  value: string;
  projectId: string | null;
  taskId: string | null;
  noteTemplate: string | null;
  hidden: boolean;
};

export type CalendarPrefs = { includeAllDay: boolean; includeFree: boolean; titleAsNote: boolean };

export type SuggestInput = {
  events: SuggestEvent[];
  entries: SuggestEntry[];
  rules: SuggestRule[];
  prefs: CalendarPrefs;
  timezone: string;
  /** Inclusive YYYY-MM-DD range in the workspace zone. */
  from: string;
  to: string;
  /** True when the person may still log to the project and task (not archived, still assigned). */
  usable: (projectId: string, taskId: string) => boolean;
};

export type Suggestion = {
  /** calendarId|eventId */
  key: string;
  eventId: string;
  calendarId: string;
  title: string;
  titleKey: string;
  recurringEventId: string | null;
  date: string;
  /** Minutes after midnight in the workspace zone, rounded; null for an all-day event. */
  start: number | null;
  end: number | null;
  /** Rounded duration; null for an all-day event, which the person sets. */
  minutes: number | null;
  /** The event's own length in minutes, before rounding. */
  eventMinutes: number;
  /** The event's own start and end as stored (ISO 8601), so a log can name the exact event. */
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  /** The person has not accepted the invitation (tentative or no answer). */
  tentative: boolean;
  attendeeDomains: string[];
  /** The remembered assignment that applies, or null when the person must choose. */
  rule: { id: string; kind: "title" | "recurring"; projectId: string; taskId: string } | null;
  note: string;
};

/** Minutes rounded to the nearest ROUND_TO, at least ROUND_TO. */
export function roundMinutes(minutes: number): number {
  return Math.max(ROUND_TO, Math.round(minutes / ROUND_TO) * ROUND_TO);
}

export const suggestionKey = (calendarId: string, eventId: string) => `${calendarId}|${eventId}`;

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function suggestionsFor(input: SuggestInput): Suggestion[] {
  const { prefs, timezone, from, to } = input;
  const linked = new Set(
    input.entries.filter((e) => e.calendarEventId && e.calendarId).map((e) => suggestionKey(e.calendarId!, e.calendarEventId!)),
  );
  const hiddenTitles = new Set(input.rules.filter((r) => r.hidden && r.kind === "title").map((r) => r.value));
  const byRecurring = new Map<string, SuggestRule>();
  const byTitle = new Map<string, SuggestRule>();
  for (const r of input.rules) {
    if (r.hidden || !r.projectId || !r.taskId) continue;
    (r.kind === "recurring" ? byRecurring : byTitle).set(r.value, r);
  }

  const out: Suggestion[] = [];
  for (const e of input.events) {
    const key = suggestionKey(e.calendarId, e.googleEventId);
    if (e.dismissed || linked.has(key)) continue;
    if (e.free && !prefs.includeFree) continue;
    if (e.allDay && !prefs.includeAllDay) continue;
    const titleKey = normalizeTitle(e.title);
    if (hiddenTitles.has(titleKey)) continue;

    const eventMinutes = (Date.parse(e.endsAt) - Date.parse(e.startsAt)) / 60_000;
    let date: string;
    let start: number | null = null;
    let end: number | null = null;
    let minutes: number | null = null;
    if (e.allDay) {
      date = e.startsAt.slice(0, 10);
    } else {
      if (!(eventMinutes > 0) || eventMinutes > MAX_EVENT_MINUTES) continue;
      const s = utcToZoned(e.startsAt, timezone);
      const f = utcToZoned(e.endsAt, timezone);
      const sameDay = f.date === s.date || (f.minutes === 0 && f.date === nextDay(s.date));
      if (!sameDay) continue;
      date = s.date;
      const realEnd = f.date === s.date ? f.minutes : 1440;
      // Another entry already covers most of the event.
      const covered = input.entries.some(
        (x) => x.entryDate === date && x.start !== null && x.end !== null && overlap(s.minutes, realEnd, x.start, x.end) > eventMinutes / 2,
      );
      if (covered) continue;
      minutes = roundMinutes(eventMinutes);
      start = Math.min(Math.round(s.minutes / ROUND_TO) * ROUND_TO, 1440 - minutes);
      end = start + minutes;
    }
    if (date < from || date > to) continue;

    let rule: Suggestion["rule"] = null;
    let template: string | null = null;
    for (const candidate of [e.recurringEventId ? byRecurring.get(e.recurringEventId) : undefined, byTitle.get(titleKey)]) {
      if (candidate && input.usable(candidate.projectId!, candidate.taskId!)) {
        rule = { id: candidate.id, kind: candidate.kind, projectId: candidate.projectId!, taskId: candidate.taskId! };
        template = candidate.noteTemplate;
        break;
      }
    }

    out.push({
      key,
      eventId: e.googleEventId,
      calendarId: e.calendarId,
      title: e.title,
      titleKey,
      recurringEventId: e.recurringEventId,
      date,
      start,
      end,
      minutes,
      eventMinutes: Math.round(eventMinutes),
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      allDay: e.allDay,
      tentative: e.responseStatus !== "accepted",
      attendeeDomains: e.attendeeDomains,
      rule,
      note: template ?? (prefs.titleAsNote ? e.title : ""),
    });
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? -1) - (b.start ?? -1) || a.key.localeCompare(b.key));
  return out;
}
