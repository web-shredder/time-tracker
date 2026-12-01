"use client";

import { useCallback, useEffect, useSyncExternalStore, useLayoutEffect, useMemo, useReducer, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { formatDuration, parseDuration } from "@/domain/duration";
import { zonedToUtc } from "@/domain/zoned";
import { nextView, pushPair, recentPairs, sizeFor, STOPPED_MS, windowClock, type Pair, type StoppedRun, type WindowView } from "@/domain/timer-window";
import { saveEntry } from "@/server/entries";
import type { Entry, PickerProject } from "@/server/time-types";
import { startTimer, stopTimer, discardTimer, undoTimerStop, updateTimer } from "@/server/timer";
import { recentEntryPairs } from "@/server/timer-window";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Input, Textarea } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconCheck, IconClose, IconDelete, IconEdit, IconPlay, IconReset, IconStop } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Tooltip } from "@/ui/Tooltip";
import { brand } from "@/brand/config";
import { useCreate, type CreatedProject } from "../../_create/CreateProvider";
import { ASSISTANT_ENTRIES_EVENT, type AssistantEntriesDetail } from "../../assistant/AssistantProvider";
import { useNewProject } from "../newProject";
import { TaskPicker, taskForProject } from "../../time/TaskPicker";
import { AsanaTaskPicker, type AsanaChoice } from "../../time/AsanaTaskPicker";
import { useTimer } from "../Timer";
import styles from "./TimerWindow.module.css";

/*
  The timer window's contents, the same in the Picture-in-Picture window (rendered from the tab's
  React tree through a portal) and in the standalone window at /timer-window/[slug].
  The composition is written at the top of TimerWindow.module.css.
*/

type Props = {
  slug: string;
  timezone: string;
  /** "popup": the ordinary window, which cannot stay on top; it says so once. */
  mode: "pip" | "popup";
  /** Asks the host to resize the window for a view (only works inside a user gesture). */
  onSize?: (size: { width: number; height: number }) => void;
  /** The standalone window: whether the person may create projects (owner, admin, manager). */
  canCreateProjects?: boolean;
};

/** Messages between the timer window and the tracker tab about a project created for the window. */
export type NewProjectMessage = { type: "new-project" } | { type: "project-created"; project: CreatedProject };

export function newProjectChannel(slug: string): string {
  return `timer-window-new-project:${slug}`;
}

/** Shown in the window while the New project dialog is open in the tracker tab. */
export const NEW_PROJECT_ELSEWHERE = "New project is open in the tracker tab.";

const NOTICE_KEY = "timer-window-notice-seen";
const NO_PROJECTS: PickerProject[] = [];
const noSubscribe = () => () => {};

function subscribeOnline(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

// Whether this window says that it cannot stay on top: only the first time it opens in this browser.
let noticeOnce: boolean | null = null;
function readNotice(): boolean {
  if (noticeOnce === null) {
    try {
      noticeOnce = !localStorage.getItem(NOTICE_KEY);
      localStorage.setItem(NOTICE_KEY, "1");
    } catch {
      noticeOnce = true;
    }
  }
  return noticeOnce;
}

/** The running time, ticking on the timers of the window it is drawn in, so a hidden tab does not slow it. */
function Clock({ startedAt, skew, className }: { startedAt: string; skew: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const text = () => windowClock(Date.now() + skew - Date.parse(startedAt));
  const [value, setValue] = useState(text);
  useEffect(() => {
    const view = ref.current?.ownerDocument.defaultView ?? window;
    const tick = () => setValue(windowClock(Date.now() + skew - Date.parse(startedAt)));
    tick();
    let interval = 0;
    const offset = 1000 - ((Date.now() + skew - Date.parse(startedAt)) % 1000);
    const first = view.setTimeout(() => {
      tick();
      interval = view.setInterval(tick, 1000);
    }, offset);
    return () => {
      view.clearTimeout(first);
      view.clearInterval(interval);
    };
  }, [startedAt, skew]);
  return (
    <span ref={ref} className={className} data-long={value.length > 7 ? "" : undefined} suppressHydrationWarning>
      {value}
    </span>
  );
}

/** A name cut short at the window's width, shown in full in a tooltip. */
function Name({ text, className }: { text: string; className: string }) {
  return (
    <Tooltip label={text} ifTruncated side="bottom">
      <span className={className} data-truncate="">
        {text}
      </span>
    </Tooltip>
  );
}

function Brand() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={styles.brand} src={brand.markUrl} alt={brand.name} width={16} height={16} />
  );
}

