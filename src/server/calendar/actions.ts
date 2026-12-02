"use server";

// Server actions for Google Calendar suggestions. Each one finds the caller's membership from
// the workspace slug and acts for that member only: the member id always comes from the session,
// never from the browser. Events, rules and preferences are read and written with the person's
// own Supabase session, so row-level security keeps them to their own rows; the tokens are read
// through the token store (store.ts). Entries are written through writeEntry, so the month lock,
// archived projects and the project's task list apply as they do on every other path.

import { refuseDemo } from "@/server/demo/guard";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_EVENT_MINUTES, roundMinutes, ROUND_TO, type CalendarPrefs, type SuggestEvent, type SuggestRule } from "@/domain/gcal/suggest";
import { normalizeTitle } from "@/domain/gcal/title";
import { DAY_MINUTES } from "@/domain/duration";
import { addDays, isIsoDate, utcToZoned, zonedToUtc } from "@/domain/zoned";
import type { Membership } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { isUuid } from "../entry-rules";
import { writeEntry } from "../entry-write";
import { ENTRY_COLUMNS, loadPicker, loadWorkspace, membershipFor, toEntry, type EntryRow, type WorkspaceSettings } from "../time-data";
import type { Entry, Result } from "../time-types";
import { calendarConfig } from "./config";
import { listCalendars, revokeToken, SCOPE_CALENDAR_LIST } from "./google";
import { deleteConnection, loadConnection, setCalendarIds, dbStore } from "./store";
import { accessTokenFor, syncRange } from "./sync";
import type { CalendarData, CalendarSettings, CalendarStatus, LogItem, RuleRow } from "./types";

const NO_ACCESS = "You are not a member of this workspace.";
const MAX_RANGE_DAYS = 62;
const MAX_ITEMS = 60;
const NOTE_MAX = 2000;

type Ctx = { membership: Membership; supabase: SupabaseClient; workspace: WorkspaceSettings };

async function context(slug: string): Promise<Ctx | null> {
  if (typeof slug !== "string") return null;
  const membership = await membershipFor(slug);
  if (!membership) return null;
  const supabase = await createServerSupabase();
  const workspace = await loadWorkspace(supabase, membership.workspaceId);
  return { membership, supabase, workspace };
}

const DEFAULT_PREFS: CalendarPrefs = { includeAllDay: false, includeFree: false, titleAsNote: true };

async function readPrefs(ctx: Ctx): Promise<CalendarPrefs> {
  const { data } = await ctx.supabase
    .from("member_prefs")
    .select("calendar_title_as_note, calendar_all_day, calendar_free")
    .eq("member_id", ctx.membership.memberId)
    .maybeSingle();
  if (!data) return DEFAULT_PREFS;
  return { titleAsNote: data.calendar_title_as_note !== false, includeAllDay: data.calendar_all_day === true, includeFree: data.calendar_free === true };
}

type StatusRow = { google_email: string | null; needs_reconnect: boolean; last_synced_at: string | null; last_error: string | null; connected_at: string; scopes: string[]; calendar_ids: unknown };

async function readStatus(ctx: Ctx): Promise<{ status: CalendarStatus; row: StatusRow | null }> {
  if (!calendarConfig("")) return { status: "off", row: null };
  const { data } = await ctx.supabase
    .from("calendar_connections")
    .select("google_email, needs_reconnect, last_synced_at, last_error, connected_at, scopes, calendar_ids")
    .eq("member_id", ctx.membership.memberId)
    .maybeSingle<StatusRow>();
  if (!data) return { status: "disconnected", row: null };
  return { status: data.needs_reconnect ? "reconnect" : "connected", row: data };
}

type EventRow = {
  calendar_id: string;
  google_event_id: string;
  ical_uid: string | null;
  recurring_event_id: string | null;
  title: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  free: boolean;
  attendee_count: number;
  attendee_domains: string[] | null;
  organizer_email: string | null;
  response_status: "accepted" | "tentative" | "needsAction";
  updated_at: string | null;
  dismissed_at: string | null;
};

