"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { elapsedClock } from "@/domain/timer";
import type { Entry, PickerProject } from "@/server/time-types";
import { discardTimer, getTimer, startTimer, stopTimer } from "@/server/timer";
import type { RunningTimer, TimerState } from "@/server/timer-types";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconDelete, IconMore, IconPlay, IconStop, IconTimer } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Popover } from "@/ui/Popover";
import { useToast } from "@/ui/Toast";
import { formatDuration } from "@/domain/duration";
import { TaskPicker, taskForProject } from "../time/TaskPicker";
import { AsanaTaskLink, AsanaTaskPicker, type AsanaChoice } from "../time/AsanaTaskPicker";
import styles from "./Timer.module.css";
import { useNewProject } from "./newProject";
import { TimerWindowButton } from "./window/TimerWindowHost";

/** Fired on window with the entry a stopped timer wrote, so the Time screen can show it. */
export const TIMER_ENTRY_EVENT = "timer-entry";

type Draft = { projectId: string | null; taskId: string | null; note: string; asana?: AsanaChoice };

/**
 * A screen that already shows a project and task picker (the Time screen's quick entry row)
 * registers it here. While one is registered, the idle top bar shows only a start button, which
 * starts from that picker's selection; askProject moves focus to the picker when nothing is chosen.
 */
export type QuickSource = { projectId: string | null; taskId: string | null; askProject: () => void };

type TimerApi = {
  timer: RunningTimer | null;
  /** Milliseconds to add to Date.now() to get the server clock. */
  skew: number;
  projects: PickerProject[];
  notesRequired: boolean;
  draft: Draft;
  setDraft: (next: Partial<Draft>) => void;
  busy: boolean;
  /** Open while the workspace's required note is missing at stop. */
  askNote: boolean;
  setAskNote: (open: boolean) => void;
  start: () => void;
  /** Starts from the registered quick source's project and task. */
  startQuick: () => void;
  quick: QuickSource | null;
  setQuick: (source: QuickSource | null) => void;
  stop: (note?: string) => void;
  discard: () => void;
  /**
   * For the timer window, which calls the timer actions itself: sets the timer a server action
   * returned, without toasts, so the top bar and the window show the same timer.
   */
  sync: (timer: RunningTimer | null, serverNow?: string) => void;
  /** Shows entries a stop wrote on this tab's screens and tells the other tabs to reload. */
  announce: (entries: Entry[]) => void;
  /** Reads the timer again from the server. */
  reload: () => Promise<void>;
};

const TimerContext = createContext<TimerApi | null>(null);

/** The running timer, or null outside a workspace. */
export function useTimer(): TimerApi | null {
  return useContext(TimerContext);
}

function skewFrom(serverNow: string): number {
  const d = Date.parse(serverNow) - Date.now();
  // Only a real clock difference is corrected; under 5 seconds is network and render time.
  return Math.abs(d) > 5000 ? d : 0;
}

