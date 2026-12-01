import { describe, expect, it } from "vitest";
import { parseGoogleEvent, type GoogleEvent } from "./events";

const base: GoogleEvent = {
  id: "ev1",
  status: "confirmed",
  summary: "Example Client A weekly sync",
  start: { dateTime: "2026-11-30T10:00:00-06:00", timeZone: "America/Chicago" },
  end: { dateTime: "2026-11-30T10:30:00-06:00", timeZone: "America/Chicago" },
  iCalUID: "uid1@example.com",
  updated: "2026-11-20T12:00:00.000Z",
  organizer: { email: "organizer@client-a.example" },
  attendees: [
    { email: "person@agency.example", self: true, responseStatus: "accepted" },
    { email: "pat@client-a.example", responseStatus: "accepted" },
    { email: "room-4@resource.example.com", resource: true, responseStatus: "accepted" },
  ],
};

const parse = (patch: Partial<GoogleEvent>) => parseGoogleEvent({ ...base, ...patch }, "primary");

describe("parseGoogleEvent", () => {
  it("reads a timed event into UTC instants with the person's response", () => {
    expect(parse({})).toEqual({
      googleEventId: "ev1",
      calendarId: "primary",
      icalUid: "uid1@example.com",
      recurringEventId: null,
      title: "Example Client A weekly sync",
      startsAt: "2026-11-30T16:00:00.000Z",
      endsAt: "2026-11-30T16:30:00.000Z",
      allDay: false,
      free: false,
      attendeeCount: 2,
      attendeeDomains: ["client-a.example"],
      organizerEmail: "organizer@client-a.example",
      responseStatus: "accepted",
      updatedAt: "2026-11-20T12:00:00.000Z",
    });
  });

  it("drops cancelled events", () => {
    expect(parse({ status: "cancelled" })).toBeNull();
  });

  it("drops events the person declined", () => {
    expect(parse({ attendees: [{ email: "me@agency.example", self: true, responseStatus: "declined" }] })).toBeNull();
  });

  it("keeps events the person has not answered, and marks them", () => {
    expect(parse({ attendees: [{ email: "me@agency.example", self: true, responseStatus: "needsAction" }] })?.responseStatus).toBe("needsAction");
    expect(parse({ status: "tentative", attendees: [{ email: "me@agency.example", self: true, responseStatus: "tentative" }] })?.responseStatus).toBe("tentative");
  });

  it("treats an event without attendees, or one the person organizes, as accepted", () => {
    expect(parse({ attendees: undefined })?.responseStatus).toBe("accepted");
    expect(parse({ organizer: { email: "me@agency.example", self: true }, attendees: [{ email: "x@client.example" }] })?.responseStatus).toBe("accepted");
  });

  it("drops working location, out of office and birthday events", () => {
    expect(parse({ eventType: "workingLocation" })).toBeNull();
    expect(parse({ eventType: "outOfOffice" })).toBeNull();
    expect(parse({ eventType: "birthday" })).toBeNull();
    expect(parse({ eventType: "focusTime" })).not.toBeNull();
    expect(parse({ eventType: "fromGmail" })).not.toBeNull();
  });

  it("marks all-day events with their dates at UTC midnight", () => {
    const e = parse({ start: { date: "2026-12-01" }, end: { date: "2026-12-02" } });
    expect(e).toMatchObject({ allDay: true, startsAt: "2026-12-01T00:00:00.000Z", endsAt: "2026-12-02T00:00:00.000Z" });
  });

  it("marks events shown as free", () => {
    expect(parse({ transparency: "transparent" })?.free).toBe(true);
  });

  it("keeps the recurring series id of an instance", () => {
    expect(parse({ id: "ev1_20261130T160000Z", recurringEventId: "ev1" })?.recurringEventId).toBe("ev1");
  });

  it("names an event without a title, and trims and caps long titles", () => {
    expect(parse({ summary: undefined })?.title).toBe("(No title)");
    expect(parse({ summary: `  ${"x".repeat(600)}  ` })?.title.length).toBe(500);
  });

  it("drops events with unreadable or reversed times", () => {
    expect(parse({ start: { dateTime: "not a date" } })).toBeNull();
    expect(parse({ end: { dateTime: "2026-11-30T09:00:00-06:00" } })).toBeNull();
    expect(parse({ start: undefined })).toBeNull();
  });
});
