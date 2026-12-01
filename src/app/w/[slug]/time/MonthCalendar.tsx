"use client";

// The month view: whole weeks from the workspace's week start, one cell per day with its total
// against capacity and up to three entries (client logo, project, duration), then "+N more".
// Today is the lavender field; the selected day, which the quick entry row adds to, a fainter
// lavender. Holidays and time off are named in the cell. A click opens the day view; arrow keys
// move the selection by a day (up and down by a week), Enter opens the selected day. No drag.
// Under 768px each cell shows its date and total only.

import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { formatDuration } from "@/domain/duration";
import { addDays } from "@/domain/zoned";
import type { Entry, Labels } from "@/server/time-types";
import { IconCalendarEvent } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { dayTitle, weekdayShort } from "./format";
import styles from "./month.module.css";

const LINES = 3;

type Props = {
  days: string[];
  /** "YYYY-MM": days outside it are drawn quieter. */
  month: string;
  today: string;
  selected: string;
  entries: Entry[];
  labels: Labels;
  capacityOf: (date: string) => number;
  holidays: Record<string, string>;
  /** Project ids of time off projects. */
  timeOffProjects: ReadonlySet<string>;
  /** Calendar suggestions per day, or null when no calendar is connected. */
  suggestionCounts: Record<string, number> | null;
  onSelect: (date: string) => void;
  onOpen: (date: string) => void;
};

export function MonthCalendar({ days, month, today, selected, entries, labels, capacityOf, holidays, timeOffProjects, suggestionCounts, onSelect, onOpen }: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef(false);

  const byDay = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const e of entries) {
      const list = map.get(e.entryDate) ?? [];
      list.push(e);
      map.set(e.entryDate, list);
    }
    // Longest first, so the three lines a day shows are where most of its time went.
    for (const list of map.values()) list.sort((a, b) => b.minutes - a.minutes || (a.start ?? 0) - (b.start ?? 0));
    return map;
  }, [entries]);

  const active = days.includes(selected) ? selected : days.includes(today) ? today : days[0];

  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${active}"]`)?.focus();
  }, [active]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in moves) {
      e.preventDefault();
      focusNext.current = true;
      onSelect(addDays(active, moves[e.key]));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpen(active);
    }
  }

  const weeks = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));

  return (
    <div className={styles.month} role="grid" aria-label="Month" aria-readonly="true" ref={gridRef} onKeyDown={onKeyDown}>
      <div className={styles.headRow} role="row">
        {days.slice(0, 7).map((d) => (
          <div key={d} className={styles.weekday} role="columnheader">
            {weekdayShort(d)}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0]} className={styles.week} role="row">
          {week.map((d) => {
            const list = byDay.get(d) ?? [];
            const total = list.reduce((s, e) => s + e.minutes, 0);
            const capacity = capacityOf(d);
            const holiday = holidays[d];
            const timeOff = list.filter((e) => timeOffProjects.has(e.projectId)).reduce((s, e) => s + e.minutes, 0);
            const work = list.filter((e) => !timeOffProjects.has(e.projectId));
            const shown = work.slice(0, LINES);
            const more = work.length - shown.length;
            const suggestions = suggestionCounts?.[d] ?? 0;
            const outside = !d.startsWith(month);
            return (
              <div
                key={d}
                role="gridcell"
                data-date={d}
                tabIndex={d === active ? 0 : -1}
                aria-selected={d === selected}
                aria-label={`${dayTitle(d)}, ${formatDuration(total)} of ${formatDuration(capacity)}${holiday ? `, ${holiday}` : ""}${timeOff ? `, time off ${formatDuration(timeOff)}` : ""}, ${list.length} ${list.length === 1 ? "entry" : "entries"}`}
                className={styles.day}
                data-today={d === today ? "" : undefined}
                data-selected={d === selected ? "" : undefined}
                data-outside={outside ? "" : undefined}
                data-off={capacity === 0 || holiday ? "" : undefined}
                onClick={() => onOpen(d)}
              >
                <div className={styles.dayHead}>
                  <span className={styles.date}>{Number(d.slice(8, 10))}</span>
                  {total > 0 ? (
                    <span className={styles.total}>
                      {formatDuration(total)}
                      {capacity > 0 ? <span className={styles.capacity}> / {formatDuration(capacity)}</span> : null}
                    </span>
                  ) : null}
                </div>
                {holiday || timeOff ? (
                  <div className={styles.marks}>
                    {holiday ? <span className={styles.mark}>{holiday}</span> : null}
                    {timeOff ? <span className={styles.mark}>Time off {formatDuration(timeOff)}</span> : null}
                  </div>
                ) : null}
                <ul className={styles.lines}>
                  {shown.map((e) => {
                    const p = labels.projects[e.projectId];
                    return (
                      <li key={e.id} className={styles.line}>
                        <Logo name={p?.clientName || p?.name || "?"} src={p?.clientLogoUrl ?? null} size={16} />
                        <span className={styles.project}>{p?.name ?? "Project"}</span>
                        <span className={styles.minutes}>{formatDuration(e.minutes)}</span>
                      </li>
                    );
                  })}
                </ul>
                {more > 0 || suggestions > 0 ? (
                  <div className={styles.foot}>
                    {more > 0 ? <span className={styles.more}>+{more} more</span> : <span />}
                    {suggestions > 0 ? (
                      <span className={styles.suggestions} title={`${suggestions} calendar ${suggestions === 1 ? "event" : "events"} not logged`}>
                        <IconCalendarEvent size={12} />
                        {suggestions}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
