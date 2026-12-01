"use client";

import type { CSSProperties } from "react";
import { formatDuration } from "@/domain/duration";
import type { Suggestion } from "@/domain/gcal/suggest";
import type { Labels } from "@/server/time-types";
import { Logo } from "@/ui/Logo";
import { Tooltip } from "@/ui/Tooltip";
import { IconCalendarEvent, IconCheck, IconClose } from "@/ui/icons";
import { projectColorStyle } from "@/ui/projectColors";
import { clock } from "../format";
import styles from "./calendar.module.css";

export type SuggestionActions = {
  /** Opens the panel for the suggestion beside `el`. */
  onOpen: (s: Suggestion, el: HTMLElement) => void;
  /** Logs a suggestion with a remembered assignment in one click. */
  onLog: (s: Suggestion) => void;
  /** "Not work": hides this one event. */
  onDismiss: (s: Suggestion) => void;
};

/** What the suggestion will log to, or null: "Search retainer, Client meetings". */
export function assignmentText(
  s: Suggestion,
  labels: Labels,
): { project: string; client: string; logo: string | null | undefined; task: string; color: number } | null {
  if (!s.rule) return null;
  const p = labels.projects[s.rule.projectId];
  return { project: p?.name ?? "Project", client: p?.clientName ?? "", logo: p?.clientLogoUrl, task: labels.tasks[s.rule.taskId] ?? "Task", color: p?.color ?? 10 };
}

function accessibleName(s: Suggestion, labels: Labels): string {
  const a = assignmentText(s, labels);
  const when = s.start !== null && s.end !== null ? `${clock(s.start)} to ${clock(s.end)}` : "all day";
  return `Calendar event ${s.title}, ${when}${s.tentative ? ", not accepted" : ""}${a ? `, remembered as ${a.project}, ${a.task}` : ", no project yet"}`;
}

/**
 * A calendar event that nothing is logged for, drawn as an outline at its time. A remembered
 * event has a check button that logs it in one click; the x hides it ("Not work"); the block
 * itself opens the panel. `narrow` is the thin strip drawn beside entries that overlap it.
 */
export function SuggestionBlock({
  s,
  labels,
  style,
  height,
  narrow,
  actions,
}: {
  s: Suggestion;
  labels: Labels;
  style: CSSProperties;
  height: number;
  narrow: boolean;
  actions: SuggestionActions;
}) {
  const a = assignmentText(s, labels);
  const name = accessibleName(s, labels);
  const size = height < 20 ? "xs" : height < 36 ? "sm" : undefined;

  if (narrow) {
    return (
      <div className={styles.suggestion} data-narrow="" data-remembered={a ? "" : undefined} data-tentative={s.tentative ? "" : undefined} style={style}>
        <Tooltip label={`${s.title}${a ? `\nRemembered: ${a.project}, ${a.task}` : ""}`} side="bottom" wrap>
          <button type="button" className={styles.suggestionOpen} aria-label={name} onClick={(e) => actions.onOpen(s, e.currentTarget)}>
            {a ? null : <IconCalendarEvent size={12} aria-hidden="true" />}
          </button>
        </Tooltip>
        {a ? (
          <Tooltip label={`Log to ${a.project}, ${a.task}`} side="bottom" wrap>
            <button type="button" className={styles.logButton} aria-label={`Log ${s.title} to ${a.project}, ${a.task}`} onClick={() => actions.onLog(s)}>
              <IconCheck size={12} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
      </div>
    );
  }

  return (
    <div className={styles.suggestion} data-size={size} data-remembered={a ? "" : undefined} data-tentative={s.tentative ? "" : undefined} style={style}>
      <button
        type="button"
        className={styles.suggestionOpen}
        aria-label={name}
        title={`${s.title}${s.tentative ? "\nYou have not accepted this invitation." : ""}`}
        onClick={(e) => actions.onOpen(s, e.currentTarget)}
      >
        <span className={styles.suggestionTop}>
          {/* A remembered event shows the color of the project it logs to; the others the calendar glyph. */}
          {a ? (
            <span className={styles.suggestionMarker} style={projectColorStyle(a.color)} aria-hidden="true" />
          ) : (
            <IconCalendarEvent size={12} aria-hidden="true" className={styles.suggestionGlyph} />
          )}
          <span className={styles.suggestionTitle}>{s.title}</span>
        </span>
        {size === undefined ? (
          a ? (
            <span className={styles.suggestionMeta}>
              {a.client ? <Logo name={a.client} src={a.logo} size={16} letter={false} /> : null}
              <span className={styles.suggestionMetaText}>{a.project}</span>
            </span>
          ) : (
            <span className={styles.suggestionMeta}>
              <span className={styles.suggestionMetaText}>{s.minutes !== null ? formatDuration(s.minutes) : "All day"}</span>
            </span>
          )
        ) : null}
      </button>
      <span className={styles.suggestionActions}>
        <Tooltip label="Not work: hide this event">
          <button type="button" className={styles.dismissButton} aria-label={`Not work: hide ${s.title}`} onClick={() => actions.onDismiss(s)}>
            <IconClose size={12} aria-hidden="true" />
          </button>
        </Tooltip>
        {a ? (
          <Tooltip label={`Log ${s.minutes !== null ? formatDuration(s.minutes) : ""} to ${a.project}, ${a.task}`} wrap>
            <button type="button" className={styles.logButton} aria-label={`Log ${s.title} to ${a.project}, ${a.task}`} onClick={() => actions.onLog(s)}>
              <IconCheck size={12} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
      </span>
    </div>
  );
}

/** An all-day suggestion in the No start row. */
export function SuggestionChip({ s, labels, actions }: { s: Suggestion; labels: Labels; actions: SuggestionActions }) {
  return (
    <div className={styles.suggestionChip}>
      <button type="button" className={styles.suggestionOpen} aria-label={accessibleName(s, labels)} title={s.title} onClick={(e) => actions.onOpen(s, e.currentTarget)}>
        <IconCalendarEvent size={12} aria-hidden="true" className={styles.suggestionGlyph} />
        <span className={styles.suggestionTitle}>{s.title}</span>
      </button>
      <Tooltip label="Not work: hide this event">
        <button type="button" className={styles.dismissButton} aria-label={`Not work: hide ${s.title}`} onClick={() => actions.onDismiss(s)}>
          <IconClose size={12} aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
}
