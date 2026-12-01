"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { suggestionsFor, type Suggestion } from "@/domain/gcal/suggest";
import { getCalendarData } from "@/server/calendar/actions";
import type { CalendarData } from "@/server/calendar/types";
import type { Entry, PickerProject } from "@/server/time-types";

/** An entry whose calendar event moved or changed length since it was logged. */
export type EventChange = { entryId: string; title: string; startsAt: string; endsAt: string };

/**
 * The person's calendar data for the visible week, and the suggestions computed from it and the
 * entries on screen, so logging or deleting an entry updates the suggestions at once. Loads the
 * cache first, then asks the server to read Google when the cache is older than 5 minutes.
 */
export function useCalendar(opts: {
  slug: string;
  from: string;
  to: string;
  /** Suggestions are the person's own: only on their own Time screen. */
  active: boolean;
  timezone: string;
  entries: Entry[];
  projects: PickerProject[];
  initial: CalendarData | null;
}) {
  const { slug, from, to, active, timezone, entries, projects } = opts;
  const [data, setData] = useState<CalendarData | null>(opts.initial);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const loaded = useRef<string | null>(null);

  const load = useCallback(
    async (mode: "auto" | "force" | "none") => {
      const id = ++request.current;
      setSyncing(true);
      const r = await getCalendarData(slug, from, to, mode);
      if (id !== request.current) return;
      setSyncing(false);
      if (r.ok) {
        setData(r.data);
        setError(null);
      } else setError(r.error);
    },
    [slug, from, to],
  );

  // On each new week: read Google when the cache for the week is old.
  useEffect(() => {
    if (!active || opts.initial?.status === "off") return;
    const key = `${from}..${to}`;
    if (loaded.current === key) return;
    loaded.current = key;
    void load("auto");
  }, [active, from, to, load, opts.initial?.status]);

  const usable = useMemo(() => {
    const byProject = new Map(projects.map((p) => [p.id, new Set(p.tasks.map((t) => t.id))]));
    return (projectId: string, taskId: string) => byProject.get(projectId)?.has(taskId) === true;
  }, [projects]);

  const suggestions: Suggestion[] = useMemo(() => {
    if (!active || !data || data.status !== "connected") return [];
    return suggestionsFor({
      events: data.events,
      entries: entries.map((e) => ({
        id: e.id,
        entryDate: e.entryDate,
        start: e.start,
        end: e.end,
        minutes: e.minutes,
        calendarEventId: e.calendar?.eventId ?? null,
        calendarId: e.calendar?.calendarId ?? null,
      })),
      rules: data.rules,
      prefs: data.prefs,
      timezone,
      from,
      to,
      usable,
    });
  }, [active, data, entries, timezone, from, to, usable]);

  const changes = useMemo(() => {
    const map = new Map<string, EventChange>();
    if (!active || !data) return map;
    const events = new Map(data.events.map((e) => [`${e.calendarId}|${e.googleEventId}`, e]));
    for (const entry of entries) {
      const link = entry.calendar;
      if (!link?.startsAt || !link.endsAt) continue;
      const event = events.get(`${link.calendarId}|${link.eventId}`);
      if (!event || event.allDay) continue;
      if (event.startsAt !== link.startsAt || event.endsAt !== link.endsAt) {
        map.set(entry.id, { entryId: entry.id, title: event.title, startsAt: event.startsAt, endsAt: event.endsAt });
      }
    }
    return map;
  }, [active, data, entries]);

  /** Applies a change to the loaded data without a round trip, such as a dismissed event. */
  const patch = useCallback((fn: (d: CalendarData) => CalendarData) => setData((d) => (d ? fn(d) : d)), []);

  return { data, suggestions, changes, syncing, error, refresh: () => load("force"), reload: () => load("none"), patch };
}