export function TimerProvider({
  slug,
  initial,
  projects,
  notesRequired,
  children,
}: {
  slug: string;
  initial: TimerState | null;
  projects: PickerProject[];
  notesRequired: boolean;
  children: ReactNode;
}) {
  const toast = useToast();
  const [timer, setTimer] = useState<RunningTimer | null>(initial?.timer ?? null);
  const [skew, setSkew] = useState(() => (initial ? skewFrom(initial.serverNow) : 0));
  const [draft, setDraftState] = useState<Draft>({ projectId: null, taskId: null, note: "" });
  const [askNote, setAskNote] = useState(false);
  const [quick, setQuick] = useState<QuickSource | null>(null);
  const [busy, startTransition] = useTransition();
  const channel = useRef<BroadcastChannel | null>(null);

  const setDraft = useCallback((next: Partial<Draft>) => setDraftState((d) => ({ ...d, ...next })), []);

  const publish = useCallback((entries: Entry[]) => {
    for (const entry of entries) window.dispatchEvent(new CustomEvent<Entry>(TIMER_ENTRY_EVENT, { detail: entry }));
  }, []);

  const reload = useCallback(async () => {
    const res = await getTimer(slug);
    if (!res.ok) return;
    setTimer(res.timer);
    setSkew(skewFrom(res.serverNow));
  }, [slug]);

  // Other tabs: a change there reloads the timer here and shows the entry it wrote.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(`timer:${slug}`);
    channel.current = bc;
    bc.onmessage = (e: MessageEvent<{ entries?: Entry[] }>) => {
      void reload();
      if (e.data?.entries?.length) publish(e.data.entries);
    };
    function onVisible() {
      if (document.visibilityState === "visible") void reload();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      bc.close();
      channel.current = null;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [slug, reload, publish]);

  const announce = useCallback(
    (entries: Entry[]) => {
      publish(entries);
      channel.current?.postMessage({ entries });
    },
    [publish],
  );

  const projectName = useCallback(
    (id: string) => projects.find((p) => p.id === id)?.name ?? "the project",
    [projects],
  );

  const begin = useCallback(
    (projectId: string, taskId: string, note: string, asanaTaskGid?: string | null) => {
      startTransition(async () => {
        const res = await startTimer(slug, { projectId, taskId, note, asanaTaskGid });
        if (!res.ok) {
          toast.show({ message: res.error, tone: "error" });
          return;
        }
        setTimer(res.timer);
        setSkew(skewFrom(res.serverNow));
        setDraftState((d) => ({ ...d, note: "", asana: null }));
        if (res.stopped) {
          toast.show({ message: `Logged ${formatDuration(res.stopped.minutes)} to ${projectName(res.stopped.projectId)}.` });
        }
        announce(res.stopped ? [res.stopped] : []);
      });
    },
    [slug, toast, announce, projectName],
  );

  const start = useCallback(() => {
    const { projectId, taskId, note, asana } = draft;
    if (!projectId || !taskId) {
      toast.show({ message: projectId ? "Choose a task." : "Choose a project.", tone: "error" });
      return;
    }
    begin(projectId, taskId, note, asana?.gid ?? null);
  }, [draft, toast, begin]);

  const startQuick = useCallback(() => {
    if (!quick?.projectId) {
      toast.show({ message: "Choose a project in the quick entry row, then start the timer.", tone: "error" });
      quick?.askProject();
      return;
    }
    if (!quick.taskId) {
      toast.show({ message: "Choose a task in the quick entry row, then start the timer.", tone: "error" });
      return;
    }
    begin(quick.projectId, quick.taskId, "");
  }, [quick, toast, begin]);

  const stop = useCallback(
    (note?: string) => {
      startTransition(async () => {
        const res = await stopTimer(slug, note !== undefined ? { note } : undefined);
        if (!res.ok) {
          if (res.needsNote) setAskNote(true);
          else toast.show({ message: res.error, tone: "error" });
          return;
        }
        setAskNote(false);
        const stopped = timer;
        setTimer(null);
        // The next start offers the same project and task.
        if (stopped) setDraftState({ projectId: stopped.projectId, taskId: stopped.taskId, note: "" });
        toast.show({ message: `Logged ${formatDuration(res.entry.minutes)} to ${projectName(res.entry.projectId)}.` });
        announce([res.entry]);
      });
    },
    [slug, toast, timer, announce, projectName],
  );

  const discard = useCallback(() => {
    startTransition(async () => {
      const res = await discardTimer(slug);
      if (!res.ok) {
        toast.show({ message: res.error, tone: "error" });
        return;
      }
      setTimer(null);
      setAskNote(false);
      toast.show({ message: "Timer discarded." });
      announce([]);
    });
  }, [slug, toast, announce]);

  const sync = useCallback((next: RunningTimer | null, serverNow?: string) => {
    setTimer(next);
    if (serverNow) setSkew(skewFrom(serverNow));
    if (!next) setAskNote(false);
  }, []);

  const api = useMemo<TimerApi>(
    () => ({
      timer,
      skew,
      projects,
      notesRequired,
      draft,
      setDraft,
      busy,
      askNote,
      setAskNote,
      start,
      startQuick,
      quick,
      setQuick,
      stop,
      discard,
      sync,
      announce,
      reload,
    }),
    [timer, skew, projects, notesRequired, draft, setDraft, busy, askNote, start, startQuick, quick, stop, discard, sync, announce, reload],
  );

  return (
    <TimerContext.Provider value={api}>
      {children}
      {timer ? <TabTitle startedAt={timer.startedAt} skew={skew} /> : null}
    </TimerContext.Provider>
  );
}

