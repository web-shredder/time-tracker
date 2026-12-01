"use client";

import { formatDuration } from "@/domain/duration";
import type { Suggestion } from "@/domain/gcal/suggest";
import type { Labels } from "@/server/time-types";
import { Logo } from "@/ui/Logo";
import { Tooltip } from "@/ui/Tooltip";
import { IconCalendarEvent, IconCheck, IconClose } from "@/ui/icons";
import { projectColorStyle } from "@/ui/projectColors";
import { clock } from "../format";
import { assignmentText, type SuggestionActions } from "./SuggestionBlock";
import styles from "./calendar.module.css";

/** The selected day's calendar events with nothing logged, under the day's entries. */
export function DaySuggestions({ date, suggestions, labels, actions }: { date: string; suggestions: Suggestion[]; labels: Labels; actions: SuggestionActions }) {
  const rows = suggestions.filter((s) => s.date === date);
  if (rows.length === 0) return null;
  return (
    <section className={styles.dayGroup} aria-label="From your calendar">
      <h2 className={styles.dayGroupHead}>
        <IconCalendarEvent size={14} aria-hidden="true" />
        From your calendar
      </h2>
      <ul className={styles.dayGroupList}>
        {rows.map((s) => {
          const a = assignmentText(s, labels);
          return (
            <li key={s.key} className={styles.dayRow} data-remembered={a ? "" : undefined}>
              <span className={styles.dayRowMarker} style={a ? projectColorStyle(a.color) : undefined} aria-hidden="true" />
              <button type="button" className={styles.dayRowOpen} onClick={(e) => actions.onOpen(s, e.currentTarget.closest("li") ?? e.currentTarget)}>
                <span className={styles.dayRowTitle}>
                  <span>{s.title}</span>
                </span>
                <span className={styles.dayRowMeta}>
                  {a ? (
                    <>
                      {a.client ? <Logo name={a.client} src={a.logo} size={16} /> : null}
                      <span>
                        {a.project}, {a.task}
                      </span>
                    </>
                  ) : (
                    <span>{s.tentative ? "Not accepted. Choose a project." : "Choose a project"}</span>
                  )}
                </span>
              </button>
              <span className={styles.dayRowTime}>{s.start !== null && s.end !== null ? `${clock(s.start)} to ${clock(s.end)}` : "All day"}</span>
              <span className={styles.dayRowDuration}>{s.minutes !== null ? formatDuration(s.minutes) : ""}</span>
              <span className={styles.dayRowActions}>
                <Tooltip label="Not work: hide this event">
                  <button type="button" className={styles.dismissButton} aria-label={`Not work: hide ${s.title}`} onClick={() => actions.onDismiss(s)}>
                    <IconClose size={14} aria-hidden="true" />
                  </button>
                </Tooltip>
                {a ? (
                  <Tooltip label={`Log to ${a.project}, ${a.task}`} wrap>
                    <button type="button" className={styles.logButton} aria-label={`Log ${s.title} to ${a.project}, ${a.task}`} onClick={() => actions.onLog(s)}>
                      <IconCheck size={14} strokeWidth={2.5} aria-hidden="true" />
                    </button>
                  </Tooltip>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
