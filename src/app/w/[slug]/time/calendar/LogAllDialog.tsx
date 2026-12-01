"use client";

import { useMemo, useState } from "react";
import { formatDuration } from "@/domain/duration";
import type { Suggestion } from "@/domain/gcal/suggest";
import type { LogItem } from "@/server/calendar/types";
import type { Labels, PickerProject } from "@/server/time-types";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { Logo } from "@/ui/Logo";
import { projectOptions } from "../projectOptions";
import { TaskPicker, taskForProject } from "../TaskPicker";
import { rankedProjects, whenText } from "./SuggestionPanel";
import styles from "./calendar.module.css";

type Choice = { checked: boolean; projectId: string | null; taskId: string | null };

/**
 * Review before logging several calendar events at once: the remembered ones first, checked,
 * with their project and task; the others below with pickers, checked once both are chosen.
 * "Log N" writes the checked rows in one action; a row the entry rules refuse (a closed month,
 * an archived project) shows the reason and stays.
 */
export function LogAllDialog({
  open,
  title,
  suggestions,
  labels,
  projects,
  clientDomains,
  recentProjectIds,
  notesRequired,
  errors,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  suggestions: Suggestion[];
  labels: Labels;
  projects: PickerProject[];
  clientDomains: Record<string, string | null>;
  recentProjectIds: string[];
  notesRequired: boolean;
  /** Refusals from the last submit, by suggestion key. */
  errors: Record<string, string>;
  busy: boolean;
  onClose: () => void;
  onSubmit: (items: (LogItem & { key: string })[]) => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} width="lg" scroll>
      {open ? (
        <ReviewForm
          key={suggestions.map((s) => s.key).join(",")}
          suggestions={suggestions}
          labels={labels}
          projects={projects}
          clientDomains={clientDomains}
          recentProjectIds={recentProjectIds}
          notesRequired={notesRequired}
          errors={errors}
          busy={busy}
          onClose={onClose}
          onSubmit={onSubmit}
        />
      ) : null}
    </Dialog>
  );
}

