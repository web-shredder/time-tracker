/**
 * Development only: gives the E2E user (E2E_EMAIL in .env.local) a Google Calendar connection
 * and invented events for the current week, so the Time screen shows calendar suggestions without
 * a Google account. Run pnpm seed-dev first; the events are placed around its entries.
 *
 *   pnpm tsx --conditions=react-server scripts/seed-calendar-dev.ts
 *
 * What it writes, for the E2E user in the e2e workspace only:
 * - a calendar_connections row with invented tokens, encrypted with CALENDAR_TOKEN_KEY, and its
 *   read ranges marked fresh for a year, so the screen does not call Google for this week. A
 *   manual refresh does call Google with the invented tokens, which Google refuses, and the
 *   connection then shows Reconnect: that is the way to see the reconnect line;
 * - 16 invented events this week (a recurring standup, two events with the same name as a third,
 *   an unanswered invitation, an event shown as free, an all-day event, an event that a seeded
 *   entry covers) and one event in a month three months back, which this script closes;
 * - Example Client B's website domain, client-b.example, so its review is a strong match.
 *
 * Each run first deletes the E2E user's calendar connection, cached events, remembered
 * assignments and entries logged from the calendar. Refuses any workspace except e2e.
 */
import { join } from "node:path";
import { addMonths, monthOf } from "../src/domain/reports/dates";
import { todayIn, weekOf } from "../src/domain/week";
import { addDays, zonedToUtc } from "../src/domain/zoned";

const SLUG = process.env.SEED_SLUG ?? "e2e";

type EventSeed = {
  id: string;
  day: number;
  start: string;
  end: string;
  title: string;
  recurring?: string;
  domains?: string[];
  response?: "accepted" | "tentative" | "needsAction";
  free?: boolean;
  allDay?: boolean;
};

// day: 0 = first day of the week; times in the workspace zone.
const EVENTS: EventSeed[] = [
  { id: "sync-a-1", day: 0, start: "08:00", end: "08:30", title: "Example Client A weekly sync", domains: ["client-a.example"] },
  { id: "lunch-1", day: 0, start: "12:00", end: "12:45", title: "Example team lunch", free: true },
  { id: "standup_1", day: 0, start: "09:45", end: "10:00", title: "Example team standup #12", recurring: "standup" },
  { id: "standup_2", day: 1, start: "09:45", end: "10:00", title: "Example team standup #13", recurring: "standup" },
  { id: "standup_3", day: 2, start: "09:45", end: "10:00", title: "Example team standup #14", recurring: "standup" },
  // Covered by the seeded 9:30 Stand-up entry, so not suggested.
  { id: "standup_4", day: 3, start: "09:45", end: "10:00", title: "Example team standup #15", recurring: "standup" },
  { id: "standup_5", day: 4, start: "09:45", end: "10:00", title: "Example team standup #16", recurring: "standup" },
  { id: "review-b", day: 1, start: "12:00", end: "13:00", title: "Example Client B quarterly review", domains: ["client-b.example", "agency.example"] },
  { id: "planning-c", day: 2, start: "12:30", end: "13:28", title: "Re: Example Client C content planning", response: "needsAction", domains: ["client-c.example"] },
  { id: "sync-a-2", day: 2, start: "16:45", end: "17:15", title: "Example Client A weekly sync (2)", domains: ["client-a.example"] },
  { id: "walkthrough-d", day: 3, start: "13:30", end: "14:50", title: "Example Client D analytics walkthrough" },
  { id: "sync-a-3", day: 3, start: "17:00", end: "17:30", title: "Example Client A weekly sync - Dec 3", domains: ["client-a.example"] },
  { id: "allhands", day: 4, start: "16:00", end: "17:00", title: "Example agency all hands" },
  { id: "vendor", day: 4, start: "12:00", end: "12:30", title: "Example vendor demo", response: "tentative" },
  { id: "conference", day: 2, start: "00:00", end: "00:00", title: "Example conference", allDay: true },
  { id: "late", day: 1, start: "16:45", end: "17:30", title: "Example Client A weekly sync #4", domains: ["client-a.example"] },
];

