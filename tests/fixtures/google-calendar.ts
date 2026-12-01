// Response shapes from Google's OAuth token endpoint and the Calendar API v3 events.list, as the
// documentation describes them, with invented names and addresses (RFC 2606 example domains).

export const TOKEN_EXCHANGE = {
  access_token: "ya29.example-access-1",
  expires_in: 3599,
  refresh_token: "1//example-refresh",
  scope: "https://www.googleapis.com/auth/calendar.events.readonly openid https://www.googleapis.com/auth/userinfo.email",
  token_type: "Bearer",
  // Header and signature are not read; the payload carries the email.
  id_token: `e30.${Buffer.from(JSON.stringify({ email: "person@agency.example", sub: "1" })).toString("base64url")}.sig`,
};

export const TOKEN_REFRESH = {
  access_token: "ya29.example-access-2",
  expires_in: 3599,
  scope: "https://www.googleapis.com/auth/calendar.events.readonly",
  token_type: "Bearer",
};

export const INVALID_GRANT = { error: "invalid_grant", error_description: "Token has been expired or revoked." };

export const UNAUTHENTICATED = {
  error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED", errors: [{ reason: "authError" }] },
};

const self = { email: "person@agency.example", self: true };

/** Page one of the primary calendar for the week of 2026-11-30, America/Chicago. */
export const EVENTS_PAGE_1 = {
  kind: "calendar#events",
  summary: "person@agency.example",
  timeZone: "America/Chicago",
  nextPageToken: "page-2",
  items: [
    {
      id: "weekly_20261130T160000Z",
      status: "confirmed",
      summary: "Example Client A weekly sync",
      start: { dateTime: "2026-11-30T10:00:00-06:00", timeZone: "America/Chicago" },
      end: { dateTime: "2026-11-30T10:30:00-06:00", timeZone: "America/Chicago" },
      recurringEventId: "weekly",
      iCalUID: "weekly@example.com",
      updated: "2026-11-01T00:00:00.000Z",
      organizer: { email: "lead@client-a.example" },
      attendees: [{ ...self, responseStatus: "accepted" }, { email: "lead@client-a.example", responseStatus: "accepted" }],
    },
    {
      id: "declined1",
      status: "confirmed",
      summary: "Example declined meeting",
      start: { dateTime: "2026-11-30T13:00:00-06:00" },
      end: { dateTime: "2026-11-30T14:00:00-06:00" },
      attendees: [{ ...self, responseStatus: "declined" }],
    },
    {
      id: "allday1",
      status: "confirmed",
      summary: "Example conference",
      start: { date: "2026-12-01" },
      end: { date: "2026-12-02" },
    },
  ],
};

export const EVENTS_PAGE_2 = {
  kind: "calendar#events",
  summary: "person@agency.example",
  items: [
    {
      id: "weekly_20261207T160000Z",
      status: "confirmed",
      summary: "Example Client A weekly sync",
      start: { dateTime: "2026-12-02T11:00:00-05:00", timeZone: "America/New_York" },
      end: { dateTime: "2026-12-02T11:45:00-05:00", timeZone: "America/New_York" },
      recurringEventId: "weekly",
      organizer: { email: "lead@client-a.example" },
      attendees: [{ ...self, responseStatus: "needsAction" }],
    },
    { id: "cancelled1", status: "cancelled" },
    {
      id: "ooo1",
      status: "confirmed",
      eventType: "outOfOffice",
      summary: "Out of office",
      start: { dateTime: "2026-12-04T08:00:00-06:00" },
      end: { dateTime: "2026-12-04T17:00:00-06:00" },
    },
  ],
};

/** An updatedMin read after the first: one event moved, one cancelled. */
export const EVENTS_DELTA = {
  kind: "calendar#events",
  summary: "person@agency.example",
  items: [
    {
      id: "weekly_20261130T160000Z",
      status: "confirmed",
      summary: "Example Client A weekly sync",
      start: { dateTime: "2026-11-30T10:15:00-06:00" },
      end: { dateTime: "2026-11-30T11:00:00-06:00" },
      recurringEventId: "weekly",
      updated: "2026-11-30T15:00:00.000Z",
    },
    { id: "allday1", status: "cancelled" },
  ],
};
