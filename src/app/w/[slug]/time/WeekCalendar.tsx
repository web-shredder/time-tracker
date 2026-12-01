"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { formatDuration, isLongEntry } from "@/domain/duration";
import { layoutDay } from "@/domain/layout";
import type { Suggestion } from "@/domain/gcal/suggest";
import type { Entry, Labels } from "@/server/time-types";
import { Logo } from "@/ui/Logo";
import { Tooltip } from "@/ui/Tooltip";
import { projectColorStyle } from "@/ui/projectColors";
import { clock, dayOfMonth, hourLabel, weekdayShort } from "./format";
import styles from "./time.module.css";
import { AsanaTaskLink } from "./AsanaTaskLink";
import { SuggestionBlock, SuggestionChip, type SuggestionActions } from "./calendar/SuggestionBlock";
import { IconNoticeSoon } from "@/ui/icons";

const HOUR = 44;
/** One calendar slot, in minutes: the shortest height an entry is drawn. */
const SLOT = 15;
const SNAP = 15;
const DEFAULT_TOP_HOUR = 6;
const LONG_PRESS_MS = 400;
const DRAG_THRESHOLD = 4;

export type EntryPatch = { entryDate: string; start: number | null; end: number | null; minutes: number };

type Props = {
  days: string[];
  today: string;
  /** Minutes after midnight now, in the workspace zone. */
  nowMinutes: number;
  selected: string;
  entries: Entry[];
  labels: Labels;
  capacities: number[];
  totals: Record<string, number>;
  onSelectDay: (date: string) => void;
  onCreate: (date: string, start: number, end: number) => void;
  onOpen: (entry: Entry) => void;
  onChange: (entry: Entry, patch: EntryPatch) => void;
  /** Calendar events with no entry, drawn as outlines; entries keep their width over them. */
  suggestions?: Suggestion[];
  suggestionActions?: SuggestionActions;
  /** Entries whose calendar event moved or changed length since they were logged. */
  changed?: Set<string>;
};

/** Width of the strip a suggestion narrows to beside an overlapping entry, and the gap after it. */
const STRIP = 20;
const STRIP_GAP = 3;

type SuggestionPlace = { s: Suggestion; start: number; drawnEnd: number; column: number; columns: number; narrow: boolean };

/**
 * Places the day's timed suggestions. A suggestion that overlaps an entry becomes a thin strip at
 * the column's right edge (strips that overlap each other step left); the others share the
 * column with each other. Returns how far each entry must stay from the right edge.
 */
function placeSuggestions(
  list: Suggestion[],
  timed: { entry: { id: string }; start: number; drawnEnd: number }[],
): { places: SuggestionPlace[]; inset: Map<string, number> } {
  const items = list
    .filter((s) => s.start !== null && s.end !== null)
    .map((s) => ({ id: s.key, s, start: s.start!, end: s.end! }));
  const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
  const narrowSet = new Set(
    items.filter((i) => timed.some((t) => overlaps(i.start, Math.max(i.end, i.start + SLOT), t.start, t.drawnEnd))).map((i) => i.id),
  );
  const places: SuggestionPlace[] = [];
  for (const group of [items.filter((i) => !narrowSet.has(i.id)), items.filter((i) => narrowSet.has(i.id))]) {
    const layout = layoutDay(group, { minMinutes: SLOT });
    for (const p of layout.timed) {
      places.push({ s: p.entry.s, start: p.start, drawnEnd: p.drawnEnd, column: p.column, columns: p.columns, narrow: narrowSet.has(p.entry.id) });
    }
  }
  const inset = new Map<string, number>();
  for (const t of timed) {
    let lanes = 0;
    for (const p of places) if (p.narrow && overlaps(p.start, p.drawnEnd, t.start, t.drawnEnd)) lanes = Math.max(lanes, p.column + 1);
    if (lanes > 0) inset.set(t.entry.id, lanes * (STRIP + STRIP_GAP));
  }
  return { places, inset };
}

type Drag =
  | { kind: "create"; date: string; anchor: number; current: number }
  | { kind: "move"; entry: Entry; grab: number; date: string; start: number | null }
  | { kind: "resize"; entry: Entry; end: number };

