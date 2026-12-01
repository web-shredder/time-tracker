import { describe, expect, it } from "vitest";
import type { CachedEvent } from "./events";
import { roundMinutes, suggestionsFor, type SuggestEntry, type SuggestInput, type SuggestRule } from "./suggest";

const TZ = "America/Chicago";

/** A timed event on 2026-11-30 in Chicago, start and end as "HH:MM". */
function ev(id: string, start: string, end: string, patch: Partial<CachedEvent> = {}): CachedEvent & { dismissed?: boolean } {
  const iso = (hhmm: string, date = "2026-11-30") => new Date(`${date}T${hhmm}:00-06:00`).toISOString();
  return {
    googleEventId: id,
    calendarId: "primary",
    icalUid: `${id}@example.com`,
    recurringEventId: null,
    title: "Example Client A weekly sync",
    startsAt: iso(start),
    endsAt: iso(end),
    allDay: false,
    free: false,
    attendeeCount: 2,
    attendeeDomains: ["client-a.example"],
    organizerEmail: null,
    responseStatus: "accepted",
    updatedAt: "2026-11-20T12:00:00.000Z",
    ...patch,
  };
}

function entry(start: number | null, end: number | null, patch: Partial<SuggestEntry> = {}): SuggestEntry {
  return { id: "e1", entryDate: "2026-11-30", start, end, minutes: start !== null && end !== null ? end - start : 60, calendarEventId: null, calendarId: null, ...patch };
}

const P = "project-1";
const T = "task-1";

function input(patch: Partial<SuggestInput>): SuggestInput {
  return {
    events: [],
    entries: [],
    rules: [],
    prefs: { includeAllDay: false, includeFree: false, titleAsNote: true },
    timezone: TZ,
    from: "2026-11-30",
    to: "2026-12-06",
    usable: () => true,
    ...patch,
  };
}

describe("roundMinutes", () => {
  it("rounds to the nearest 5 minutes and never below 5", () => {
    expect(roundMinutes(28)).toBe(30);
    expect(roundMinutes(27)).toBe(25);
    expect(roundMinutes(32.5)).toBe(35);
    expect(roundMinutes(2)).toBe(5);
    expect(roundMinutes(60)).toBe(60);
  });
});

