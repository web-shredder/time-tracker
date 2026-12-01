/**
 * Google Calendar events as the app caches them. parseGoogleEvent reads one item of the Calendar
 * API's events.list response (fetched with singleEvents=true) and returns null for the events the
 * app never suggests or keeps: cancelled events, events the person declined, and working
 * location, out of office and birthday events. Out of office could later suggest time off; it is
 * ignored for now.
 *
 * Titles and attendee addresses are text other people typed: they are stored and shown as data.
 */

export type GoogleEvent = {
  id?: string;
  status?: string;
  summary?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  transparency?: string;
  visibility?: string;
  eventType?: string;
  attendees?: { email?: string; self?: boolean; responseStatus?: string; resource?: boolean }[];
  organizer?: { email?: string; self?: boolean };
  recurringEventId?: string;
  iCalUID?: string;
  updated?: string;
};

export type ResponseStatus = "accepted" | "tentative" | "needsAction";

export type CachedEvent = {
  googleEventId: string;
  calendarId: string;
  icalUid: string | null;
  recurringEventId: string | null;
  title: string;
  /** ISO instants. An all-day event's dates are at UTC midnight; its end is the day after its last day. */
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  /** Shown as free (transparent) in Google Calendar. */
  free: boolean;
  /** Attendees, the person included, rooms left out. */
  attendeeCount: number;
  /** Lowercase email domains of those attendees, each once. */
  attendeeDomains: string[];
  organizerEmail: string | null;
  responseStatus: ResponseStatus;
  updatedAt: string | null;
};

export const TITLE_MAX = 500;
const IGNORED_TYPES = new Set(["workingLocation", "outOfOffice", "birthday"]);

function instant(part: GoogleEvent["start"]): { iso: string; allDay: boolean } | null {
  if (!part) return null;
  if (typeof part.dateTime === "string") {
    const t = Date.parse(part.dateTime);
    return Number.isFinite(t) ? { iso: new Date(t).toISOString(), allDay: false } : null;
  }
  if (typeof part.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(part.date)) {
    const t = Date.parse(`${part.date}T00:00:00Z`);
    return Number.isFinite(t) ? { iso: new Date(t).toISOString(), allDay: true } : null;
  }
  return null;
}

function cut(text: unknown, max: number): string | null {
  if (typeof text !== "string") return null;
  const t = text.trim();
  return t === "" ? null : t.slice(0, max);
}

export function parseGoogleEvent(raw: GoogleEvent, calendarId: string): CachedEvent | null {
  if (!raw || typeof raw.id !== "string" || raw.id === "") return null;
  if (raw.status === "cancelled") return null;
  if (raw.eventType && IGNORED_TYPES.has(raw.eventType)) return null;

  const attendees = Array.isArray(raw.attendees) ? raw.attendees : [];
  const self = attendees.find((a) => a?.self === true);
  let responseStatus: ResponseStatus = "accepted";
  if (self && raw.organizer?.self !== true) {
    if (self.responseStatus === "declined") return null;
    if (self.responseStatus === "tentative" || self.responseStatus === "needsAction") responseStatus = self.responseStatus;
  }

  const start = instant(raw.start);
  const end = instant(raw.end);
  if (!start || !end || start.allDay !== end.allDay) return null;
  if (Date.parse(end.iso) <= Date.parse(start.iso)) return null;

  const others = attendees.filter((a) => a && a.self !== true && a.resource !== true && typeof a.email === "string");
  const domains = new Set<string>();
  for (const a of others) {
    const at = a.email!.lastIndexOf("@");
    if (at > 0) domains.add(a.email!.slice(at + 1).trim().toLowerCase());
  }

  return {
    googleEventId: raw.id.slice(0, 1024),
    calendarId,
    icalUid: cut(raw.iCalUID, 1024),
    recurringEventId: cut(raw.recurringEventId, 1024),
    title: cut(raw.summary, TITLE_MAX) ?? "(No title)",
    startsAt: start.iso,
    endsAt: end.iso,
    allDay: start.allDay,
    free: raw.transparency === "transparent",
    attendeeCount: attendees.filter((a) => a && a.resource !== true).length,
    attendeeDomains: [...domains].slice(0, 50),
    organizerEmail: cut(raw.organizer?.email, 320),
    responseStatus,
    updatedAt: typeof raw.updated === "string" && Number.isFinite(Date.parse(raw.updated)) ? new Date(raw.updated).toISOString() : null,
  };
}
