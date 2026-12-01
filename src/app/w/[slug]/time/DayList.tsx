"use client";

import { AsanaTaskLink } from "./AsanaTaskPicker";
import { formatDuration } from "@/domain/duration";
import type { Entry, Labels } from "@/server/time-types";
import { Logo } from "@/ui/Logo";
import { projectColorStyle } from "@/ui/projectColors";
import { clock, dayOfMonth, weekdayLong, weekdayShort } from "./format";
import styles from "./time.module.css";

/** Seven day buttons with each day's total. Selects the day for the day list and the quick entry row. */
export function WeekStrip({
  days,
  today,
  selected,
  totals,
  capacities,
  onSelect,
}: {
  days: string[];
  today: string;
  selected: string;
  totals: Record<string, number>;
  capacities: number[];
  onSelect: (date: string) => void;
}) {
  return (
    <div className={styles.strip} role="group" aria-label="Day">
      {days.map((day, i) => {
        const total = totals[day] ?? 0;
        const cap = capacities[i];
        return (
          <button
            key={day}
            type="button"
            className={styles.stripDay}
            aria-pressed={day === selected}
            data-today={day === today ? "" : undefined}
            onClick={() => onSelect(day)}
          >
            <span className={styles.stripName}>{weekdayShort(day)}</span>
            <span className={styles.stripDate}>{dayOfMonth(day)}</span>
            <span className={styles.stripTotal}>
              {total || cap ? formatDuration(total) : "Off"}
              {cap ? <span className={styles.stripCap}> / {formatDuration(cap)}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The selected day's entries as a list: untimed first, then by start time. */
export function DayList({
  date,
  entries,
  labels,
  capacity,
  onOpen,
}: {
  date: string;
  entries: Entry[];
  labels: Labels;
  capacity: number;
  onOpen: (entry: Entry) => void;
}) {
  const rows = entries
    .filter((e) => e.entryDate === date)
    .sort((a, b) => (a.start ?? -1) - (b.start ?? -1));

  if (rows.length === 0) {
    return <p className={styles.dayEmpty}>Nothing logged on {weekdayLong(date)}.</p>;
  }

  return (
    <ul className={styles.dayList} aria-label={`Entries on ${weekdayLong(date)}`}>
      {rows.map((e) => {
        const label = labels.projects[e.projectId];
        const task = labels.tasks[e.taskId] ?? "";
        return (
          <li key={e.id} style={e.asana ? { position: "relative" } : undefined}>
            <button
              type="button"
              className={styles.dayRow}
              style={projectColorStyle(label?.color ?? 10)}
              data-pending={e.id.startsWith("tmp-") ? "" : undefined}
              onClick={() => onOpen(e)}
              disabled={e.id.startsWith("tmp-")}
            >
              <span className={styles.dayRowSwatch} aria-hidden="true" />
              <span className={styles.dayRowMain}>
                <span className={styles.dayRowTitle}>
                  <span className={styles.dayRowProject}>{label?.name ?? "Project"}</span>
                  <span className={styles.dayRowMeta}>
                    {label?.clientName ? <Logo name={label.clientName} src={label.clientLogoUrl} size={16} /> : null}
                    <span className={styles.dayRowMetaText} title={labels.taskDescriptions?.[e.taskId] ? `${task}: ${labels.taskDescriptions[e.taskId]}` : undefined}>
                      {label?.clientName ? `${label.clientName}, ` : ""}
                      {task}
                    </span>
                  </span>
                </span>
                {e.note ? <span className={styles.dayRowNote}>{e.note}</span> : null}
              </span>
              <span className={styles.dayRowTime}>
                {e.start !== null && e.end !== null ? `${clock(e.start)} to ${clock(e.end)}` : null}
              </span>
              <span className={styles.dayRowDuration}>{formatDuration(e.minutes)}</span>
            </button>
            {e.asana ? <AsanaTaskLink task={e.asana} size={14} placement="dayRow" /> : null}
          </li>
        );
      })}
      <li className={styles.dayTotalRow}>
        <span>Total</span>
        <span className={styles.dayRowDuration}>
          {formatDuration(rows.reduce((sum, e) => sum + e.minutes, 0))}
          {capacity ? <span className={styles.stripCap}> / {formatDuration(capacity)}</span> : null}
        </span>
      </li>
    </ul>
  );
}
