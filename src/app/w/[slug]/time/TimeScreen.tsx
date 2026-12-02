"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { capacityOn } from "@/domain/calendar";
import { formatDuration } from "@/domain/duration";
import { todayIn, weekOf } from "@/domain/week";
import { addDays, isIsoDate, utcToZoned, zonedToUtc } from "@/domain/zoned";
import { copyEntries, copyFromLastDay, deleteEntry, listEntries, pickerFor, saveEntry } from "@/server/entries";
import type { Entry, Labels, Person, PickerProject, SaveEntryInput } from "@/server/time-types";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconCopy, IconFetch, IconMarkAllRead, IconNext, IconPrevious } from "@/ui/icons";
import { buttonClass } from "@/ui/Button";
import Link from "next/link";
import { IconAiUsage, IconExpenses } from "@/ui/icons";
import { Tooltip } from "@/ui/Tooltip";
import type { Suggestion } from "@/domain/gcal/suggest";
import { applyCalendarChange, dismissCalendarEvent, hideCalendarTitle, logCalendarEvents } from "@/server/calendar/actions";
import type { CalendarData, LogItem } from "@/server/calendar/types";
import { DaySuggestions } from "./calendar/DaySuggestions";
import { GoogleMark } from "./calendar/GoogleMark";
import { LogAllDialog } from "./calendar/LogAllDialog";
import { SuggestionPanel, type LogValues } from "./calendar/SuggestionPanel";
import type { SuggestionActions } from "./calendar/SuggestionBlock";
import { useCalendar } from "./calendar/useCalendar";
import calStyles from "./calendar/calendar.module.css";
import { Select } from "@/ui/Select";
import { Tabs } from "@/ui/Tabs";
import { useToast } from "@/ui/Toast";
import { ASSISTANT_ENTRIES_EVENT, type AssistantEntriesDetail } from "../assistant/AssistantProvider";
import { TIMER_ENTRY_EVENT, useTimer } from "../timer/Timer";
import { DayList, WeekStrip } from "./DayList";
import { EntryDialog, type DialogState, type EntryValues } from "./EntryDialog";
import { QuickEntry } from "./QuickEntry";
import { DemoReadOnly, useDemo } from "../_demo/DemoContext";
import { taskForProject } from "./TaskPicker";
import { WeekCalendar, type EntryPatch } from "./WeekCalendar";
import { addMonthsTo, dayTitle, monthGrid, monthTitle, weekTitle } from "./format";
import { MonthCalendar } from "./MonthCalendar";
import { ExpenseDialog, type ExpenseCategoryOption, type ExpenseDialogState } from "../expenses/ExpenseDialog";
import styles from "./time.module.css";

export type View = "day" | "week" | "month";

type Picker = { projects: PickerProject[]; labels: Labels };

type Props = {
  slug: string;
  timezone: string;
  weekStartsOn: 0 | 1;
  notesRequired: boolean;
  today: string;
  viewerId: string;
  people: Person[];
  canPickPerson: boolean;
  initial: { date: string; view: View | null; personId: string; entries: Entry[]; picker: Picker };
  /** The workspace's holidays by date, for the month view. */
  holidays?: Record<string, string>;
  /** The person's Google Calendar data for the first week, or null when the feature is off. */
  calendar: CalendarData | null;
  /** The expense categories while the Expenses module is on: the header offers Add expense for the day. */
  expenses?: { categories: ExpenseCategoryOption[]; canSetBillableAll: boolean } | null;
  /** The Invoices module is on: the entry dialog says which invoice an entry is billed on. */
  invoicesOn?: boolean;
};

const CALENDAR_MESSAGES: Record<string, { message: string; tone?: "error" }> = {
  connected: { message: "Google Calendar connected." },
  denied: { message: "Google Calendar was not connected." },
  scope: { message: "Google Calendar was not connected: allow reading calendar events on Google's screen.", tone: "error" },
  failed: { message: "Google Calendar could not be connected. Try again.", tone: "error" },
};

const PHONE = "(max-width: 767px)";
const EMPTY_HOLIDAYS: Record<string, string> = {};

