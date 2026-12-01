// Shapes the calendar server actions return to the Time screen and the settings page.

import type { CalendarPrefs, SuggestEvent, SuggestRule } from "@/domain/gcal/suggest";

export type CalendarStatus = "off" | "disconnected" | "connected" | "reconnect";

export type CalendarData = {
  status: CalendarStatus;
  /** The connected Google account, when known. */
  email: string | null;
  lastSyncedAt: string | null;
  /** A calendar Google refused on the last read, in plain words. */
  error: string | null;
  /** The person's cached events in the range. Empty unless connected. */
  events: SuggestEvent[];
  rules: SuggestRule[];
  prefs: CalendarPrefs;
  /** Each pickable project's client website domain, for ranking the picker. */
  clientDomains: Record<string, string | null>;
};

export type LogItem = {
  calendarId: string;
  eventId: string;
  projectId: string;
  taskId: string;
  /** Minutes; the event's rounded length when left out. Required for an all-day event. */
  minutes?: number;
  note: string;
  /** Save a remembered assignment for events with this name (and this recurring series). */
  remember?: boolean;
  /**
   * The event's start and end as the assistant was shown them (ISO 8601). When given and the
   * cached event has moved since, the item is refused instead of logging other times.
   */
  expected?: { startsAt: string; endsAt: string };
};

export type RuleRow = {
  id: string;
  kind: "title" | "recurring";
  value: string;
  /** An example event title for a recurring rule, when one is cached. */
  label: string;
  projectId: string | null;
  taskId: string | null;
  hidden: boolean;
  uses: number;
  lastUsedAt: string | null;
  /** The project is archived or the person can no longer log to it. */
  ignored: boolean;
};

export type GoogleCalendarRow = { id: string; name: string; primary: boolean; selected: boolean };

export type CalendarSettings = {
  status: CalendarStatus;
  email: string | null;
  connectedAt: string | null;
  lastSyncedAt: string | null;
  /** Null when the person has not allowed reading their calendar list. */
  calendars: GoogleCalendarRow[] | null;
  selected: string[];
  prefs: CalendarPrefs;
  rules: RuleRow[];
};