type Pending = {
  pointerId: number;
  x0: number;
  y0: number;
  touch: boolean;
  armed: boolean;
  timer: number | null;
  start: () => Drag | null;
  onTap: (() => void) | null;
};

/** Why an entry over 24 hours cannot be dragged or resized. */
export const LONG_ENTRY_TIP = "Entries over 24 hours cannot be dragged or resized. Click to change the date or duration.";

const snap = (m: number) => Math.round(m / SNAP) * SNAP;
const snapDown = (m: number) => Math.floor(m / SNAP) * SNAP;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function createRange(d: Extract<Drag, { kind: "create" }>) {
  const start = Math.min(d.anchor, d.current);
  let end = Math.max(d.anchor, d.current);
  if (end - start < SNAP) end = Math.min(1440, start + SNAP);
  return { start: Math.min(start, end - SNAP), end };
}

function patchFor(d: Drag): EntryPatch | null {
  if (d.kind === "move") {
    if (d.start === null) return { entryDate: d.date, start: null, end: null, minutes: d.entry.minutes };
    const end = Math.min(1440, d.start + d.entry.minutes);
    return { entryDate: d.date, start: d.start, end, minutes: end - d.start };
  }
  if (d.kind === "resize" && d.entry.start !== null) {
    return { entryDate: d.entry.entryDate, start: d.entry.start, end: d.end, minutes: d.end - d.entry.start };
  }
  return null;
}

/** The task's description on its own line of an entry's tooltip, or nothing. */
function taskTip(labels: Labels, taskId: string): string {
  const d = labels.taskDescriptions?.[taskId];
  return d ? `\n\n${labels.tasks[taskId] ?? "Task"}: ${d}` : "";
}