function ReviewForm({
  suggestions,
  labels,
  projects,
  clientDomains,
  recentProjectIds,
  notesRequired,
  errors,
  busy,
  onClose,
  onSubmit,
}: Omit<Parameters<typeof LogAllDialog>[0], "open" | "title">) {
  const remembered = suggestions.filter((s) => s.rule && s.minutes !== null);
  const others = suggestions.filter((s) => !s.rule || s.minutes === null);
  const [choices, setChoices] = useState<Record<string, Choice>>(() => {
    const out: Record<string, Choice> = {};
    for (const s of remembered) out[s.key] = { checked: true, projectId: s.rule!.projectId, taskId: s.rule!.taskId };
    for (const s of others) {
      const strong = rankedProjects(s, projects, clientDomains, recentProjectIds).strong;
      const p = projects.find((x) => x.id === strong);
      out[s.key] = { checked: false, projectId: strong, taskId: p ? taskForProject(p, null) : null };
    }
    return out;
  });
  const set = (key: string, patch: Partial<Choice>) => setChoices((c) => ({ ...c, [key]: { ...c[key], ...patch } }));
  const ready = (s: Suggestion) => {
    const c = choices[s.key];
    return c.checked && c.projectId && c.taskId && s.minutes !== null && (!notesRequired || s.note.trim() !== "");
  };
  const count = suggestions.filter(ready).length;
  const total = useMemo(() => suggestions.filter(ready).reduce((n, s) => n + (s.minutes ?? 0), 0), [suggestions, choices]); // eslint-disable-line react-hooks/exhaustive-deps

  function submit() {
    onSubmit(
      suggestions.filter(ready).map((s) => ({
        key: s.key,
        calendarId: s.calendarId,
        eventId: s.eventId,
        projectId: choices[s.key].projectId!,
        taskId: choices[s.key].taskId!,
        note: s.note,
        // A first-time event logged here is remembered, as the panel does by default.
        remember: !s.rule,
      })),
    );
  }

  return (
    <form
      className={styles.review}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {remembered.length > 0 ? (
        <section className={styles.reviewSection}>
          <h3 className={styles.reviewHead}>
            <span>Remembered assignments</span>
          </h3>
          <ul className={styles.reviewList}>
            {remembered.map((s) => {
              const p = labels.projects[s.rule!.projectId];
              return (
                <li key={s.key} className={styles.reviewRow}>
                  <input
                    type="checkbox"
                    aria-label={`Log ${s.title}`}
                    checked={choices[s.key].checked}
                    onChange={(e) => set(s.key, { checked: e.target.checked })}
                  />
                  <span className={styles.reviewEvent}>
                    <span className={styles.reviewTitle} title={s.title}>
                      {s.title}
                    </span>
                    <span className={styles.reviewWhen}>{whenText(s)}</span>
                  </span>
                  <span className={styles.reviewAssign}>
                    <Logo name={p?.clientName || "Project"} src={p?.clientLogoUrl} size={20} />
                    <span>
                      {p?.name ?? "Project"}, <span className={styles.reviewTask}>{labels.tasks[s.rule!.taskId] ?? ""}</span>
                    </span>
                  </span>
                  <span className={styles.reviewDuration}>{formatDuration(s.minutes!)}</span>
                  {errors[s.key] ? <span className={styles.reviewError}>{errors[s.key]}</span> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {others.length > 0 ? (
        <section className={styles.reviewSection}>
          <h3 className={styles.reviewHead}>
            <span>Choose a project and task</span>
          </h3>
          <ul className={styles.reviewList}>
            {others.map((s) => {
              const c = choices[s.key];
              const project = projects.find((p) => p.id === c.projectId) ?? null;
              const ordered = rankedProjects(s, projects, clientDomains, recentProjectIds).ordered;
              return (
                <li key={s.key} className={styles.reviewRow} data-unremembered="">
                  <input
                    type="checkbox"
                    aria-label={`Log ${s.title}`}
                    checked={c.checked}
                    disabled={!c.projectId || !c.taskId || s.minutes === null}
                    onChange={(e) => set(s.key, { checked: e.target.checked })}
                  />
                  <span className={styles.reviewEvent}>
                    <span className={styles.reviewTitle} title={s.title}>
                      {s.title}
                    </span>
                    <span className={styles.reviewWhen}>{whenText(s)}</span>
                  </span>
                  <span className={styles.reviewPickers}>
                    <Combobox
                      aria-label={`Project for ${s.title}`}
                      options={projectOptions(ordered)}
                      value={c.projectId}
                      placeholder="Project"
                      showGroup={false}
                      onChange={(id) => {
                        const t = taskForProject(projects.find((p) => p.id === id), c.taskId);
                        set(s.key, { projectId: id, taskId: t, checked: Boolean(t) });
                      }}
                    />
                    <TaskPicker
                      aria-label={`Task for ${s.title}`}
                      project={project}
                      value={c.taskId}
                      onChange={(t) => set(s.key, { taskId: t, checked: Boolean(c.projectId) })}
                    />
                  </span>
                  <span className={styles.reviewDuration}>{s.minutes !== null ? formatDuration(s.minutes) : "All day"}</span>
                  {errors[s.key] ? <span className={styles.reviewError}>{errors[s.key]}</span> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className={styles.panelFooter}>
        <span className={styles.reviewWhen}>{count > 0 ? `${count} ${count === 1 ? "entry" : "entries"}, ${formatDuration(total)}` : "Nothing checked"}</span>
        <span className={styles.panelSecondary}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={count === 0 || busy} loading={busy}>
            {count > 0 ? `Log ${count}` : "Log"}
          </Button>
        </span>
      </div>
    </form>
  );
}