function elapsedNow(startedAt: string, skew: number) {
  return elapsedClock(Date.now() + skew - Date.parse(startedAt));
}

/** The elapsed time. Only this text re-renders each second. */
function Elapsed({ startedAt, skew, className }: { startedAt: string; skew: number; className?: string }) {
  const [text, setText] = useState(() => elapsedNow(startedAt, skew));
  useEffect(() => {
    const tick = () => setText(elapsedNow(startedAt, skew));
    tick();
    // Align ticks to the second boundary of the elapsed time.
    let interval = 0;
    const offset = 1000 - ((Date.now() + skew - Date.parse(startedAt)) % 1000);
    const first = window.setTimeout(() => {
      tick();
      interval = window.setInterval(tick, 1000);
    }, offset);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [startedAt, skew]);
  return (
    <span className={className} suppressHydrationWarning>
      {text}
    </span>
  );
}

/** Puts the elapsed time in front of the tab title, "(1:04:05) Time", and takes it off at stop. */
function TabTitle({ startedAt, skew }: { startedAt: string; skew: number }) {
  useEffect(() => {
    let base = document.title;
    let written = "";
    const write = () => {
      // A page change sets a new title; take that as the new base.
      if (document.title !== written) base = document.title;
      written = `(${elapsedNow(startedAt, skew)}) ${base}`;
      document.title = written;
    };
    write();
    const id = window.setInterval(write, 1000);
    return () => {
      window.clearInterval(id);
      if (document.title === written) document.title = base;
    };
  }, [startedAt, skew]);
  return null;
}

// ---- Views

function IdleFields({ api, layout }: { api: TimerApi; layout: "bar" | "panel" }) {
  const { projects, draft, setDraft, start, busy, notesRequired } = api;
  const select = useCallback((projectId: string, taskId: string | null) => setDraft({ projectId, taskId }), [setDraft]);
  const newProject = useNewProject({ projects, projectId: draft.projectId, taskId: draft.taskId, select });
  const project = projects.find((p) => p.id === draft.projectId) ?? null;
  const tasks = project?.tasks ?? [];
  const taskValue = draft.taskId && tasks.some((t) => t.id === draft.taskId) ? draft.taskId : "";
  return (
    <form
      className={layout === "bar" ? styles.barIdle : styles.panelIdle}
      aria-label="Timer"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <div className={styles.project}>
        <Combobox
          aria-label="Project"
          options={newProject.options}
          value={draft.projectId}
          placeholder="Project"
          showGroup={layout === "panel"}
          action={newProject.action}
          onChange={(id) => {
            setDraft({ projectId: id, taskId: taskForProject(projects.find((x) => x.id === id), draft.taskId), asana: null });
          }}
        />
      </div>
      {layout === "bar" ? <span className={styles.divider} aria-hidden="true" /> : null}
      <div className={styles.task}>
        <TaskPicker aria-label="Task" project={project} value={taskValue || null} onChange={(id) => setDraft({ taskId: id })} />
      </div>
      {layout === "bar" ? <span className={styles.divider} aria-hidden="true" /> : null}
      <div className={styles.note}>
        <Input
          aria-label="Note"
          placeholder={notesRequired ? "Note" : "Note (optional)"}
          autoComplete="off"
          value={draft.note}
          onChange={(e) => setDraft({ note: e.target.value })}
        />
      </div>
      <AsanaTaskPicker
        compact
        bar={layout === "bar"}
        projectId={draft.projectId}
        value={draft.asana ?? null}
        onChange={(asana) => setDraft({ asana })}
        note={draft.note}
        onNote={(note) => setDraft({ note })}
      />
      {layout === "bar" ? (
        <IconButton
          type="submit"
          size="sm"
          variant="primary"
          className={styles.round}
          label="Start timer"
          tooltipSide="bottom"
          icon={<IconPlay size={14} fill="currentColor" />}
          loading={busy}
        />
      ) : (
        <Button type="submit" variant="primary" icon={<IconPlay size={14} fill="currentColor" />} loading={busy}>
          Start timer
        </Button>
      )}
    </form>
  );
}

/** Note prompt shown when the workspace requires a note and the timer has none. */
function NotePrompt({ api }: { api: TimerApi }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className={styles.prompt}
      onSubmit={(e) => {
        e.preventDefault();
        if (note.trim() === "") {
          setError("Add a note.");
          return;
        }
        api.stop(note);
      }}
    >
      <label className={styles.promptLabel} htmlFor="timer-note">
        This workspace requires a note
      </label>
      <Input
        id="timer-note"
        data-autofocus=""
        autoComplete="off"
        placeholder="What did you work on?"
        value={note}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setNote(e.target.value);
          setError(null);
        }}
      />
      {error ? <p className={styles.promptError}>{error}</p> : null}
      <div className={styles.promptActions}>
        <Button size="sm" variant="quiet" onClick={() => api.setAskNote(false)}>
          Cancel
        </Button>
        <Button size="sm" type="submit" variant="highlight" icon={<IconStop size={12} fill="currentColor" />} loading={api.busy}>
          Stop timer
        </Button>
      </div>
    </form>
  );
}