/** asana: the Asana task chosen in the form; undefined keeps the timer's own. */
type FormValues = { projectId: string | null; taskId: string | null; note: string; duration: string; asana?: AsanaChoice };

export function TimerWindow({ slug, timezone, mode, onSize, canCreateProjects = false }: Props) {
  const api = useTimer();
  const create = useCreate();
  const router = useRouter();
  const [elsewhere, setElsewhere] = useState(false);
  const waiting = useRef<((p: CreatedProject) => void) | null>(null);
  const [view, dispatch] = useReducer(nextView, { kind: "compact" } as WindowView);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const [allPairs, setAllPairs] = useState<Pair[] | null>(null);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const notice = useSyncExternalStore(noSubscribe, () => mode === "popup" && readNotice(), () => false);
  const [values, setValues] = useState<FormValues>({ projectId: null, taskId: null, note: "", duration: "" });
  const rootRef = useRef<HTMLDivElement>(null);
  const lastTimer = useRef(api?.timer ?? null);

  const timer = api?.timer ?? null;
  const projects = api?.projects ?? NO_PROJECTS;
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  if (timer) lastTimer.current = timer;

  const pairs = useMemo(
    () => recentPairs(allPairs ?? [], projects, 3, timer ? { projectId: timer.projectId, taskId: timer.taskId } : null),
    [allPairs, projects, timer],
  );

  // The recent pairs, read once when the window opens; stops and starts here keep them current.
  useEffect(() => {
    let live = true;
    recentEntryPairs(slug).then((res) => {
      if (live && res.ok) setAllPairs(res.pairs);
    });
    return () => {
      live = false;
    };
  }, [slug]);

  // The standalone window reads the timer again when it gets focus.
  useEffect(() => {
    if (mode !== "popup") return;
    const focus = () => void api?.reload();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
    // api.reload is stable for the slug; the listeners are set once per window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // A timer stopped or discarded elsewhere closes the form bound to it.
  const running = Boolean(timer);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) dispatch({ type: "timerGone" });
    wasRunning.current = running;
  }, [running]);

  // A stop in the tab shows its entry here too.
  useEffect(() => {
    const view = window;
    function onEntry(e: Event) {
      const entry = (e as CustomEvent<Entry>).detail;
      const t = lastTimer.current;
      if (!entry || !t || entry.projectId !== t.projectId || entry.taskId !== t.taskId) return;
      setAllPairs((list) => pushPair(list ?? [], { projectId: entry.projectId, taskId: entry.taskId }, 12));
      dispatch({ type: "stopped", run: runFrom(entry, t.startedAt) });
    }
    view.addEventListener("timer-entry", onEntry);
    return () => view.removeEventListener("timer-entry", onEntry);
  }, []);

  // The confirmation leaves after a few seconds, unless the pointer or focus is inside the window.
  const hovering = useRef(false);
  useEffect(() => {
    if (view.kind !== "stopped") return;
    const win = rootRef.current?.ownerDocument.defaultView ?? window;
    let id = 0;
    const arm = () => {
      id = win.setTimeout(() => {
        if (hovering.current) arm();
        else dispatch({ type: "expire" });
      }, STOPPED_MS);
    };
    arm();
    return () => win.clearTimeout(id);
  }, [view]);

  // Ask for the size the view needs. Works inside a click; elsewhere the browser refuses quietly.
  const size = sizeFor(view, { running, pairs: allPairs === null ? 3 : pairs.length, notice, error: Boolean(error) || elsewhere });
  useLayoutEffect(() => {
    onSize?.(size);
    // Only the size matters, not the callback's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height]);

  // Focus: the first field of a form, the note field when a note is required.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // The field a person most often changes: the note of a running timer, the duration of an
    // entry, the project of a new timer.
    const selector =
      view.kind === "note"
        ? "[data-note]"
        : view.kind === "entry"
          ? "[data-duration]"
          : view.kind === "form"
            ? running
              ? "[data-note]"
              : "[data-first] input"
            : null;
    const target = selector ? root.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector) : null;
    if (target) {
      target.focus();
      if ("setSelectionRange" in target && target.value) target.setSelectionRange(target.value.length, target.value.length);
    }
    // Focus moves when the view changes, not on each timer tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.kind]);

  // The standalone window hears back from the tracker tab when the project is created.
  useEffect(() => {
    if (mode !== "popup" || typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(newProjectChannel(slug));
    bc.onmessage = (e: MessageEvent<NewProjectMessage>) => {
      if (e.data?.type !== "project-created" || !waiting.current) return;
      const done = waiting.current;
      waiting.current = null;
      setElsewhere(false);
      router.refresh();
      done(e.data.project);
    };
    return () => bc.close();
  }, [mode, slug, router]);

  // The window is too small for the New project dialog: it opens in the tracker tab instead.
  const canCreate = mode === "pip" ? Boolean(create?.canCreate) : canCreateProjects;
  const openElsewhere = (onCreated: (p: CreatedProject) => void) => {
    setElsewhere(true);
    if (mode === "pip" && create) {
      // This code runs in the tracker tab's document; focus brings that tab forward.
      window.focus();
      create.openProject({
        onCreated: (p) => {
          setElsewhere(false);
          onCreated(p);
        },
      });
      return;
    }
    waiting.current = onCreated;
    window.opener?.focus();
    const bc = new BroadcastChannel(newProjectChannel(slug));
    bc.postMessage({ type: "new-project" } satisfies NewProjectMessage);
    bc.close();
  };
  const selectProject = useCallback(
    (projectId: string, taskId: string | null) => setValues((v) => ({ ...v, projectId, taskId })),
    [],
  );
  const newProject = useNewProject({
    projects,
    projectId: values.projectId,
    taskId: values.taskId,
    select: selectProject,
    open: canCreate ? openElsewhere : undefined,
  });

  if (!api) return null;

  function run(work: () => Promise<void>) {
    setError(null);
    startTransition(work);
  }

  function runFrom(entry: Entry, startedAt: string): StoppedRun {
    return {
      entryId: entry.id,
      projectId: entry.projectId,
      taskId: entry.taskId,
      note: entry.note,
      minutes: entry.minutes,
      startedAt,
      entryDate: entry.entryDate,
      start: entry.start,
      memberId: entry.memberId,
    };
  }

  const announceChange = (detail: AssistantEntriesDetail) => {
    window.dispatchEvent(new CustomEvent<AssistantEntriesDetail>(ASSISTANT_ENTRIES_EVENT, { detail }));
  };

  function start(pair: Pair, note = "", asanaTaskGid?: string | null) {
    run(async () => {
      const res = await startTimer(slug, { ...pair, note, ...(asanaTaskGid !== undefined ? { asanaTaskGid } : {}) });
      if (!res.ok) return setError(res.error);
      api!.sync(res.timer, res.serverNow);
      api!.announce(res.stopped ? [res.stopped] : []);
      setAllPairs((list) => pushPair(list ?? [], pair, 12));
      dispatch({ type: "started" });
    });
  }

  function stop(note?: string) {
    const t = timer;
    if (!t) return;
    run(async () => {
      const res = await stopTimer(slug, note !== undefined ? { note } : undefined);
      if (!res.ok) {
        if (res.needsNote) {
          setValues((v) => ({ ...v, note: "" }));
          dispatch({ type: "needsNote" });
        } else setError(res.error);
        return;
      }
      lastTimer.current = null;
      api!.sync(null);
      api!.announce([res.entry]);
      setAllPairs((list) => pushPair(list ?? [], { projectId: t.projectId, taskId: t.taskId }, 12));
      dispatch({ type: "stopped", run: runFrom(res.entry, t.startedAt) });
    });
  }

  function discard() {
    run(async () => {
      const res = await discardTimer(slug);
      if (!res.ok) return setError(res.error);
      api!.sync(null);
      api!.announce([]);
      dispatch({ type: "collapse" });
    });
  }

  function openForm() {
    setError(null);
    if (timer) setValues({ projectId: timer.projectId, taskId: timer.taskId, note: timer.note, duration: "" });
    else setValues({ projectId: null, taskId: null, note: "", duration: "" });
    dispatch({ type: timer ? "edit" : "new" });
  }

  function openEntry(r: StoppedRun) {
    setError(null);
    setValues({ projectId: r.projectId, taskId: r.taskId, note: r.note, duration: formatDuration(r.minutes) });
    dispatch({ type: "editEntry" });
  }

  function saveForm() {
    const { projectId, taskId, note } = values;
    if (!projectId) return setError("Choose a project.");
    if (!taskId) return setError("Choose a task.");
    const asanaTaskGid = values.asana === undefined ? undefined : (values.asana?.gid ?? null);
    if (timer) {
      run(async () => {
        const res = await updateTimer(slug, { projectId, taskId, note, ...(asanaTaskGid !== undefined ? { asanaTaskGid } : {}) });
        if (!res.ok) return setError(res.error);
        api!.sync(res.timer, res.serverNow);
        api!.announce([]);
        dispatch({ type: "collapse" });
      });
    } else {
      start({ projectId, taskId }, note, asanaTaskGid);
    }
  }

  function saveStopped(r: StoppedRun) {
    const { projectId, taskId, note } = values;
    if (!projectId) return setError("Choose a project.");
    if (!taskId) return setError("Choose a task.");
    const parsed = parseDuration(values.duration);
    if (!parsed.ok) return setError(parsed.error);
    const minutes = parsed.minutes;
    // Keep the start time when the entry still ends by midnight; otherwise save it without times.
    const timed = r.start !== null && r.start + minutes <= 1440;
    run(async () => {
      const res = await saveEntry(slug, {
        id: r.entryId,
        memberId: r.memberId,
        projectId,
        taskId,
        entryDate: r.entryDate,
        minutes,
        note,
        startsAt: timed ? zonedToUtc(r.entryDate, r.start!, timezone) : undefined,
        endsAt: timed ? zonedToUtc(r.entryDate, r.start! + minutes, timezone) : undefined,
      });
      if (!res.ok) return setError(res.error);
      announceChange({ saved: [res.entry], deletedIds: [] });
      api!.announce([]);
      dispatch({ type: "entrySaved", run: { ...runFrom(res.entry, r.startedAt) } });
    });
  }

  function undo(r: StoppedRun) {
    run(async () => {
      const res = await undoTimerStop(slug, {
        entryId: r.entryId,
        projectId: r.projectId,
        taskId: r.taskId,
        note: r.note,
        startedAt: r.startedAt,
      });
      if (!res.ok) return setError(res.error);
      api!.sync(res.timer, res.serverNow);
      api!.announce([]);
      announceChange({ saved: [], deletedIds: [r.entryId] });
      dispatch({ type: "undone" });
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && (view.kind === "form" || view.kind === "entry" || view.kind === "note")) {
      e.preventDefault();
      setError(null);
      dispatch({ type: "collapse" });
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      if (view.kind === "form") {
        e.preventDefault();
        saveForm();
      } else if (view.kind === "entry") {
        e.preventDefault();
        saveStopped(view.run);
      }
    }
  }

  const disabled = busy || !online;
  const status = !online ? <span className={styles.status}>Offline</span> : null;

  let body: ReactNode;
  if (view.kind === "form" || view.kind === "entry") {
    const editingEntry = view.kind === "entry";
    const title = editingEntry ? "Edit entry" : timer ? "Edit timer" : "New timer";
    const project = (values.projectId ? byId.get(values.projectId) : null) ?? null;
    body = (
      <form
        className={styles.form}
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (view.kind === "entry") saveStopped(view.run);
          else saveForm();
        }}
      >
        <header className={styles.head}>
          <Brand />
          <span className={styles.rule} aria-hidden="true" />
          <h1 className={styles.title}>{title}</h1>
          {status}
          <IconButton
            size="sm"
            label="Close form"
            shortcut="Esc"
            tooltipSide="bottom"
            icon={<IconClose size={16} />}
            onClick={() => {
              setError(null);
              dispatch({ type: "collapse" });
            }}
          />
        </header>
        <div className={styles.fields}>
          {/* Not a <label>: a label passes a click on an option to the input, which reopens the list. */}
          <div className={styles.field} data-first="">
            <span className={styles.label} aria-hidden="true">
              Project
            </span>
            <Combobox
              aria-label="Project"
              aria-invalid={error === "Choose a project." ? true : undefined}
              options={newProject.options}
              value={values.projectId}
              placeholder="Project"
              showGroup={false}
              action={newProject.action}
              onChange={(id) => {
                setError(null);
                setValues((v) => ({ ...v, projectId: id, taskId: taskForProject(byId.get(id), v.taskId), asana: id === v.projectId ? v.asana : null }));
              }}
            />
          </div>
          <div className={styles.field}>
            <span className={styles.label} aria-hidden="true">
              Task
            </span>
            <TaskPicker
              aria-label="Task"
              aria-invalid={error === "Choose a task." ? true : undefined}
              project={project as PickerProject | null}
              value={values.taskId}
              onChange={(id) => setValues((v) => ({ ...v, taskId: id }))}
            />
          </div>
          {editingEntry ? null : (
            <AsanaTaskPicker
              projectId={values.projectId}
              value={values.asana !== undefined ? values.asana : (timer?.asana ?? null)}
              onChange={(asana) => setValues((v) => ({ ...v, asana }))}
              note={values.note}
              onNote={(note) => setValues((v) => ({ ...v, note }))}
              labelClassName={styles.label}
            />
          )}
          <label className={styles.field}>
            <span className={styles.label}>Note</span>
            <Textarea
              data-note=""
              aria-label="Note"
              rows={2}
              className={styles.note}
              placeholder={api.notesRequired ? "What did you work on?" : "Optional"}
              value={values.note}
              onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))}
            />
          </label>
          {editingEntry ? (
            <label className={styles.field}>
              <span className={styles.label}>Duration</span>
              <Input
                data-duration=""
                aria-label="Duration"
                className={styles.duration}
                inputMode="decimal"
                autoComplete="off"
                value={values.duration}
                onChange={(e) => setValues((v) => ({ ...v, duration: e.target.value }))}
              />
            </label>
          ) : null}
        </div>
        {elsewhere ? (
          <p className={styles.info} role="status">
            {NEW_PROJECT_ELSEWHERE}
          </p>
        ) : null}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <footer className={styles.foot}>
          {timer && !editingEntry ? (
            <Button size="sm" variant="quiet" className={styles.flush} icon={<IconDelete size={16} />} onClick={discard} disabled={disabled}>
              Discard timer
            </Button>
          ) : (
            <span />
          )}
          <Button
            size="sm"
            type="submit"
            variant="primary"
            icon={!timer && !editingEntry ? <IconPlay size={12} fill="currentColor" /> : undefined}
            shortcut={timer || editingEntry ? "⌘↵" : undefined}
            loading={busy}
            disabled={!online}
          >
            {editingEntry ? "Save entry" : timer ? "Save" : "Start timer"}
          </Button>
        </footer>
      </form>
    );
  } else if (view.kind === "note" && timer) {
    const project = byId.get(timer.projectId);
    body = (
      <form
        className={styles.noteView}
        aria-label="Note for this timer"
        onSubmit={(e) => {
          e.preventDefault();
          if (values.note.trim() === "") return setError("Add a note to stop the timer.");
          stop(values.note);
        }}
      >
        <header className={styles.head}>
          <Brand />
          <span className={styles.rule} aria-hidden="true" />
          <Logo name={project?.clientName || timer.projectName} src={timer.clientLogoUrl} size={16} />
          <Name text={timer.projectName} className={styles.project} />
          {status}
          <Clock startedAt={timer.startedAt} skew={api.skew} className={styles.clockSmall} />
        </header>
        <label className={styles.field}>
          <span className={styles.label}>This workspace requires a note</span>
          <Input
            data-note=""
            aria-label="Note"
            autoComplete="off"
            placeholder="What did you work on?"
            value={values.note}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setError(null);
              setValues((v) => ({ ...v, note: e.target.value }));
            }}
          />
        </label>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <footer className={styles.foot}>
          <Button size="sm" variant="quiet" className={styles.flush} onClick={() => dispatch({ type: "collapse" })}>
            Keep running
          </Button>
          <Button size="sm" type="submit" variant="highlight" icon={<IconStop size={12} fill="currentColor" />} shortcut="↵" loading={busy} disabled={!online}>
            Stop timer
          </Button>
        </footer>
      </form>
    );
  } else if (view.kind === "stopped") {
    const r = view.run;
    const project = byId.get(r.projectId);
    const task = project?.tasks.find((t) => t.id === r.taskId);
    body = (
      <section className={styles.instrument} aria-label="Entry written">
        <header className={styles.head}>
          <Brand />
          <span className={styles.rule} aria-hidden="true" />
          <Logo name={project?.clientName || project?.name || "Project"} src={project?.clientLogoUrl} size={16} />
          <span className={styles.ident}>
            <Name text={project?.name ?? "Project"} className={styles.project} />
          </span>
          {status}
          <IconButton
            size="sm"
            label="Close"
            tooltipSide="bottom"
            icon={<IconClose size={16} />}
            onClick={() => dispatch({ type: "expire" })}
          />
        </header>
        <Name text={task?.name ?? "Task"} className={styles.task} />
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.readout}>
          <span className={styles.logged}>
            <IconCheck size={16} className={styles.check} />
            <span className={styles.loggedLabel}>Logged</span>
            <span className={styles.loggedTime}>{formatDuration(r.minutes)}</span>
          </span>
          <span className={styles.actions}>
            <Button size="sm" variant="quiet" icon={<IconReset size={14} />} onClick={() => undo(r)} disabled={disabled}>
              Undo
            </Button>
            <Button size="sm" variant="secondary" icon={<IconEdit size={14} />} onClick={() => openEntry(r)} disabled={disabled}>
              Edit
            </Button>
          </span>
        </div>
        <p className="visually-hidden" role="status">
          {`Logged ${formatDuration(r.minutes)} to ${project?.name ?? "the project"}.`}
        </p>
      </section>
    );
  } else if (timer) {
    const project = byId.get(timer.projectId);
    body = (
      <section className={styles.instrument} aria-label="Timer running">
        <header className={styles.head}>
          <Brand />
          <span className={styles.rule} aria-hidden="true" />
          <Logo name={timer.clientName || project?.clientName || timer.projectName} src={timer.clientLogoUrl} size={16} />
          <span className={styles.ident}>
            <Name text={timer.projectName} className={styles.project} />
          </span>
          {status}
          <IconButton
            size="sm"
            label="Edit timer"
            tooltipSide="bottom"
            icon={<IconEdit size={16} />}
            onClick={openForm}
            disabled={disabled}
          />
        </header>
        {/* The live dot sits in the client logo's column, so the task keeps the project's left edge. */}
        <div className={styles.taskRow}>
          <span className={styles.live} aria-hidden="true" />
          <Name text={timer.note ? `${timer.taskName}, ${timer.note}` : timer.taskName} className={styles.taskName} />
        </div>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.readout}>
          <Clock startedAt={timer.startedAt} skew={api.skew} className={styles.clock} />
          {/* The window's one lime element: a labeled control in the app's button shape. */}
          <Button
            variant="highlight"
            className={styles.stop}
            aria-label="Stop timer"
            icon={<IconStop size={10} fill="currentColor" />}
            loading={busy}
            disabled={!online}
            onClick={() => stop()}
          >
            Stop
          </Button>
        </div>
      </section>
    );
  } else {
    body = (
      <section className={styles.idle} aria-label="Start a timer">
        <header className={styles.head}>
          <Brand />
          <span className={styles.rule} aria-hidden="true" />
          <h1 className={styles.title}>{pairs.length ? "Recent" : "No timer running"}</h1>
          {status}
          <Button size="sm" variant="secondary" icon={<IconAdd size={14} />} onClick={openForm} disabled={disabled}>
            New
          </Button>
        </header>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {allPairs !== null && pairs.length === 0 ? (
          <p className={styles.empty}>Your recent projects and tasks appear here after your first entry.</p>
        ) : (
          <ul className={styles.pairs}>
            {pairs.map((p) => {
              const project = byId.get(p.projectId)!;
              const task = project.tasks.find((t) => t.id === p.taskId)!;
              return (
                <li key={`${p.projectId}:${p.taskId}`}>
                  <button
                    type="button"
                    className={styles.pair}
                    disabled={disabled}
                    aria-label={`Start timer for ${project.name}, ${task.name}`}
                    onClick={() => start(p)}
                  >
                    <Logo name={project.clientName || project.name} src={project.clientLogoUrl} size={16} />
                    <span className={styles.pairText}>
                      <span className={styles.pairProject}>{project.name}</span>
                      <span className={styles.pairTask}>{task.name}</span>
                    </span>
                    <span className={styles.pairPlay} aria-hidden="true">
                      <IconPlay size={12} fill="currentColor" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  }

  return (
    <div
      ref={rootRef}
      className={styles.window}
      data-view={view.kind}
      data-running={timer ? "" : undefined}
      aria-busy={busy || undefined}
      onKeyDown={onKeyDown}
      onPointerEnter={() => (hovering.current = true)}
      onPointerLeave={() => (hovering.current = false)}
    >
      {body}
      {notice ? <p className={styles.notice}>This browser cannot keep the window on top.</p> : null}
    </div>
  );
}