describe("suggestionsFor", () => {
  it("suggests a timed event at its time in the workspace zone, rounded", () => {
    const [s] = suggestionsFor(input({ events: [ev("a", "10:02", "10:29")] }));
    expect(s).toMatchObject({ key: "primary|a", date: "2026-11-30", start: 600, end: 625, minutes: 25, note: "Example Client A weekly sync", rule: null, tentative: false });
  });

  it("converts across time zones", () => {
    const [s] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00")], timezone: "America/New_York" }));
    expect(s).toMatchObject({ start: 660, end: 720 });
  });

  it("leaves the note empty when the person turned off the title as note", () => {
    const [s] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00")], prefs: { includeAllDay: false, includeFree: false, titleAsNote: false } }));
    expect(s.note).toBe("");
  });

  it("ignores events over 8 hours and events that cross midnight", () => {
    const long = ev("long", "08:00", "16:05");
    const night = ev("night", "23:00", "23:30", { endsAt: new Date("2026-12-01T00:30:00-06:00").toISOString() });
    const toMidnight = ev("mid", "23:00", "23:30", { endsAt: new Date("2026-12-01T00:00:00-06:00").toISOString() });
    const got = suggestionsFor(input({ events: [long, night, toMidnight] })).map((s) => s.key);
    expect(got).toEqual(["primary|mid"]);
  });

  it("ignores all-day events unless the person includes them, and then suggests them without a start", () => {
    const allDay = ev("ad", "00:00", "00:00", { allDay: true, startsAt: "2026-12-01T00:00:00.000Z", endsAt: "2026-12-02T00:00:00.000Z" });
    expect(suggestionsFor(input({ events: [allDay] }))).toEqual([]);
    const [s] = suggestionsFor(input({ events: [allDay], prefs: { includeAllDay: true, includeFree: false, titleAsNote: true } }));
    expect(s).toMatchObject({ date: "2026-12-01", start: null, end: null, minutes: null, allDay: true });
  });

  it("ignores events shown as free unless the person includes them", () => {
    const free = ev("f", "10:00", "11:00", { free: true });
    expect(suggestionsFor(input({ events: [free] }))).toEqual([]);
    expect(suggestionsFor(input({ events: [free], prefs: { includeAllDay: false, includeFree: true, titleAsNote: true } }))).toHaveLength(1);
  });

  it("marks events the person has not accepted", () => {
    const [s] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00", { responseStatus: "needsAction" })] }));
    expect(s.tentative).toBe(true);
  });

  it("ignores events outside the range", () => {
    const next = ev("n", "10:00", "11:00", { startsAt: "2026-12-08T16:00:00.000Z", endsAt: "2026-12-08T17:00:00.000Z" });
    expect(suggestionsFor(input({ events: [next] }))).toEqual([]);
  });

  it("ignores a dismissed event", () => {
    expect(suggestionsFor(input({ events: [{ ...ev("a", "10:00", "11:00"), dismissed: true }] }))).toEqual([]);
  });

  it("ignores an event an entry is linked to, and suggests it again when the entry is gone", () => {
    const e = ev("a", "10:00", "11:00");
    const linked = entry(600, 660, { calendarEventId: "a", calendarId: "primary" });
    expect(suggestionsFor(input({ events: [e], entries: [linked] }))).toEqual([]);
    expect(suggestionsFor(input({ events: [e], entries: [] }))).toHaveLength(1);
  });

  it("links by calendar too: the same event id on another calendar is another event", () => {
    const e = ev("a", "10:00", "11:00", { calendarId: "team@example.com" });
    const linked = entry(null, null, { calendarEventId: "a", calendarId: "primary" });
    expect(suggestionsFor(input({ events: [e], entries: [linked] }))).toHaveLength(1);
  });

  it("ignores an event a manual entry overlaps by more than half its length on the same day", () => {
    const e = ev("a", "10:00", "11:00");
    expect(suggestionsFor(input({ events: [e], entries: [entry(570, 640)] }))).toEqual([]); // 40 of 60
    expect(suggestionsFor(input({ events: [e], entries: [entry(570, 630)] }))).toHaveLength(1); // 30 of 60, exactly half
    expect(suggestionsFor(input({ events: [e], entries: [entry(570, 640, { entryDate: "2026-12-01" })] }))).toHaveLength(1);
    expect(suggestionsFor(input({ events: [e], entries: [entry(null, null)] }))).toHaveLength(1);
  });

  it("hides every event with a title the person said never to suggest", () => {
    const rules: SuggestRule[] = [{ id: "r", kind: "title", value: "example client a weekly sync", projectId: null, taskId: null, noteTemplate: null, hidden: true }];
    const e = ev("a", "10:00", "11:00", { title: "Example Client A weekly sync (2)" });
    expect(suggestionsFor(input({ events: [e], rules }))).toEqual([]);
  });

  it("uses a remembered assignment by normalized title", () => {
    const rules: SuggestRule[] = [{ id: "r", kind: "title", value: "example client a weekly sync", projectId: P, taskId: T, noteTemplate: null, hidden: false }];
    const [s] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00", { title: "Re: Example Client A weekly sync #3" })], rules }));
    expect(s.rule).toEqual({ id: "r", kind: "title", projectId: P, taskId: T });
    expect(s.titleKey).toBe("example client a weekly sync");
  });

  it("prefers a rule on the recurring series over a title rule", () => {
    const rules: SuggestRule[] = [
      { id: "t", kind: "title", value: "example client a weekly sync", projectId: P, taskId: T, noteTemplate: null, hidden: false },
      { id: "s", kind: "recurring", value: "series-1", projectId: "project-2", taskId: "task-2", noteTemplate: "Weekly sync", hidden: false },
    ];
    const [s] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00", { recurringEventId: "series-1" })], rules }));
    expect(s.rule).toEqual({ id: "s", kind: "recurring", projectId: "project-2", taskId: "task-2" });
    expect(s.note).toBe("Weekly sync");
  });

  it("ignores a rule whose project the person can no longer log to, and falls back to the next rule", () => {
    const rules: SuggestRule[] = [
      { id: "t", kind: "title", value: "example client a weekly sync", projectId: P, taskId: T, noteTemplate: null, hidden: false },
      { id: "s", kind: "recurring", value: "series-1", projectId: "archived", taskId: "task-2", noteTemplate: null, hidden: false },
    ];
    const usable = (p: string) => p !== "archived";
    const [s] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00", { recurringEventId: "series-1" })], rules, usable }));
    expect(s.rule?.id).toBe("t");
    const [none] = suggestionsFor(input({ events: [ev("a", "10:00", "11:00", { recurringEventId: "series-1" })], rules: [rules[1]], usable }));
    expect(none.rule).toBeNull();
  });

  it("orders suggestions by date and start", () => {
    const got = suggestionsFor(input({ events: [ev("b", "14:00", "15:00"), ev("a", "09:00", "09:30")] })).map((s) => s.key);
    expect(got).toEqual(["primary|a", "primary|b"]);
  });
});