function MoreMenu({ api }: { api: TimerApi }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label="Timer actions"
      align="end"
      className={styles.menu}
      anchor={
        <IconButton
          size="sm"
          className={styles.round}
          label="More timer actions"
          tooltipSide="bottom"
          icon={<IconMore size={16} />}
          aria-expanded={open}
          aria-haspopup="menu"
          onClick={() => setOpen((o) => !o)}
        />
      }
    >
      <div role="menu" aria-label="Timer actions">
        <button
          type="button"
          role="menuitem"
          className={styles.menuItem}
          onClick={() => {
            setOpen(false);
            api.discard();
          }}
        >
          <IconDelete size={16} className={styles.menuIcon} />
          Discard timer
        </button>
      </div>
    </Popover>
  );
}

function RunningSummary({ timer }: { timer: RunningTimer }) {
  return (
    <span className={styles.summary} title={timer.note || undefined}>
      <Logo name={timer.clientName || timer.projectName} src={timer.clientLogoUrl} size={16} />
      <span className={styles.summaryProject}>{timer.projectName}</span>
      <span className={styles.summaryTask}>{timer.taskName}</span>
      {timer.asana ? <AsanaTaskLink task={timer.asana} /> : null}
    </span>
  );
}

function RunningBar({ api, timer }: { api: TimerApi; timer: RunningTimer }) {
  return (
    <Popover
      open={api.askNote}
      onClose={() => api.setAskNote(false)}
      label="Note for this timer"
      align="end"
      className={styles.promptPanel}
      anchor={
        <div className={styles.barRunning}>
          <RunningSummary timer={timer} />
          <Elapsed startedAt={timer.startedAt} skew={api.skew} className={styles.elapsed} />
          <IconButton
            size="sm"
            variant="highlight"
            className={styles.round}
            label="Stop timer"
            tooltipSide="bottom"
            icon={<IconStop size={12} fill="currentColor" />}
            loading={api.busy}
            onClick={() => api.stop()}
          />
          <MoreMenu api={api} />
        </div>
      }
    >
      <NotePrompt api={api} />
    </Popover>
  );
}