const EVENT_COLUMNS =
  "calendar_id, google_event_id, ical_uid, recurring_event_id, title, starts_at, ends_at, all_day, free, attendee_count, attendee_domains, organizer_email, response_status, updated_at, dismissed_at";

function toEvent(r: EventRow): SuggestEvent {
  return {
    googleEventId: r.google_event_id,
    calendarId: r.calendar_id,
    icalUid: r.ical_uid,
    recurringEventId: r.recurring_event_id,
    title: r.title,
    startsAt: new Date(r.starts_at).toISOString(),
    endsAt: new Date(r.ends_at).toISOString(),
    allDay: r.all_day,
    free: r.free,
    attendeeCount: r.attendee_count,
    attendeeDomains: r.attendee_domains ?? [],
    organizerEmail: r.organizer_email,
    responseStatus: r.response_status,
    updatedAt: r.updated_at,
    dismissed: r.dismissed_at !== null,
  };
}

type RuleDbRow = {
  id: string;
  match_kind: "title" | "recurring";
  match_value: string;
  project_id: string | null;
  task_id: string | null;
  note_template: string | null;
  hidden: boolean;
  uses: number;
  last_used_at: string | null;
};

async function readRules(ctx: Ctx): Promise<RuleDbRow[]> {
  const { data } = await ctx.supabase
    .from("calendar_rules")
    .select("id, match_kind, match_value, project_id, task_id, note_template, hidden, uses, last_used_at")
    .eq("member_id", ctx.membership.memberId)
    .order("last_used_at", { ascending: false, nullsFirst: false })
    .limit(500)
    .returns<RuleDbRow[]>();
  return data ?? [];
}

const toRule = (r: RuleDbRow): SuggestRule => ({
  id: r.id,
  kind: r.match_kind,
  value: r.match_value,
  projectId: r.project_id,
  taskId: r.task_id,
  noteTemplate: r.note_template,
  hidden: r.hidden,
});

/** UTC bounds of a range of workspace dates, inclusive. */
function bounds(from: string, to: string, timezone: string) {
  return { timeMin: zonedToUtc(from, 0, timezone), timeMax: zonedToUtc(addDays(to, 1), 0, timezone) };
}

function checkRange(from: unknown, to: unknown): string | null {
  if (typeof from !== "string" || typeof to !== "string" || !isIsoDate(from) || !isIsoDate(to)) return "Enter real dates.";
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (span < 0 || span > MAX_RANGE_DAYS) return "Choose a shorter date range.";
  return null;
}

/** Reads Google for the range when the cache is old (or always, with "force"). Errors are kept on the connection. */
async function refresh(ctx: Ctx, from: string, to: string, force: boolean): Promise<void> {
  const cfg = calendarConfig("");
  if (!cfg) return;
  const conn = await loadConnection(ctx.membership.memberId, cfg.key);
  if (!conn) return;
  const { timeMin, timeMax } = bounds(from, to, ctx.workspace.timezone);
  await syncRange({
    fetch,
    cfg: cfg.oauth,
    conn,
    store: dbStore(ctx.membership.memberId, ctx.membership.workspaceId, cfg.key),
    timeMin,
    timeMax,
    windowKey: `${from}..${to}`,
    force,
  });
}

/**
 * The person's calendar status and, when connected, their cached events in the range, their
 * remembered assignments and settings. `refresh` "auto" reads Google first when the range was
 * read more than 5 minutes ago; "force" reads it in full; "none" reads only the cache.
 */