async function main() {
  if (SLUG !== "e2e") throw new Error(`Refusing to seed workspace "${SLUG}". Only the e2e workspace may be seeded.`);
  process.loadEnvFile(join(import.meta.dirname, "..", ".env.local"));
  const email = process.env.E2E_EMAIL;
  if (!email) throw new Error("E2E_EMAIL is missing from .env.local. Run pnpm dev-user first.");

  const { createServiceSupabase } = await import("../src/lib/supabase/service");
  const { encryptToken, readTokenKey } = await import("../src/server/calendar/crypto");
  const key = readTokenKey();
  if (!key) throw new Error("CALENDAR_TOKEN_KEY is missing or not 32 bytes of base64 in .env.local.");
  const db = createServiceSupabase();

  const { data: ws } = await db.from("workspaces").select("id, slug, timezone, week_starts_on").eq("slug", SLUG).single();
  if (!ws || ws.slug !== "e2e") throw new Error("No e2e workspace. Create it and run pnpm seed-dev first.");
  const { data: member } = await db.from("members").select("id").eq("workspace_id", ws.id).ilike("email", email).single();
  if (!member) throw new Error(`${email} is not a member of e2e.`);
  const me = member.id as string;
  const tz = ws.timezone as string;

  // Start clean.
  await db.from("time_entries").delete().eq("member_id", me).eq("source", "calendar");
  await db.from("calendar_rules").delete().eq("member_id", me);
  await db.from("calendar_events").delete().eq("member_id", me);
  await db.from("calendar_connections").delete().eq("member_id", me);

  const days = weekOf(todayIn(tz), ws.week_starts_on === 0 ? 0 : 1);
  const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

  // One event in a closed month three months back, on the Tuesday of its second week.
  const closedMonth = addMonths(monthOf(days[0]), -3);
  const closedWeek = weekOf(addDays(closedMonth, 8), ws.week_starts_on === 0 ? 0 : 1);
  const { error: lockError } = await db
    .from("month_locks")
    .upsert({ workspace_id: ws.id, month: closedMonth, locked_by: me, locked_at: new Date().toISOString() }, { onConflict: "workspace_id,month" });
  if (lockError) throw new Error(`Could not close ${closedMonth}: ${lockError.message}`);

  const fresh = new Date(Date.now() + 365 * 86_400_000).toISOString();
  const windows = { [`${days[0]}..${days[6]}`]: fresh, [`${closedWeek[0]}..${closedWeek[6]}`]: fresh };
  const { error: connError } = await db.from("calendar_connections").insert({
    member_id: me,
    workspace_id: ws.id,
    google_email: email,
    refresh_token_ciphertext: encryptToken("invented-refresh-token", key, me),
    access_token_ciphertext: encryptToken("invented-access-token", key, me),
    access_token_expires_at: fresh,
    scopes: ["https://www.googleapis.com/auth/calendar.events.readonly"],
    calendar_ids: ["primary"],
    sync_state: { primary: windows },
    last_synced_at: new Date().toISOString(),
  });
  if (connError) throw new Error(`Could not add the connection: ${connError.message}`);

  const rows = EVENTS.map((e) => {
    const date = days[e.day];
    const startsAt = e.allDay ? `${date}T00:00:00.000Z` : zonedToUtc(date, minutes(e.start), tz);
    const endsAt = e.allDay ? `${addDays(date, 1)}T00:00:00.000Z` : zonedToUtc(date, minutes(e.end), tz);
    return {
      member_id: me,
      workspace_id: ws.id,
      calendar_id: "primary",
      google_event_id: `${e.id}_${date.replaceAll("-", "")}`,
      ical_uid: `${e.id}@example.com`,
      recurring_event_id: e.recurring ?? null,
      title: e.title,
      starts_at: startsAt,
      ends_at: endsAt,
      all_day: e.allDay === true,
      free: e.free === true,
      attendee_count: (e.domains?.length ?? 0) + 1,
      attendee_domains: e.domains ?? [],
      organizer_email: null,
      response_status: e.response ?? "accepted",
      updated_at: new Date().toISOString(),
    };
  });
  const closedDate = closedWeek[1];
  rows.push({
    ...rows[0],
    google_event_id: `kickoff-b_${closedDate.replaceAll("-", "")}`,
    ical_uid: "kickoff-b@example.com",
    recurring_event_id: null,
    title: "Example Client B kickoff",
    starts_at: zonedToUtc(closedDate, 11 * 60, tz),
    ends_at: zonedToUtc(closedDate, 12 * 60, tz),
    attendee_domains: ["client-b.example"],
  });
  const { error: eventsError } = await db.from("calendar_events").insert(rows);
  if (eventsError) throw new Error(`Could not add events: ${eventsError.message}`);

  await db.from("clients").update({ website_domain: "client-b.example" }).eq("workspace_id", ws.id).eq("name", "Example Client B");

  console.log(
    `Seeded calendar for ${email} in e2e: ${rows.length} events (${days[0]} to ${days[6]}, and ${closedDate} in the closed month ${closedMonth.slice(0, 7)}).`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