function RunningPanel({ api, timer }: { api: TimerApi; timer: RunningTimer }) {
  if (api.askNote) return <NotePrompt api={api} />;
  return (
    <div className={styles.panelRunning}>
      <RunningSummary timer={timer} />
      {timer.note ? <p className={styles.panelNote}>{timer.note}</p> : null}
      <Elapsed startedAt={timer.startedAt} skew={api.skew} className={styles.panelElapsed} />
      <div className={styles.panelActions}>
        <Button variant="quiet" icon={<IconDelete size={16} />} onClick={api.discard} disabled={api.busy}>
          Discard
        </Button>
        <Button variant="highlight" icon={<IconStop size={12} fill="currentColor" />} loading={api.busy} onClick={() => api.stop()}>
          Stop timer
        </Button>
      </div>
    </div>
  );
}

/** The idle top bar on a screen with its own project picker: one start button that starts from that picker. */
function QuickStart({ api, quick }: { api: TimerApi; quick: QuickSource }) {
  const project = api.projects.find((p) => p.id === quick.projectId);
  const task = project?.tasks.find((t) => t.id === quick.taskId);
  const label = project && task ? `Start timer for ${project.name}, ${task.name}` : "Start timer";
  return (
    <IconButton
      size="md"
      variant="primary"
      className={styles.round}
      label={label}
      tooltipSide="bottom"
      icon={<IconPlay size={14} fill="currentColor" />}
      loading={api.busy}
      onClick={api.startQuick}
    />
  );
}

/** The top bar's center: one line in a wide top bar, an icon button with a popover in a narrower one (Timer.module.css). */
export function TopBarTimer() {
  const api = useTimer();
  const [open, setOpen] = useState(false);
  if (!api) return null;
  const { timer } = api;
  if (!timer && api.quick) {
    return (
      <div className={styles.top}>
        <QuickStart api={api} quick={api.quick} />
        <TimerWindowButton />
      </div>
    );
  }
  return (
    <div className={styles.top} data-running={timer ? "" : undefined}>
      <div className={styles.inline}>{timer ? <RunningBar api={api} timer={timer} /> : <IdleFields api={api} layout="bar" />}</div>
      <div className={styles.compact}>
        <Popover
          open={open || (api.askNote && Boolean(timer))}
          onClose={() => {
            setOpen(false);
            api.setAskNote(false);
          }}
          label="Timer"
          align="center"
          className={styles.panel}
          anchor={
            timer ? (
              <button
                type="button"
                className={styles.compactRunning}
                aria-label="Timer running. Open the timer."
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
              >
                <span className={styles.liveDot} aria-hidden="true" />
                <Elapsed startedAt={timer.startedAt} skew={api.skew} className={styles.elapsed} />
              </button>
            ) : (
              <IconButton
                size="md"
                className={styles.round}
                label="Start a timer"
                tooltipSide="bottom"
                icon={<IconTimer size={16} />}
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
              />
            )
          }
        >
          {timer ? <RunningPanel api={api} timer={timer} /> : <IdleFields api={api} layout="panel" />}
        </Popover>
      </div>
      <TimerWindowButton />
    </div>
  );
}

/** The phone bottom bar's timer item: shows the elapsed time while running and opens a sheet. */
export function BottomBarTimer({ className }: { className: string }) {
  const api = useTimer();
  const [open, setOpen] = useState(false);
  if (!api) return null;
  const { timer } = api;
  return (
    <Popover
      open={open || (api.askNote && Boolean(timer))}
      onClose={() => {
        setOpen(false);
        api.setAskNote(false);
      }}
      label="Timer"
      placement="sheet"
      stretch
      className={styles.panel}
      anchor={
        <button
          type="button"
          className={className}
          aria-expanded={open}
          aria-label={timer ? "Timer running. Open the timer." : "Timer"}
          data-running={timer ? "" : undefined}
          onClick={() => setOpen((o) => !o)}
        >
          {timer ? <span className={styles.liveDot} aria-hidden="true" /> : <IconTimer />}
          {timer ? (
            <Elapsed startedAt={timer.startedAt} skew={api.skew} className={styles.bottomElapsed} />
          ) : (
            <span>Timer</span>
          )}
        </button>
      }
    >
      {timer ? <RunningPanel api={api} timer={timer} /> : <IdleFields api={api} layout="panel" />}
    </Popover>
  );
}