export async function getCalendarData(
  slug: string,
  from: string,
  to: string,
  refreshMode: "auto" | "force" | "none" = "auto",
): Promise<Result<{ data: CalendarData }>> {
  const bad = checkRange(from, to);
  if (bad) return { ok: false, error: bad };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  try {
    let { status, row } = await readStatus(ctx);
    const prefs = await readPrefs(ctx);
    const empty: CalendarData = { status, email: row?.google_email ?? null, lastSyncedAt: row?.last_synced_at ?? null, error: null, events: [], rules: [], prefs, clientDomains: {} };
    if (status === "off" || status === "disconnected") return { ok: true, data: empty };

    if (status === "connected" && refreshMode !== "none") {
      try {
        await refresh(ctx, from, to, refreshMode === "force");
      } catch {
        // The cache still answers; the error shows on the next read of the status.
      }
      ({ status, row } = await readStatus(ctx));
    }

    const { timeMin, timeMax } = bounds(from, to, ctx.workspace.timezone);
    const [events, rules, domains] = await Promise.all([
      ctx.supabase
        .from("calendar_events")
        .select(EVENT_COLUMNS)
        .eq("member_id", ctx.membership.memberId)
        // An all-day event is stored at UTC midnight, which can fall before the zone's midnight.
        .gte("starts_at", new Date(Date.parse(timeMin) - 86_400_000).toISOString())
        .lt("starts_at", timeMax)
        .order("starts_at")
        .limit(2000)
        .returns<EventRow[]>(),
      readRules(ctx),
      ctx.supabase.from("projects").select("id, client:clients(website_domain)").eq("workspace_id", ctx.membership.workspaceId).returns<{ id: string; client: { website_domain: string | null } | null }[]>(),
    ]);
    if (events.error) return { ok: false, error: "Calendar events could not be loaded. Try again." };
    const clientDomains: Record<string, string | null> = {};
    for (const p of domains.data ?? []) clientDomains[p.id] = p.client?.website_domain ?? null;
    return {
      ok: true,
      data: {
        status,
        email: row?.google_email ?? null,
        lastSyncedAt: row?.last_synced_at ?? null,
        error: row?.last_error ? "Google did not return one of your calendars. Check the calendars in your Google Calendar settings here." : null,
        events: (events.data ?? []).map(toEvent),
        rules: rules.map(toRule),
        prefs,
        clientDomains,
      },
    };
  } catch {
    return { ok: false, error: "Calendar events could not be loaded. Try again." };
  }
}

type ItemResult = { key: string; ok: true; entry: Entry } | { key: string; ok: false; error: string };

async function saveRule(ctx: Ctx, kind: "title" | "recurring", value: string, projectId: string, taskId: string) {
  const me = ctx.membership.memberId;
  const { data: existing } = await ctx.supabase
    .from("calendar_rules")
    .select("id, uses")
    .eq("member_id", me)
    .eq("match_kind", kind)
    .eq("match_value", value)
    .maybeSingle<{ id: string; uses: number }>();
  const now = new Date().toISOString();
  if (existing) {
    await ctx.supabase
      .from("calendar_rules")
      .update({ project_id: projectId, task_id: taskId, hidden: false, uses: existing.uses + 1, last_used_at: now })
      .eq("id", existing.id);
  } else {
    await ctx.supabase.from("calendar_rules").insert({
      member_id: me,
      workspace_id: ctx.membership.workspaceId,
      match_kind: kind,
      match_value: value,
      project_id: projectId,
      task_id: taskId,
      uses: 1,
      last_used_at: now,
    });
  }
}

/** True when two ISO 8601 strings name the same instant (or are the same all-day date). */
function sameInstant(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  if (a === b) return true;
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && x === y;
}

/**
 * Logs calendar events as the person's entries, each with source "calendar" and a link to its
 * event, so the event is not suggested again. The date and start come from the cached event;
 * the duration is the event's length rounded to 5 minutes unless the person changed it. Each item
 * succeeds or fails on its own (a closed month or an archived project refuses that item only).
 * The assistant's confirm step calls this too, with source "assistant", so its entries are
 * linked to their events in the same way.
 */