function subscribePhone(cb: () => void) {
  const mq = window.matchMedia(PHONE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function useIsPhone() {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.closest("dialog[open]") !== null;
}

let tempId = 0;

function valuesOf(entry: Entry): EntryValues {
  return {
    projectId: entry.projectId,
    taskId: entry.taskId,
    entryDate: entry.entryDate,
    minutes: entry.minutes,
    note: entry.note,
    start: entry.start,
    end: entry.end,
  };
}

export function TimeScreen(props: Props) {
  const { slug, timezone, weekStartsOn, notesRequired, viewerId, people, canPickPerson, initial, invoicesOn = false } = props;
  const toast = useToast();
  const isPhone = useIsPhone();
  // The running timer's stop button is the screen's one lime action while it runs.
  const timerApi = useTimer();
  const timerRunning = Boolean(timerApi?.timer);
  const setTimerQuick = timerApi?.setQuick;

  const [date, setDate] = useState(initial.date);
  const [viewParam, setViewParam] = useState<View | null>(initial.view);
  const [personId, setPersonId] = useState(initial.personId);
  const [entries, setEntries] = useState<Entry[]>(initial.entries);
  const [picker, setPicker] = useState<Picker>(initial.picker);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [expenseDialog, setExpenseDialog] = useState<ExpenseDialogState | null>(null);
  const [quickProject, setQuickProject] = useState<string | null>(null);
  const [quickTask, setQuickTask] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  // The public demo: the controls that add entries are disabled, with the reason on hover.
  const demo = useDemo();
  const [today, setToday] = useState(props.today);
  const [nowMinutes, setNowMinutes] = useState(() => utcToZoned(new Date().toISOString(), timezone).minutes);

  const view: View = viewParam ?? (isPhone ? "day" : "week");
  const days = useMemo(() => weekOf(date, weekStartsOn), [date, weekStartsOn]);
  // The days whose entries are loaded: the week, or in month view the month's whole weeks.
  const range = useMemo(() => (view === "month" ? monthGrid(date, weekStartsOn) : days), [view, date, weekStartsOn, days]);
  const weekKey = `${range[0]}|${range[range.length - 1]}|${personId}`;
  const loadedWeek = useRef(weekKey);
  const loadedPerson = useRef(personId);
  const request = useRef(0);

  const person = people.find((p) => p.id === personId);
  const weekly = person?.weeklyCapacityMinutes ?? 2400;
  const capacities = useMemo(() => days.map((d) => capacityOn(d, weekly)), [days, weekly]);

  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const e of entries) t[e.entryDate] = (t[e.entryDate] ?? 0) + e.minutes;
    return t;
  }, [entries]);
  const weekEntries = entries.filter((e) => e.entryDate >= days[0] && e.entryDate <= days[6]);
  const monthKey = date.slice(0, 7);
  const monthEntries = view === "month" ? entries.filter((e) => e.entryDate.startsWith(monthKey)) : weekEntries;
  const holidays = props.holidays ?? EMPTY_HOLIDAYS;
  const weekTotal = (view === "month" ? monthEntries : weekEntries).reduce((s, e) => s + e.minutes, 0);
  const weekCapacity =
    view === "month"
      ? range.filter((d) => d.startsWith(monthKey) && !holidays[d]).reduce((s, d) => s + capacityOn(d, weekly), 0)
      : capacities.reduce((s, c) => s + c, 0);
  const dayTotal = totals[date] ?? 0;

  // ---- Google Calendar suggestions: the viewer's own events, on their own screen only.
  const ownScreen = personId === viewerId;
  const cal = useCalendar({
    slug,
    from: range[0],
    to: range[range.length - 1],
    active: ownScreen && props.calendar !== null,
    timezone,
    entries,
    projects: picker.projects,
    initial: props.calendar,
  });
  const calStatus = props.calendar === null ? "off" : (cal.data?.status ?? "disconnected");
  const [panel, setPanel] = useState<{ s: Suggestion; rect: DOMRect; el: HTMLElement } | null>(null);
  const [logAll, setLogAll] = useState(false);
  const [logAllErrors, setLogAllErrors] = useState<Record<string, string>>({});
  const [logAllBusy, setLogAllBusy] = useState(false);
  const changedIds = useMemo(() => new Set(cal.changes.keys()), [cal.changes]);
  const recentProjectIds = useMemo(() => picker.projects.filter((p) => (p.recentTaskIds?.length ?? 0) > 0).map((p) => p.id), [picker.projects]);

  // The quick entry row is this screen's project picker, so the idle top bar timer is one start
  // button that starts from the row's project and task.
  useEffect(() => {
    if (!setTimerQuick) return;
    setTimerQuick({
      projectId: quickProject,
      taskId: quickTask,
      askProject: () => document.querySelector<HTMLInputElement>('form[aria-label="Quick entry"] input[aria-label="Project"]')?.focus(),
    });
  }, [setTimerQuick, quickProject, quickTask]);
  useEffect(() => () => setTimerQuick?.(null), [setTimerQuick]);

  // The clock: the now line and "today" follow the workspace zone.
  useEffect(() => {
    const tick = () => {
      const now = utcToZoned(new Date().toISOString(), timezone);
      setNowMinutes(now.minutes);
      setToday(todayIn(timezone));
    };
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, [timezone]);

  // The URL holds the selected day, the view and the person, so a reload or a link shows the same screen.
  const writeUrl = useCallback(
    (next: { date: string; view: View | null; personId: string }, mode: "push" | "replace" = "push") => {
      const params = new URLSearchParams();
      params.set("week", next.date);
      if (next.view) params.set("view", next.view);
      if (next.personId !== viewerId) params.set("person", next.personId);
      const url = `?${params.toString()}`;
      if (mode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    },
    [viewerId],
  );

  const go = useCallback(
    (next: Partial<{ date: string; view: View | null; personId: string }>, mode: "push" | "replace" = "push") => {
      const state = { date: next.date ?? date, view: next.view !== undefined ? next.view : viewParam, personId: next.personId ?? personId };
      setDate(state.date);
      setViewParam(state.view);
      setPersonId(state.personId);
      writeUrl(state, mode);
    },
    [date, viewParam, personId, writeUrl],
  );

  useEffect(() => {
    function onPop() {
      const q = new URLSearchParams(window.location.search);
      const w = q.get("week");
      const v = q.get("view");
      const p = q.get("person");
      setDate(w && isIsoDate(w) ? w : props.today);
      setViewParam(v === "day" || v === "week" || v === "month" ? v : null);
      setPersonId(p && people.some((x) => x.id === p) ? p : viewerId);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [people, viewerId, props.today]);

  // Load the week's entries, and the person's projects, when the week or the person changes.
  useEffect(() => {
    if (loadedWeek.current === weekKey) return;
    const id = ++request.current;
    const personChanged = loadedPerson.current !== personId;
    setLoading(true);
    Promise.all([
      listEntries(slug, personId, range[0], range[range.length - 1]),
      personChanged ? pickerFor(slug, personId) : Promise.resolve(null),
    ]).then(([list, nextPicker]) => {
      if (id !== request.current) return;
      setLoading(false);
      if (!list.ok) {
        toast.show({ message: list.error, tone: "error" });
        return;
      }
      loadedWeek.current = weekKey;
      setEntries(list.entries);
      if (nextPicker) {
        loadedPerson.current = personId;
        if (nextPicker.ok) {
          setPicker({ projects: nextPicker.projects, labels: nextPicker.labels });
          setQuickProject(null);
          setQuickTask(null);
        } else toast.show({ message: nextPicker.error, tone: "error" });
      }
    });
  }, [weekKey, personId, range, slug, toast]);

  // A stopped timer (this tab or another) adds its entry when it belongs to the shown person.
  useEffect(() => {
    function onTimerEntry(e: Event) {
      const entry = (e as CustomEvent<Entry>).detail;
      if (!entry || entry.memberId !== personId) return;
      setEntries((list) => (list.some((x) => x.id === entry.id) ? list : [...list, entry]));
    }
    window.addEventListener(TIMER_ENTRY_EVENT, onTimerEntry);
    return () => window.removeEventListener(TIMER_ENTRY_EVENT, onTimerEntry);
  }, [personId]);

  // Entries the person confirmed in the assistant panel: add or replace, and remove deleted ones.
  useEffect(() => {
    function onAssistant(e: Event) {
      const detail = (e as CustomEvent<AssistantEntriesDetail>).detail;
      if (!detail) return;
      const saved = detail.saved.filter((x) => x.memberId === personId && days.includes(x.entryDate));
      const gone = new Set([...detail.deletedIds, ...detail.saved.map((x) => x.id)]);
      setEntries((list) => [
        ...list.filter((x) => !gone.has(x.id)),
        ...saved,
      ]);
    }
    window.addEventListener(ASSISTANT_ENTRIES_EVENT, onAssistant);
    return () => window.removeEventListener(ASSISTANT_ENTRIES_EVENT, onAssistant);
  }, [personId, days]);

  // ---- Writes. Each one changes the screen first and puts it back with a toast if the server refuses.

  const toInput = useCallback(
    (values: EntryValues, id?: string): SaveEntryInput => ({
      id,
      memberId: personId,
      projectId: values.projectId,
      taskId: values.taskId,
      entryDate: values.entryDate,
      minutes: values.minutes,
      note: values.note,
      startsAt: values.start !== null ? zonedToUtc(values.entryDate, values.start, timezone) : undefined,
      endsAt: values.start !== null && values.end !== null ? zonedToUtc(values.entryDate, values.end, timezone) : undefined,
      ...(values.asana !== undefined ? { asanaTaskGid: values.asana?.gid ?? null } : {}),
      ...(values.billable !== undefined ? { billable: values.billable } : {}),
    }),
    [personId, timezone],
  );

  const create = useCallback(
    async (values: EntryValues) => {
      const tmp: Entry = { ...values, id: `tmp-${++tempId}`, memberId: personId };
      setEntries((list) => [...list, tmp]);
      const res = await saveEntry(slug, toInput(values));
      if (res.ok) {
        setEntries((list) => list.map((e) => (e.id === tmp.id ? res.entry : e)));
      } else {
        setEntries((list) => list.filter((e) => e.id !== tmp.id));
        toast.show({ message: res.error, tone: "error" });
      }
      return res.ok;
    },
    [personId, slug, toInput, toast],
  );

  const update = useCallback(
    async (previous: Entry, values: EntryValues) => {
      const next: Entry = { ...previous, ...values };
      setEntries((list) => list.map((e) => (e.id === previous.id ? next : e)));
      const res = await saveEntry(slug, toInput(values, previous.id));
      if (res.ok) {
        setEntries((list) => list.map((e) => (e.id === previous.id ? res.entry : e)));
      } else {
        setEntries((list) => list.map((e) => (e.id === previous.id ? previous : e)));
        toast.show({ message: res.error, tone: "error" });
      }
    },
    [slug, toInput, toast],
  );

  const remove = useCallback(
    async (entry: Entry) => {
      setEntries((list) => list.filter((e) => e.id !== entry.id));
      const res = await deleteEntry(slug, entry.id);
      if (!res.ok) {
        setEntries((list) => [...list, entry]);
        toast.show({ message: res.error, tone: "error" });
        return;
      }
      const values = valuesOf(entry);
      toast.show({
        message: "Entry deleted.",
        duration: 6000,
        action: { label: "Undo", onClick: () => void create(values) },
      });
    },
    [slug, toast, create],
  );

  /**
   * Logs calendar events. Each one shows at once as an entry linked to its event, so its
   * suggestion goes away; a refused one comes back with the reason.
   */
  const logEvents = useCallback(
    async (items: (LogItem & { key: string })[], show: (s: Suggestion) => EntryValues | null, list: Suggestion[]) => {
      const temps = new Map<string, Entry>();
      for (const item of items) {
        const sug = list.find((x) => x.key === item.key);
        const values = sug ? show(sug) : null;
        if (!sug || !values) continue;
        temps.set(item.key, { ...values, id: `tmp-${++tempId}`, memberId: personId, calendar: { calendarId: sug.calendarId, eventId: sug.eventId, startsAt: null, endsAt: null } });
      }
      setEntries((e) => [...e, ...temps.values()]);
      const res = await logCalendarEvents(
        slug,
        items.map((i) => ({ calendarId: i.calendarId, eventId: i.eventId, projectId: i.projectId, taskId: i.taskId, minutes: i.minutes, note: i.note, remember: i.remember })),
      );
      const tempIds = new Set([...temps.values()].map((t) => t.id));
      if (!res.ok) {
        setEntries((e) => e.filter((x) => !tempIds.has(x.id)));
        toast.show({ message: res.error, tone: "error" });
        return { added: [] as Entry[], errors: Object.fromEntries(items.map((i) => [i.key, res.error])) as Record<string, string> };
      }
      const added = res.results.flatMap((r) => (r.ok ? [r.entry] : []));
      const errors: Record<string, string> = {};
      for (const r of res.results) if (!r.ok) errors[r.key] = r.error;
      setEntries((e) => [...e.filter((x) => !tempIds.has(x.id)), ...added]);
      return { added, errors };
    },
    [slug, personId, toast],
  );

  const valuesFor = useCallback(
    (s: Suggestion, v: { projectId: string; taskId: string; minutes: number; note: string }): EntryValues => ({
      projectId: v.projectId,
      taskId: v.taskId,
      entryDate: s.date,
      minutes: v.minutes,
      note: v.note,
      start: s.start,
      end: s.start !== null ? Math.min(1440, s.start + v.minutes) : null,
    }),
    [],
  );

  const undoAdded = useCallback(
    (added: Entry[]) => {
      for (const entry of added) {
        setEntries((list) => list.filter((e) => e.id !== entry.id));
        void deleteEntry(slug, entry.id).then((r) => {
          if (!r.ok) {
            setEntries((list) => [...list, entry]);
            toast.show({ message: r.error, tone: "error" });
          }
        });
      }
    },
    [slug, toast],
  );

  const logOne = useCallback(
    async (s: Suggestion, v: LogValues | null) => {
      const choice = v ?? (s.rule && s.minutes !== null ? { projectId: s.rule.projectId, taskId: s.rule.taskId, minutes: s.minutes, note: s.note, remember: false } : null);
      if (!choice) return;
      const item = { key: s.key, calendarId: s.calendarId, eventId: s.eventId, projectId: choice.projectId, taskId: choice.taskId, minutes: choice.minutes, note: choice.note, remember: choice.remember };
      const { added, errors } = await logEvents([item], (x) => valuesFor(x, choice), [s]);
      if (errors[s.key]) {
        toast.show({ message: errors[s.key], tone: "error" });
        return;
      }
      if (choice.remember) void cal.reload();
      const label = picker.labels.projects[choice.projectId]?.name ?? "the project";
      toast.show({
        message: `Logged ${formatDuration(choice.minutes)} to ${label}.`,
        duration: 6000,
        action: { label: "Undo", onClick: () => undoAdded(added) },
      });
    },
    [logEvents, valuesFor, toast, picker.labels, undoAdded, cal],
  );

  /** Sets "Not work" on one event, on screen first. Returns false when the server refused. */
  const setDismissed = useCallback(
    async (s: Suggestion, dismissed: boolean) => {
      const set = (value: boolean) =>
        cal.patch((d) => ({ ...d, events: d.events.map((e) => (e.calendarId === s.calendarId && e.googleEventId === s.eventId ? { ...e, dismissed: value } : e)) }));
      set(dismissed);
      const r = await dismissCalendarEvent(slug, s.calendarId, s.eventId, dismissed);
      if (r.ok) return true;
      set(!dismissed);
      toast.show({ message: r.error, tone: "error" });
      return false;
    },
    [cal, slug, toast],
  );

  const dismissOne = useCallback(
    async (s: Suggestion) => {
      if (await setDismissed(s, true)) {
        toast.show({ message: "Event hidden.", duration: 6000, action: { label: "Undo", onClick: () => void setDismissed(s, false) } });
      }
    },
    [setDismissed, toast],
  );

  /** "Never suggest events named X", or its undo. */
  const setHidden = useCallback(
    async (s: Suggestion, hidden: boolean) => {
      const r = await hideCalendarTitle(slug, s.title, hidden);
      if (!r.ok) {
        toast.show({ message: r.error, tone: "error" });
        return false;
      }
      await cal.reload();
      return true;
    },
    [cal, slug, toast],
  );

  const hideName = useCallback(
    async (s: Suggestion) => {
      if (!(await setHidden(s, true))) return;
      toast.show({
        message: `Events named "${s.title.length > 40 ? `${s.title.slice(0, 37)}...` : s.title}" are hidden.`,
        duration: 6000,
        action: { label: "Undo", onClick: () => void setHidden(s, false) },
      });
    },
    [setHidden, toast],
  );

  const suggestionActions: SuggestionActions = {
    onOpen: (s, el) => setPanel({ s, el, rect: el.getBoundingClientRect() }),
    onLog: (s) => void logOne(s, null),
    onDismiss: (s) => void dismissOne(s),
  };

  // The person comes back from Google's consent screen with ?calendar=...: say what happened once.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("calendar");
    if (!result) return;
    params.delete("calendar");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    const m = CALENDAR_MESSAGES[result];
    if (m) toast.show({ message: m.message, tone: m.tone });
  }, [toast]);

  /** Reads the person's projects again, after a project is created from a picker. */
  const refreshPicker = useCallback(async () => {
    const r = await pickerFor(slug, personId);
    if (!r.ok) return null;
    setPicker({ projects: r.projects, labels: r.labels });
    return r.projects;
  }, [slug, personId]);

  // ---- Dialog

  const openNew = useCallback(
    (day: string, start: number | null = null, end: number | null = null) => {
      const p = picker.projects.find((x) => x.id === quickProject);
      setDialog({
        entry: null,
        projectId: p?.id ?? null,
        taskId: p && quickTask && p.tasks.some((t) => t.id === quickTask) ? quickTask : (p?.tasks[0]?.id ?? null),
        date: day,
        minutes: start !== null && end !== null ? end - start : null,
        start,
        note: "",
      });
    },
    [picker.projects, quickProject, quickTask],
  );

  // "Add time" on a project row and "New entry" in the command menu open here with ?new=1 and an
  // optional project; the query is removed once the dialog opens.
  const openedFromUrl = useRef(false);
  useEffect(() => {
    if (openedFromUrl.current) return;
    openedFromUrl.current = true;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") !== "1") return;
    const p = picker.projects.find((x) => x.id === params.get("project"));
    params.delete("new");
    params.delete("project");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    if (p) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- opens the dialog the URL asked for, once
      setDialog({ entry: null, projectId: p.id, taskId: taskForProject(p, null), date: today, minutes: null, start: null, note: "" });
    } else openNew(today);
  }, [picker.projects, today, openNew]);

  const openEdit = useCallback((entry: Entry) => {
    setDialog({
      entry,
      projectId: entry.projectId,
      taskId: entry.taskId,
      date: entry.entryDate,
      minutes: entry.minutes,
      start: entry.start,
      note: entry.note,
    });
  }, []);

  function onDialogSave(values: EntryValues, entry: Entry | null) {
    setDialog(null);
    setQuickProject(values.projectId);
    setQuickTask(values.taskId);
    if (entry) void update(entry, values);
    else void create(values);
  }

  function onDuplicate(values: EntryValues) {
    setDialog(null);
    // A timed copy goes right after the original when it fits the day; otherwise it has no time.
    if (values.start !== null && values.end !== null && values.end + values.minutes <= 1440) {
      void create({ ...values, start: values.end, end: values.end + values.minutes });
    } else {
      void create({ ...values, start: null, end: null });
    }
    toast.show({ message: "Entry duplicated." });
  }

  function onCalendarChange(entry: Entry, patch: EntryPatch) {
    void update(entry, { ...valuesOf(entry), ...patch });
  }

  // ---- Navigation

  const step = useCallback(
    (direction: 1 | -1) => {
      if (view === "day") go({ date: addDays(date, direction) });
      else if (view === "month") go({ date: addMonthsTo(date, direction) });
      else go({ date: addDays(date, 7 * direction) });
    },
    [view, date, go],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isTyping(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "n") {
        e.preventDefault();
        openNew(days.includes(date) ? date : today);
      } else if (key === "t") {
        go({ date: today });
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      } else if (key === "d") {
        go({ view: "day" }, "replace");
      } else if (key === "w") {
        go({ view: "week" }, "replace");
      } else if (key === "m") {
        go({ view: "month" }, "replace");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openNew, go, step, days, date, today]);

  // ---- Copy

  // Day view copies from the last earlier day that has entries; week view copies the week before.
  const weekFrom = days.map((d) => addDays(d, -7));
  const targetHasEntries = view === "day" ? dayTotal > 0 : weekEntries.length > 0;

  async function copy() {
    setCopying(true);
    const res = view === "day" ? await copyFromLastDay(slug, personId, date) : await copyEntries(slug, personId, weekFrom, days);
    setCopying(false);
    if (!res.ok) {
      toast.show({ message: res.error, tone: "error" });
      return;
    }
    setEntries((list) => [...list, ...res.entries]);
    const from: string | null = "from" in res && typeof res.from === "string" ? res.from : null;
    const parts: string[] = [];
    if (view === "day" && from === null) parts.push("No earlier day has entries to copy.");
    else if (res.copied === 0 && res.skipped === 0) parts.push("Last week has no entries to copy.");
    else {
      const source = view === "day" && from ? dayTitle(from) : "last week";
      parts.push(`Copied ${res.copied} ${res.copied === 1 ? "entry" : "entries"} from ${source}.`);
    }
    if (res.skipped > 0) parts.push(`${res.skipped} skipped because the month is closed.`);
    toast.show({ message: parts.join(" ") });
  }

  function onQuickSubmit(values: { projectId: string; taskId: string; minutes: number; note: string }) {
    void create({ ...values, entryDate: date, start: null, end: null });
    return true;
  }

  // "Log all" covers what is on screen: the week, or the selected day in day view.
  const visibleSuggestions = view === "day" ? cal.suggestions.filter((x) => x.date === date) : cal.suggestions;
  const rememberedCount = visibleSuggestions.filter((x) => x.rule && x.minutes !== null).length;

  async function submitLogAll(items: (LogItem & { key: string })[]) {
    setLogAllBusy(true);
    const { added, errors } = await logEvents(
      items,
      (x) => {
        const item = items.find((i) => i.key === x.key)!;
        return valuesFor(x, { projectId: item.projectId, taskId: item.taskId, minutes: x.minutes ?? 0, note: item.note });
      },
      visibleSuggestions,
    );
    setLogAllBusy(false);
    setLogAllErrors(errors);
    if (items.some((i) => i.remember)) void cal.reload();
    const failed = Object.keys(errors).length;
    if (failed === 0) setLogAll(false);
    if (added.length > 0) {
      toast.show({
        message: `Logged ${added.length} ${added.length === 1 ? "entry" : "entries"}.${failed ? ` ${failed} not logged.` : ""}`,
        duration: 6000,
        action: { label: "Undo", onClick: () => undoAdded(added) },
      });
    }
  }

  const stepLabel = view;
  const timeOffProjects = new Set(picker.projects.filter((p) => p.type === "time_off").map((p) => p.id));
  const suggestionCounts: Record<string, number> = {};
  for (const x of cal.suggestions) suggestionCounts[x.date] = (suggestionCounts[x.date] ?? 0) + 1;
  const isAuto = viewParam === null;

  return (
    <section className={styles.screen} aria-busy={loading || undefined}>
      <header className={styles.toolbar}>
        <div className={styles.heading}>
          <h1 className={styles.title}>{view === "day" ? dayTitle(date) : view === "month" ? monthTitle(date) : weekTitle(days)}</h1>
          {canPickPerson ? (
            <div className={styles.sub}>
              <Select
                size="sm"
                aria-label="Person"
                className={styles.personPicker}
                options={people.map((p) => ({ value: p.id, label: p.id === viewerId ? `${p.name} (you)` : p.name }))}
                leading={person ? <Avatar name={person.name} src={person.avatarUrl} size={20} /> : undefined}
                value={personId}
                onChange={(e) => go({ personId: e.target.value })}
              />
            </div>
          ) : null}
        </div>
        <p className={styles.figure}>
          <span className={styles.figureValue} data-testid="week-total">
            {formatDuration(weekTotal)}
          </span>
          <span className={styles.figureMeter} aria-hidden="true">
            <span style={{ width: `${weekCapacity ? Math.min(100, Math.round((weekTotal / weekCapacity) * 100)) : 0}%` }} />
          </span>
          <span className={styles.figureLabel}>
            of <span className="tabular">{formatDuration(weekCapacity)}</span> logged this {view === "month" ? "month" : "week"}
          </span>
        </p>
        <div className={styles.controls}>
          <div className={styles.step}>
            <IconButton size="sm" variant="secondary" label={`Previous ${stepLabel}`} icon={<IconPrevious size={16} />} onClick={() => step(-1)} />
            <Button variant="secondary" size="sm" onClick={() => go({ date: today })}>
              Today
            </Button>
            <IconButton size="sm" variant="secondary" label={`Next ${stepLabel}`} icon={<IconNext size={16} />} onClick={() => step(1)} />
          </div>
          <div className={styles.views}>
            <Tabs
              size="sm"
              aria-label="Calendar view"
              value={view}
              onChange={(v) => go({ view: v as View }, "replace")}
              items={[
                { value: "day", label: "Day" },
                { value: "week", label: "Week" },
                { value: "month", label: "Month" },
              ]}
            />
          </div>
          <Tooltip label="AI usage">
            <Link href={`/w/${slug}/time/usage`} className={buttonClass("secondary", "sm", true)} aria-label="AI usage">
              <IconAiUsage size={16} />
            </Link>
          </Tooltip>
          <span className={styles.spacer} />
          {calStatus === "disconnected" && ownScreen && !demo ? (
            <a href={`/api/google/calendar/start?w=${encodeURIComponent(slug)}`} className={buttonClass("secondary", "sm")}>
              <GoogleMark size={16} className={calStyles.gMark} />
              <span>Connect Google Calendar</span>
            </a>
          ) : null}
          {calStatus === "connected" && ownScreen ? (
            <>
              {rememberedCount >= 2 && view !== "month" ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<IconMarkAllRead size={16} />}
                  onClick={() => {
                    setLogAllErrors({});
                    setLogAll(true);
                  }}
                >
                  Log all <span className="tabular">{rememberedCount}</span>
                </Button>
              ) : null}
              <IconButton
                size="sm"
                variant="secondary"
                icon={<IconFetch size={16} />}
                label="Refresh Google Calendar events"
                loading={cal.syncing}
                onClick={() => void cal.refresh()}
              />
            </>
          ) : null}
          <DemoReadOnly>
          {view === "month" ? null : <IconButton
            size="sm"
            variant="secondary"
            icon={<IconCopy size={16} />}
            label={
              targetHasEntries
                ? `Copy works on an empty ${view === "day" ? "day" : "week"}`
                : view === "day"
                  ? "Copy from the last day with entries"
                  : "Copy entries from last week"
            }
            onClick={() => {
              if (!targetHasEntries && !loading) void copy();
            }}
            loading={copying}
            aria-disabled={targetHasEntries || loading || undefined}
          />}
          {props.expenses ? (
            <IconButton
              size="sm"
              variant="secondary"
              icon={<IconExpenses size={16} />}
              label={`Add expense on ${dayTitle(date)}`}
              onClick={() => setExpenseDialog({ expense: null, date, memberId: personId !== viewerId ? personId : undefined })}
            />
          ) : null}
          <Button
            variant={timerRunning ? "secondary" : "highlight"}
            size="sm"
            className={styles.newEntry}
            icon={<IconAdd size={16} />}
            shortcut="N"
            onClick={() => openNew(date)}
          >
            New entry
          </Button>
          </DemoReadOnly>
        </div>
      </header>

      {calStatus === "reconnect" && ownScreen ? (
        <p className={calStyles.notice}>
          <GoogleMark size={14} className={calStyles.gMark} />
          <span>Google Calendar stopped sharing your events with this app.</span>
          <a href={`/api/google/calendar/start?w=${encodeURIComponent(slug)}`} className={buttonClass("secondary", "sm")}>
            Reconnect
          </a>
        </p>
      ) : null}

      <div className={styles.quickWrap}>
        {/* The public demo leaves the quick entry row out: it only adds entries. */}
        {demo ? null : (
        <QuickEntry
          date={date}
          projects={picker.projects}
          projectId={quickProject}
          taskId={quickTask}
          notesRequired={notesRequired}
          onProjectChange={(p, t) => {
            setQuickProject(p);
            setQuickTask(t);
          }}
          onTaskChange={setQuickTask}
          onSubmit={onQuickSubmit}
          onProjectCreated={async (id) => {
            const next = await refreshPicker();
            const p = next?.find((x) => x.id === id);
            setQuickProject(id);
            setQuickTask(p ? taskForProject(p, null) : null);
          }}
        />
        )}
        {view === "month" ? (
          monthEntries.length === 0 && !loading ? (
            <p className={styles.hint}>No entries this month. Choose a day, then enter a duration above and press Enter.</p>
          ) : null
        ) : weekEntries.length === 0 && !loading ? (
          <p className={styles.hint}>
            No entries this week. Enter a duration above and press Enter, or drag on the calendar to add a timed entry.
          </p>
        ) : null}
      </div>

      {view === "month" ? (
        <MonthCalendar
          days={range}
          month={monthKey}
          today={today}
          selected={date}
          entries={entries}
          labels={picker.labels}
          capacityOf={(d) => (holidays[d] ? 0 : capacityOn(d, weekly))}
          holidays={holidays}
          timeOffProjects={timeOffProjects}
          suggestionCounts={calStatus === "connected" && ownScreen ? suggestionCounts : null}
          onSelect={(d) => go({ date: d }, "replace")}
          onOpen={(d) => go({ date: d, view: "day" })}
        />
      ) : null}
      {view === "week" || isAuto ? (
        <div className={isAuto ? styles.autoWeek : undefined} data-view="week">
          <WeekCalendar
            days={days}
            today={today}
            nowMinutes={nowMinutes}
            selected={date}
            entries={entries}
            labels={picker.labels}
            capacities={capacities}
            totals={totals}
            onSelectDay={(d) => go({ date: d }, "replace")}
            onCreate={(d, s, e) => openNew(d, s, e)}
            onOpen={openEdit}
            onChange={onCalendarChange}
            suggestions={cal.suggestions}
            suggestionActions={ownScreen ? suggestionActions : undefined}
            changed={changedIds}
          />
        </div>
      ) : null}
      {view === "day" || isAuto ? (
        <div className={`${styles.dayView} ${isAuto ? styles.autoDay : ""}`} data-view="day">
          <WeekStrip
            days={days}
            today={today}
            selected={date}
            totals={totals}
            capacities={capacities}
            onSelect={(d) => go({ date: d }, "replace")}
          />
          <DayList date={date} entries={entries} labels={picker.labels} capacity={capacityOn(date, weekly)} onOpen={openEdit} />
          {ownScreen ? <DaySuggestions date={date} suggestions={cal.suggestions} labels={picker.labels} actions={suggestionActions} /> : null}
        </div>
      ) : null}

      <EntryDialog
        billed={invoicesOn ? { slug } : null}
        state={dialog}
        projects={picker.projects}
        projectLabel={(id) => picker.labels.projects[id] ?? null}
        notesRequired={notesRequired}
        onClose={() => setDialog(null)}
        onSave={onDialogSave}
        onDuplicate={onDuplicate}
        onDelete={(entry) => {
          setDialog(null);
          void remove(entry);
        }}
        onProjectCreated={async () => {
          await refreshPicker();
        }}
        calendarChange={dialog?.entry ? (cal.changes.get(dialog.entry.id) ?? null) : null}
        timezone={timezone}
        onCalendarChange={async (entry, mode) => {
          const r = await applyCalendarChange(slug, entry.id, mode);
          if (!r.ok) {
            toast.show({ message: r.error, tone: "error" });
            return;
          }
          setEntries((list) => list.map((e) => (e.id === entry.id ? r.entry : e)));
          setDialog(null);
          toast.show({ message: mode === "update" ? "Entry updated to the event's time." : "Entry kept as it is." });
        }}
      />

      {props.expenses ? (
        <ExpenseDialog
          slug={slug}
          state={expenseDialog}
          onClose={() => setExpenseDialog(null)}
          projects={picker.projects}
          categories={props.expenses.categories}
          canSetBillableAll={props.expenses.canSetBillableAll}
          onProjectCreated={refreshPicker}
        />
      ) : null}

      {panel ? (
        <SuggestionPanel
          key={panel.s.key}
          suggestion={panel.s}
          anchor={panel.rect}
          returnFocus={panel.el}
          projects={picker.projects}
          clientDomains={cal.data?.clientDomains ?? {}}
          recentProjectIds={recentProjectIds}
          notesRequired={notesRequired}
          onClose={() => setPanel(null)}
          onLog={(values) => {
            setPanel(null);
            void logOne(panel.s, values);
          }}
          onNotWork={() => {
            setPanel(null);
            void dismissOne(panel.s);
          }}
          onNeverSuggest={() => {
            setPanel(null);
            void hideName(panel.s);
          }}
        />
      ) : null}

      <LogAllDialog
        open={logAll}
        title={view === "day" ? `Log calendar events on ${dayTitle(date)}` : "Log calendar events this week"}
        suggestions={visibleSuggestions}
        labels={picker.labels}
        projects={picker.projects}
        clientDomains={cal.data?.clientDomains ?? {}}
        recentProjectIds={recentProjectIds}
        notesRequired={notesRequired}
        errors={logAllErrors}
        busy={logAllBusy}
        onClose={() => setLogAll(false)}
        onSubmit={(items) => void submitLogAll(items)}
      />
    </section>
  );
}