export function WeekCalendar(props: Props) {
  const { days, today, nowMinutes, selected, entries, labels, capacities, totals } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<(HTMLDivElement | null)[]>([]);
  const untimedRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const propsRef = useRef(props);
  useLayoutEffect(() => {
    propsRef.current = props;
  });

  // Open on 6:00, with the rest of the day a scroll away.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = DEFAULT_TOP_HOUR * HOUR - 12;
  }, []);

  const setDragBoth = useCallback((d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  }, []);

  /** The day and zone under a point, and the minute of the day when it is over the hour grid. */
  const hitTest = useCallback(
    (x: number, y: number): { date: string; zone: "untimed" | "grid"; minute: number } | null => {
      const list = propsRef.current.days;
      for (let i = 0; i < list.length; i++) {
        const col = columnRefs.current[i];
        const cell = untimedRefs.current[i];
        if (!col || !cell) continue;
        const c = col.getBoundingClientRect();
        if (c.width === 0 || x < c.left || x >= c.right) continue;
        // The untimed row is sticky, so anything above its bottom edge counts as the untimed row.
        if (y < cell.getBoundingClientRect().bottom) return { date: list[i], zone: "untimed", minute: 0 };
        return { date: list[i], zone: "grid", minute: ((y - c.top) / HOUR) * 60 };
      }
      return null;
    },
    [],
  );

  const minuteInColumn = useCallback((date: string, y: number) => {
    const i = propsRef.current.days.indexOf(date);
    const col = columnRefs.current[i];
    if (!col) return 0;
    return ((y - col.getBoundingClientRect().top) / HOUR) * 60;
  }, []);

  const update = useCallback(
    (x: number, y: number) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.kind === "create") {
        setDragBoth({ ...d, current: clamp(snap(minuteInColumn(d.date, y)), 0, 1440) });
      } else if (d.kind === "resize") {
        const start = d.entry.start ?? 0;
        setDragBoth({ ...d, end: clamp(snap(minuteInColumn(d.entry.entryDate, y)), start + SNAP, 1440) });
      } else {
        const hit = hitTest(x, y);
        if (!hit) return;
        if (hit.zone === "untimed") {
          setDragBoth({ ...d, date: hit.date, start: null });
        } else {
          const length = Math.min(d.entry.minutes, 1440);
          setDragBoth({ ...d, date: hit.date, start: clamp(snap(hit.minute - d.grab), 0, 1440 - length) });
        }
      }
    },
    [hitTest, minuteInColumn, setDragBoth],
  );

  const finish = useCallback(
    (commit: boolean) => {
      const d = dragRef.current;
      const pending = pendingRef.current;
      if (pending?.timer) window.clearTimeout(pending.timer);
      pendingRef.current = null;
      setDragBoth(null);
      if (!commit) return;
      if (!d) {
        pending?.onTap?.();
        return;
      }
      if (d.kind === "create") {
        const { start, end } = createRange(d);
        propsRef.current.onCreate(d.date, start, end);
        return;
      }
      const patch = patchFor(d);
      if (!patch) return;
      const e = d.entry;
      if (patch.entryDate === e.entryDate && patch.start === e.start && patch.end === e.end) return;
      propsRef.current.onChange(e, patch);
    },
    [setDragBoth],
  );

  // Window listeners for the life of one pointer gesture.
  useEffect(() => {
    function onMove(ev: PointerEvent) {
      const p = pendingRef.current;
      if (!p || ev.pointerId !== p.pointerId) return;
      if (dragRef.current) {
        update(ev.clientX, ev.clientY);
        return;
      }
      const dist = Math.hypot(ev.clientX - p.x0, ev.clientY - p.y0);
      if (p.touch && !p.armed) {
        // Moved before the long press: the person is scrolling.
        if (dist > 8) finish(false);
        return;
      }
      if (dist > DRAG_THRESHOLD) {
        const d = p.start();
        if (!d) return;
        setDragBoth(d);
        update(ev.clientX, ev.clientY);
      }
    }
    function onUp(ev: PointerEvent) {
      const p = pendingRef.current;
      if (!p || ev.pointerId !== p.pointerId) return;
      finish(true);
    }
    function onCancel(ev: PointerEvent) {
      const p = pendingRef.current;
      if (!p || ev.pointerId !== p.pointerId) return;
      finish(false);
    }
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape" && (pendingRef.current || dragRef.current)) finish(false);
    }
    // While a drag is active on touch, stop the page from scrolling under the finger.
    function onTouchMove(ev: TouchEvent) {
      if (dragRef.current || pendingRef.current?.armed) ev.preventDefault();
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("touchmove", onTouchMove);
    };
  }, [finish, setDragBoth, update]);

  function begin(ev: ReactPointerEvent, start: () => Drag | null, onTap: (() => void) | null) {
    if (ev.button !== 0 || pendingRef.current) return;
    const touch = ev.pointerType === "touch";
    const pending: Pending = {
      pointerId: ev.pointerId,
      x0: ev.clientX,
      y0: ev.clientY,
      touch,
      armed: !touch,
      timer: null,
      start,
      onTap,
    };
    if (touch) {
      pending.timer = window.setTimeout(() => {
        if (pendingRef.current !== pending) return;
        pending.armed = true;
        const d = start();
        if (d) {
          navigator.vibrate?.(10);
          setDragBoth(d);
        }
      }, LONG_PRESS_MS);
    }
    pendingRef.current = pending;
  }

  function onGridPointerDown(ev: ReactPointerEvent<HTMLDivElement>, date: string) {
    if (ev.target !== ev.currentTarget) return;
    const minute = minuteInColumn(date, ev.clientY);
    const anchor = clamp(snapDown(minute), 0, 1440 - SNAP);
    begin(
      ev,
      () => ({ kind: "create", date, anchor, current: anchor + SNAP }),
      // A mouse click on an empty slot proposes one hour there.
      ev.pointerType === "touch" ? null : () => propsRef.current.onCreate(date, anchor, Math.min(1440, anchor + 60)),
    );
    if (ev.pointerType !== "touch") ev.preventDefault();
  }

  // Enter or Space on the entry itself opens it; keys on the Asana link inside it do not.
  function openOnKey(ev: ReactKeyboardEvent<HTMLElement>, entry: Entry) {
    if (ev.target !== ev.currentTarget || (ev.key !== "Enter" && ev.key !== " ")) return;
    ev.preventDefault();
    propsRef.current.onOpen(entry);
  }

  function onEntryPointerDown(ev: ReactPointerEvent<HTMLElement>, entry: Entry) {
    if (entry.id.startsWith("tmp-")) return;
    // An entry over 24 hours does not fit a day column: a tap opens it, and it never drags.
    if (isLongEntry(entry.minutes)) {
      begin(ev, () => null, () => propsRef.current.onOpen(entry));
      return;
    }
    const isHandle = (ev.target as HTMLElement).dataset.handle === "resize";
    if (isHandle && entry.start !== null) {
      ev.stopPropagation();
      begin(ev, () => ({ kind: "resize", entry, end: entry.end ?? entry.start! + entry.minutes }), null);
      return;
    }
    const grab = entry.start !== null ? minuteInColumn(entry.entryDate, ev.clientY) - entry.start : 0;
    begin(
      ev,
      () => ({ kind: "move", entry, grab: Math.max(0, grab), date: entry.entryDate, start: entry.start }),
      () => propsRef.current.onOpen(entry),
    );
  }

  // Entries as they should draw right now, with the dragged entry at its preview place.
  const shown = useMemo(() => {
    if (!drag || drag.kind === "create") return entries;
    const patch = patchFor(drag);
    if (!patch) return entries;
    return entries.map((e) => (e.id === drag.entry.id ? { ...e, ...patch } : e));
  }, [entries, drag]);

  const byDay = useMemo(() => {
    const map = new Map<string, ReturnType<typeof layoutDay<Entry>>>();
    // Entries shorter than one 15-minute slot are drawn one slot tall. Entries over 24 hours
    // (imported) are drawn in the No start row, whatever times they carry.
    for (const day of days) {
      const list = shown
        .filter((e) => e.entryDate === day)
        .map((e) => (isLongEntry(e.minutes) && e.start !== null ? { ...e, start: null, end: null } : e));
      map.set(day, layoutDay(list, { minMinutes: SLOT }));
    }
    return map;
  }, [days, shown]);

  const suggestionsByDay = useMemo(() => {
    const map = new Map<string, ReturnType<typeof placeSuggestions> & { untimed: Suggestion[] }>();
    for (const day of days) {
      const list = (props.suggestions ?? []).filter((x) => x.date === day);
      const layout = byDay.get(day)!;
      map.set(day, { ...placeSuggestions(list, layout.timed), untimed: list.filter((x) => x.start === null) });
    }
    return map;
  }, [days, byDay, props.suggestions]);

  const cols = `var(--gutter-col) ${capacities.map((c) => (c > 0 ? "minmax(0, 1fr)" : "minmax(0, 0.6fr)")).join(" ")}`;
  const draggingId = drag && drag.kind !== "create" ? drag.entry.id : null;

  return (
    <div className={styles.calendar} style={{ ["--cols" as string]: cols }} data-dragging={drag ? "" : undefined}>
      <div className={styles.scroller} ref={scrollerRef}>
        <div className={styles.stickyHead}>
          <div className={styles.headRow}>
            <div className={styles.corner} />
            {days.map((day, i) => {
              const total = totals[day] ?? 0;
              const cap = capacities[i];
              const ratio = cap ? Math.min(total / cap, 1) : 0;
              return (
                <button
                  key={day}
                  type="button"
                  className={styles.dayHead}
                  data-today={day === today ? "" : undefined}
                  data-selected={day === selected ? "" : undefined}
                  data-off={cap === 0 ? "" : undefined}
                  aria-pressed={day === selected}
                  onClick={() => props.onSelectDay(day)}
                >
                  <span className={styles.dayName}>
                    <span>{weekdayShort(day)}</span>
                    <span className={styles.dayDate}>{dayOfMonth(day)}</span>
                  </span>
                  <span className={styles.dayTotal}>
                    {cap ? (
                      <>
                        <span className={styles.logged}>{formatDuration(total)}</span>
                        <span className={styles.capacity}> / {formatDuration(cap)}</span>
                      </>
                    ) : (
                      <span className={total ? styles.logged : styles.capacity}>{total ? formatDuration(total) : "Off"}</span>
                    )}
                  </span>
                  <span className={styles.meter} aria-hidden="true">
                    <span style={{ width: `${Math.round(ratio * 100)}%` }} />
                  </span>
                </button>
              );
            })}
          </div>

          <div className={styles.untimedRow}>
            <div className={styles.gutterLabel}>No start</div>
            {days.map((day, i) => (
              <div
                key={day}
                ref={(el) => {
                  untimedRefs.current[i] = el;
                }}
                className={styles.untimedCell}
                data-off={capacities[i] === 0 ? "" : undefined}
                data-selected={day === selected ? "" : undefined}
                data-today={day === today ? "" : undefined}
                data-drop={drag?.kind === "move" && drag.start === null && drag.date === day ? "" : undefined}
              >
                {byDay.get(day)!.untimed.map((e) => {
                  const label = labels.projects[e.projectId];
                  const long = isLongEntry(e.minutes);
                  const chip = (
                    <div
                      key={e.id}
                      role="button"
                      tabIndex={0}
                      className={styles.chip}
                      style={projectColorStyle(label?.color ?? 10)}
                      data-dragging={e.id === draggingId ? "" : undefined}
                      data-pending={e.id.startsWith("tmp-") ? "" : undefined}
                      data-long={long ? "" : undefined}
                      title={long ? undefined : `${label?.name ?? "Project"}, ${labels.tasks[e.taskId] ?? "Task"}${e.note ? `: ${e.note}` : ""}${taskTip(labels, e.taskId)}`}
                      aria-label={`${label?.name ?? "Project"}, ${labels.tasks[e.taskId] ?? "Task"}, ${formatDuration(e.minutes)}, no start time${long ? ", over 24 hours" : ""}`}
                      onPointerDown={(ev) => onEntryPointerDown(ev, e)}
                      onKeyDown={(ev) => openOnKey(ev, e)}
                    >
                      <span className={styles.blockProject}>{label?.name ?? "Project"}</span>
                      {e.asana ? <AsanaTaskLink task={e.asana} size={12} /> : null}
                      <span className={styles.blockDuration}>{formatDuration(e.minutes)}</span>
                    </div>
                  );
                  return long ? (
                    <Tooltip key={e.id} label={LONG_ENTRY_TIP} side="bottom" wrap>
                      {chip}
                    </Tooltip>
                  ) : (
                    chip
                  );
                })}
                {props.suggestionActions
                  ? suggestionsByDay.get(day)!.untimed.map((x) => <SuggestionChip key={x.key} s={x} labels={labels} actions={props.suggestionActions!} />)
                  : null}
              </div>
            ))}
          </div>
        </div>

        <div className={styles.body} style={{ height: 24 * HOUR }}>
          <div className={styles.gutter} aria-hidden="true">
            {Array.from({ length: 23 }, (_, k) => k + 1).map((h) => (
              <div key={h} className={styles.hour} style={{ top: h * HOUR }}>
                {hourLabel(h)}
              </div>
            ))}
          </div>
          {days.map((day, i) => {
            const layout = byDay.get(day)!;
            const isCreate = drag?.kind === "create" && drag.date === day;
            const ghost = isCreate ? createRange(drag) : null;
            return (
              <div
                key={day}
                ref={(el) => {
                  columnRefs.current[i] = el;
                }}
                className={styles.column}
                data-off={capacities[i] === 0 ? "" : undefined}
                data-selected={day === selected ? "" : undefined}
                data-today={day === today ? "" : undefined}
                onPointerDown={(ev) => onGridPointerDown(ev, day)}
              >
                {props.suggestionActions
                  ? suggestionsByDay.get(day)!.places.map((p) => {
                      const height = ((p.drawnEnd - p.start) / 60) * HOUR;
                      const top = (p.start / 60) * HOUR + 1;
                      const h = height < 20 ? Math.max(height - 1, 10) : Math.max(height - 2, 14);
                      const style = p.narrow
                        ? { top, height: h, right: 2 + p.column * (STRIP + STRIP_GAP), width: STRIP }
                        : { top, height: h, left: `calc(${(p.column * 100) / p.columns}% + 2px)`, width: `calc(${100 / p.columns}% - ${p.columns > 1 ? 3 : 6}px)` };
                      return <SuggestionBlock key={p.s.key} s={p.s} labels={labels} style={style} height={height} narrow={p.narrow} actions={props.suggestionActions!} />;
                    })
                  : null}
                {layout.timed.map((p) => {
                  const e = p.entry;
                  const inset = suggestionsByDay.get(day)!.inset.get(e.id) ?? 0;
                  const label = labels.projects[e.projectId];
                  const height = ((p.drawnEnd - p.start) / 60) * HOUR;
                  const width = 100 / p.columns;
                  // Under one slot: the title only, with the duration in the tooltip.
                  const short = p.end - p.start < SLOT;
                  const name = `${label?.name ?? "Project"}, ${labels.tasks[e.taskId] ?? "Task"}`;
                  return (
                    <div
                      key={e.id}
                      role="button"
                      tabIndex={0}
                      className={styles.block}
                      data-size={short ? "tiny" : height < 20 ? "xs" : height < 36 ? "sm" : height < 52 ? "md" : undefined}
                      data-dragging={e.id === draggingId ? "" : undefined}
                      data-pending={e.id.startsWith("tmp-") ? "" : undefined}
                      style={{
                        ...projectColorStyle(label?.color ?? 10),
                        top: (p.start / 60) * HOUR + 1,
                        // One slot is 11px: a block that short keeps a 1px gap to the next slot instead of growing into it.
                        height: height < 20 ? Math.max(height - 1, 10) : Math.max(height - 2, 14),
                        left: `calc(${p.column * width}% + 2px - ${(p.column * inset) / p.columns}px)`,
                        width: `calc(${width}% - ${(p.columns > 1 ? 3 : 6) + inset / p.columns}px)`,
                      }}
                      data-narrow={p.columns > 1 ? "" : undefined}
                      title={`${short ? `${name}, ${formatDuration(e.minutes)}` : name}${e.note ? `: ${e.note}` : ""}${taskTip(labels, e.taskId)}`}
                      aria-label={`${name}, ${clock(p.start)} to ${clock(p.end)}, ${formatDuration(e.minutes)}`}
                      onPointerDown={(ev) => onEntryPointerDown(ev, e)}
                      onKeyDown={(ev) => openOnKey(ev, e)}
                    >
                      <span className={styles.blockTop}>
                        <span className={styles.blockProject}>{label?.name ?? "Project"}</span>
                        {props.changed?.has(e.id) ? (
                          <IconNoticeSoon size={12} aria-label="Calendar event changed" className={styles.blockChanged} />
                        ) : null}
                        {short ? null : <span className={styles.blockDuration}>{formatDuration(e.minutes)}</span>}
                      </span>
                      <span className={styles.blockMeta}>
                        {label?.clientName ? <Logo name={label.clientName} src={label.clientLogoUrl} size={16} letter={false} /> : null}
                        <span className={styles.blockMetaText}>
                          {label?.clientName ? `${label.clientName}, ` : ""}
                          {labels.tasks[e.taskId] ?? ""}
                        </span>
                        {e.asana ? <AsanaTaskLink task={e.asana} size={12} /> : null}
                      </span>
                      {e.note ? <span className={styles.blockNote}>{e.note}</span> : null}
                      <span className={styles.handle} data-handle="resize" aria-hidden="true" />
                    </div>
                  );
                })}
                {ghost ? (
                  <div
                    className={styles.ghost}
                    style={{ top: (ghost.start / 60) * HOUR + 1, height: ((ghost.end - ghost.start) / 60) * HOUR - 2 }}
                  >
                    <span>
                      {clock(ghost.start)} to {clock(ghost.end)}
                    </span>
                    <span className={styles.blockDuration}>{formatDuration(ghost.end - ghost.start)}</span>
                  </div>
                ) : null}
                {day === today ? (
                  <div className={styles.now} style={{ top: (nowMinutes / 60) * HOUR }} role="presentation" />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