export async function logCalendarEvents(
  slug: string,
  items: LogItem[],
  opts: { source?: "calendar" | "assistant" } = {},
): Promise<Result<{ results: ItemResult[] }>> {
  const source = opts.source === "assistant" ? "assistant" : "calendar";
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) return { ok: false, error: "Choose the events to log." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const me = ctx.membership.memberId;
  const tz = ctx.workspace.timezone;
  const results: ItemResult[] = [];

  for (const item of items) {
    const key = `${String(item?.calendarId)}|${String(item?.eventId)}`;
    const refuse = (error: string) => results.push({ key, ok: false, error });
    if (!item || typeof item.calendarId !== "string" || typeof item.eventId !== "string" || !isUuid(item.projectId) || !isUuid(item.taskId)) {
      refuse("Choose a project and task.");
      continue;
    }
    const { data: row } = await ctx.supabase
      .from("calendar_events")
      .select(EVENT_COLUMNS)
      .eq("member_id", me)
      .eq("calendar_id", item.calendarId)
      .eq("google_event_id", item.eventId)
      .maybeSingle<EventRow>();
    if (!row) {
      refuse("This calendar event is no longer in your calendar. Refresh the calendar.");
      continue;
    }
    const event = toEvent(row);
    if (item.expected && !(sameInstant(item.expected.startsAt, event.startsAt) && sameInstant(item.expected.endsAt, event.endsAt))) {
      refuse("This calendar event has moved since it was suggested. Ask again for the new time.");
      continue;
    }
    const note = typeof item.note === "string" ? item.note.trim().slice(0, NOTE_MAX) : "";
    const length = (Date.parse(event.endsAt) - Date.parse(event.startsAt)) / 60_000;

    let entryDate: string;
    let startsAt: string | undefined;
    let endsAt: string | undefined;
    let minutes: number;
    if (event.allDay) {
      entryDate = event.startsAt.slice(0, 10);
      if (!Number.isInteger(item.minutes) || item.minutes! < 1 || item.minutes! > DAY_MINUTES) {
        refuse("Enter a duration for this all-day event.");
        continue;
      }
      minutes = item.minutes!;
    } else {
      if (length > MAX_EVENT_MINUTES) {
        refuse("Events over 8 hours are not logged from the calendar. Add an entry instead.");
        continue;
      }
      const s = utcToZoned(event.startsAt, tz);
      entryDate = s.date;
      minutes = item.minutes === undefined ? roundMinutes(length) : Number(item.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > DAY_MINUTES) {
        refuse("Enter a duration from 0:01 to 24:00.");
        continue;
      }
      const start = Math.round(s.minutes / ROUND_TO) * ROUND_TO;
      if (start + minutes > DAY_MINUTES) {
        refuse("The entry must end by midnight. Choose a shorter duration.");
        continue;
      }
      startsAt = zonedToUtc(entryDate, start, tz);
      endsAt = zonedToUtc(entryDate, start + minutes, tz);
    }

    const res = await writeEntry(
      ctx,
      { memberId: me, projectId: item.projectId, taskId: item.taskId, entryDate, minutes, note, startsAt, endsAt },
      source,
      { calendarId: event.calendarId, eventId: event.googleEventId, startsAt: event.startsAt, endsAt: event.endsAt },
    );
    if (!res.ok) {
      refuse(res.error);
      continue;
    }
    results.push({ key, ok: true, entry: res.entry });

    const titleKey = normalizeTitle(event.title);
    if (item.remember && titleKey) {
      await saveRule(ctx, "title", titleKey, item.projectId, item.taskId);
      if (event.recurringEventId) await saveRule(ctx, "recurring", event.recurringEventId, item.projectId, item.taskId);
    } else {
      // A one-click log from a remembered assignment counts as a use of that assignment.
      const { data: used } = await ctx.supabase
        .from("calendar_rules")
        .select("id, uses")
        .eq("member_id", me)
        .eq("project_id", item.projectId)
        .eq("task_id", item.taskId)
        .in("match_value", [titleKey, event.recurringEventId ?? ""].filter(Boolean))
        .returns<{ id: string; uses: number }[]>();
      for (const r of used ?? []) {
        await ctx.supabase.from("calendar_rules").update({ uses: r.uses + 1, last_used_at: new Date().toISOString() }).eq("id", r.id);
      }
    }
  }
  return { ok: true, results };
}

/** "Not work": hides one event from the suggestions, or shows it again. */
export async function dismissCalendarEvent(slug: string, calendarId: string, eventId: string, dismissed: boolean): Promise<Result> {
  if (typeof calendarId !== "string" || typeof eventId !== "string") return { ok: false, error: "That event was not found." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { data, error } = await ctx.supabase
    .from("calendar_events")
    .update({ dismissed_at: dismissed ? new Date().toISOString() : null })
    .eq("member_id", ctx.membership.memberId)
    .eq("calendar_id", calendarId)
    .eq("google_event_id", eventId)
    .select("google_event_id");
  if (error || !data?.length) return { ok: false, error: "That event was not found." };
  return { ok: true };
}

/** "Never suggest events named X", or undo it. Returns the normalized name. */
export async function hideCalendarTitle(slug: string, title: string, hidden: boolean): Promise<Result<{ value: string }>> {
  const value = normalizeTitle(typeof title === "string" ? title : "");
  if (!value) return { ok: false, error: "That event has no name to hide." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const me = ctx.membership.memberId;
  const { data: existing } = await ctx.supabase
    .from("calendar_rules")
    .select("id, project_id")
    .eq("member_id", me)
    .eq("match_kind", "title")
    .eq("match_value", value)
    .maybeSingle<{ id: string; project_id: string | null }>();
  let error;
  if (existing && !hidden && existing.project_id === null) {
    ({ error } = await ctx.supabase.from("calendar_rules").delete().eq("id", existing.id));
  } else if (existing) {
    ({ error } = await ctx.supabase.from("calendar_rules").update({ hidden }).eq("id", existing.id));
  } else if (hidden) {
    ({ error } = await ctx.supabase
      .from("calendar_rules")
      .insert({ member_id: me, workspace_id: ctx.membership.workspaceId, match_kind: "title", match_value: value, hidden: true }));
  }
  return error ? { ok: false, error: "The change could not be saved. Try again." } : { ok: true, value };
}

/** Shows a hidden name again (or removes it), by rule id, from the settings page. */
export async function restoreCalendarRule(slug: string, ruleId: string): Promise<Result> {
  if (!isUuid(ruleId)) return { ok: false, error: "That name was not found." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { data } = await ctx.supabase.from("calendar_rules").select("id, project_id").eq("id", ruleId).eq("member_id", ctx.membership.memberId).maybeSingle();
  if (!data) return { ok: false, error: "That name was not found." };
  const { error } = data.project_id
    ? await ctx.supabase.from("calendar_rules").update({ hidden: false }).eq("id", ruleId)
    : await ctx.supabase.from("calendar_rules").delete().eq("id", ruleId);
  return error ? { ok: false, error: "The change could not be saved. Try again." } : { ok: true };
}

export async function deleteCalendarRule(slug: string, ruleId: string): Promise<Result> {
  if (!isUuid(ruleId)) return { ok: false, error: "That assignment was not found." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { data, error } = await ctx.supabase.from("calendar_rules").delete().eq("id", ruleId).eq("member_id", ctx.membership.memberId).select("id");
  if (error || !data?.length) return { ok: false, error: "That assignment was not found." };
  return { ok: true };
}

export async function updateCalendarRule(slug: string, ruleId: string, projectId: string, taskId: string): Promise<Result> {
  if (!isUuid(ruleId) || !isUuid(projectId) || !isUuid(taskId)) return { ok: false, error: "Choose a project and task." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { data: allowed } = await ctx.supabase
    .from("project_tasks")
    .select("task_id")
    .eq("project_id", projectId)
    .eq("task_id", taskId)
    .eq("workspace_id", ctx.membership.workspaceId)
    .maybeSingle();
  if (!allowed) return { ok: false, error: "Choose a task that belongs to this project." };
  const { data, error } = await ctx.supabase
    .from("calendar_rules")
    .update({ project_id: projectId, task_id: taskId, hidden: false })
    .eq("id", ruleId)
    .eq("member_id", ctx.membership.memberId)
    .select("id");
  if (error || !data?.length) return { ok: false, error: "The assignment could not be saved. Try again." };
  return { ok: true };
}

export async function setCalendarPrefs(slug: string, prefs: Partial<CalendarPrefs>): Promise<Result> {
  if (!prefs || typeof prefs !== "object") return { ok: false, error: "Choose a setting." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const row: Record<string, unknown> = { member_id: ctx.membership.memberId, updated_at: new Date().toISOString() };
  if (typeof prefs.titleAsNote === "boolean") row.calendar_title_as_note = prefs.titleAsNote;
  if (typeof prefs.includeAllDay === "boolean") row.calendar_all_day = prefs.includeAllDay;
  if (typeof prefs.includeFree === "boolean") row.calendar_free = prefs.includeFree;
  const { error } = await ctx.supabase.from("member_prefs").upsert(row);
  return error ? { ok: false, error: "The setting could not be saved. Try again." } : { ok: true };
}

/** The person's calendar status, calendars, settings and remembered assignments, for the settings page. */
export async function getCalendarSettings(slug: string): Promise<Result<{ settings: CalendarSettings }>> {
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { status, row } = await readStatus(ctx);
  const [prefs, rules, picker] = await Promise.all([readPrefs(ctx), readRules(ctx), loadPicker(ctx.supabase, ctx.membership.workspaceId, ctx.membership.memberId)]);
  const selected = Array.isArray(row?.calendar_ids) ? (row!.calendar_ids as string[]) : ["primary"];

  let calendars: CalendarSettings["calendars"] = null;
  const cfg = calendarConfig("");
  if (status === "connected" && cfg && row?.scopes?.includes(SCOPE_CALENDAR_LIST)) {
    try {
      const conn = await loadConnection(ctx.membership.memberId, cfg.key);
      if (conn) {
        const auth = await accessTokenFor(fetch, cfg.oauth, conn, dbStore(ctx.membership.memberId, ctx.membership.workspaceId, cfg.key), Date.now());
        if (auth.ok) {
          const list = await listCalendars(fetch, auth.token);
          calendars = list.map((c) => ({ ...c, selected: selected.includes(c.id) || (c.primary && selected.includes("primary")) }));
        }
      }
    } catch {
      calendars = null;
    }
  }

  // A real event title for each rule, from the cache, so the list shows "Example Client A weekly
  // sync" rather than its normalized key: by series id, or by the normalized title.
  const labels = new Map<string, string>();
  const titles = new Map<string, string>();
  if (rules.length) {
    const { data } = await ctx.supabase
      .from("calendar_events")
      .select("recurring_event_id, title")
      .eq("member_id", ctx.membership.memberId)
      .order("starts_at", { ascending: false })
      .limit(2000);
    for (const e of data ?? []) {
      if (e.recurring_event_id && !labels.has(e.recurring_event_id as string)) labels.set(e.recurring_event_id as string, e.title as string);
      // The shortest title with the key is usually the one without a date or counter.
      const key = normalizeTitle(e.title as string);
      const seen = titles.get(key);
      if (!seen || (e.title as string).length < seen.length) titles.set(key, e.title as string);
    }
  }
  const usable = new Map(picker.projects.map((p) => [p.id, new Set(p.tasks.map((t) => t.id))]));
  const rows: RuleRow[] = rules.map((r) => ({
    id: r.id,
    kind: r.match_kind,
    value: r.match_value,
    label: r.match_kind === "recurring" ? (labels.get(r.match_value) ?? "Recurring event") : (titles.get(r.match_value) ?? r.match_value),
    projectId: r.project_id,
    taskId: r.task_id,
    hidden: r.hidden,
    uses: r.uses,
    lastUsedAt: r.last_used_at,
    ignored: !r.hidden && (!r.project_id || !r.task_id || !usable.get(r.project_id)?.has(r.task_id)),
  }));

  return {
    ok: true,
    settings: {
      status,
      email: row?.google_email ?? null,
      connectedAt: row?.connected_at ?? null,
      lastSyncedAt: row?.last_synced_at ?? null,
      calendars,
      selected,
      prefs,
      rules: rows,
    },
  };
}

/** The calendars to read. "primary" stands for the person's main calendar. */
export async function setCalendarSelection(slug: string, ids: string[]): Promise<Result> {
  const demo = await refuseDemo();
  if (demo) return demo;
  if (!Array.isArray(ids) || ids.length === 0) return { ok: false, error: "Choose at least one calendar." };
  if (ids.length > 20 || !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 1024)) return { ok: false, error: "Choose up to 20 calendars." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const { status } = await readStatus(ctx);
  if (status === "off" || status === "disconnected") return { ok: false, error: "Connect Google Calendar first." };
  await setCalendarIds(ctx.membership.memberId, [...new Set(ids)]);
  return { ok: true };
}

/**
 * Disconnects: revokes the app's access at Google, then deletes the stored tokens and the cached
 * events. Remembered assignments stay, so a later reconnect remembers them.
 */
export async function disconnectCalendar(slug: string): Promise<Result<{ revoked: boolean }>> {
  const demo = await refuseDemo();
  if (demo) return demo;
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const cfg = calendarConfig("");
  let revoked = false;
  if (cfg) {
    const conn = await loadConnection(ctx.membership.memberId, cfg.key).catch(() => null);
    if (conn?.refreshToken) revoked = await revokeToken(fetch, conn.refreshToken);
  }
  await deleteConnection(ctx.membership.memberId);
  return { ok: true, revoked };
}

/**
 * For an entry whose calendar event moved or changed length: "update" moves the entry to the
 * event's new time and length (rounded); "keep" leaves the entry and stops offering the change.
 * Never runs without the person's click.
 */
export async function applyCalendarChange(slug: string, entryId: string, mode: "update" | "keep"): Promise<Result<{ entry: Entry }>> {
  if (!isUuid(entryId) || (mode !== "update" && mode !== "keep")) return { ok: false, error: "That entry was not found." };
  const ctx = await context(slug);
  if (!ctx) return { ok: false, error: NO_ACCESS };
  const me = ctx.membership.memberId;
  const { data: entry } = await ctx.supabase
    .from("time_entries")
    .select("id, project_id, task_id, note, calendar_id, calendar_event_id")
    .eq("id", entryId)
    .eq("member_id", me)
    .maybeSingle();
  if (!entry?.calendar_id) return { ok: false, error: "That entry was not found." };
  const { data: row } = await ctx.supabase
    .from("calendar_events")
    .select(EVENT_COLUMNS)
    .eq("member_id", me)
    .eq("calendar_id", entry.calendar_id)
    .eq("google_event_id", entry.calendar_event_id)
    .maybeSingle<EventRow>();
  if (!row) return { ok: false, error: "This calendar event is no longer in your calendar." };
  const event = toEvent(row);

  if (mode === "update") {
    if (event.allDay) return { ok: false, error: "This event is all day. Edit the entry instead." };
    const tz = ctx.workspace.timezone;
    const s = utcToZoned(event.startsAt, tz);
    const length = (Date.parse(event.endsAt) - Date.parse(event.startsAt)) / 60_000;
    const minutes = roundMinutes(length);
    const start = Math.round(s.minutes / ROUND_TO) * ROUND_TO;
    if (length > MAX_EVENT_MINUTES || start + minutes > DAY_MINUTES) return { ok: false, error: "The event no longer fits one day. Edit the entry instead." };
    const res = await writeEntry(ctx, {
      id: entryId,
      memberId: me,
      projectId: entry.project_id,
      taskId: entry.task_id,
      entryDate: s.date,
      minutes,
      note: entry.note,
      startsAt: zonedToUtc(s.date, start, tz),
      endsAt: zonedToUtc(s.date, start + minutes, tz),
    }, "manual");
    if (!res.ok) return res;
  }
  const { data, error } = await ctx.supabase
    .from("time_entries")
    .update({ calendar_starts_at: event.startsAt, calendar_ends_at: event.endsAt })
    .eq("id", entryId)
    .eq("member_id", me)
    .select(ENTRY_COLUMNS)
    .returns<EntryRow[]>();
  if (error || !data?.length) return { ok: false, error: error?.message === "month_locked" ? "This month is closed." : "The entry could not be saved. Try again." };
  return { ok: true, entry: toEntry(data[0], ctx.workspace.timezone) };
}
