"use client";

import { useMemo, useState } from "react";
import { formatDuration, parseDuration } from "@/domain/duration";
import { rankProjects } from "@/domain/gcal/rank";
import type { Suggestion } from "@/domain/gcal/suggest";
import type { PickerProject } from "@/server/time-types";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconCalendarEvent, IconNeverSuggest, IconNotWork } from "@/ui/icons";
import { clock, weekdayShort } from "../format";
import { projectOptions } from "../projectOptions";
import { TaskPicker, taskForProject } from "../TaskPicker";
import { Floating } from "./Floating";
import styles from "./calendar.module.css";

export type LogValues = { projectId: string; taskId: string; minutes: number; note: string; remember: boolean };

/** When the suggestion's event happens, in words: "Mon 30, 10:00 AM to 10:30 AM". */
export function whenText(s: Suggestion): string {
  const day = `${weekdayShort(s.date)} ${Number(s.date.slice(8, 10))}`;
  return s.start !== null && s.end !== null ? `${day}, ${clock(s.start)} to ${clock(s.end)}` : `${day}, all day`;
}

/** Projects in picker order for an event: the ranked guess first, and the guess to preselect. */
export function rankedProjects(s: Suggestion, projects: PickerProject[], clientDomains: Record<string, string | null>, recent: string[]) {
  const rank = rankProjects(
    { title: s.title, attendeeDomains: s.attendeeDomains },
    projects.map((p) => ({
      id: p.id,
      name: p.name,
      clientName: p.clientName,
      clientDomain: clientDomains[p.id] ?? null,
      recentRank: recent.indexOf(p.id) === -1 ? null : recent.indexOf(p.id),
      clientWork: p.type !== "internal" && p.type !== "time_off",
    })),
  );
  const byId = new Map(projects.map((p) => [p.id, p]));
  return { ordered: rank.ids.map((id) => byId.get(id)!).filter(Boolean), strong: rank.strong };
}

/**
 * The compact panel for one suggestion: project (ranked from the event), task, duration, note,
 * and "Remember for events named ...". "Log time" writes the entry; the two icon buttons hide the
 * event or every event with its name.
 */
export function SuggestionPanel({
  suggestion: s,
  anchor,
  returnFocus,
  projects,
  clientDomains,
  recentProjectIds,
  notesRequired,
  onClose,
  onLog,
  onNotWork,
  onNeverSuggest,
}: {
  suggestion: Suggestion;
  anchor: DOMRect;
  returnFocus: HTMLElement | null;
  projects: PickerProject[];
  clientDomains: Record<string, string | null>;
  recentProjectIds: string[];
  notesRequired: boolean;
  onClose: () => void;
  onLog: (values: LogValues) => void;
  onNotWork: () => void;
  onNeverSuggest: () => void;
}) {
  const { ordered, strong } = useMemo(() => rankedProjects(s, projects, clientDomains, recentProjectIds), [s, projects, clientDomains, recentProjectIds]);
  const initialProject = s.rule?.projectId ?? strong;
  const [projectId, setProjectId] = useState<string | null>(initialProject);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const [taskId, setTaskId] = useState<string | null>(s.rule?.taskId ?? (project ? taskForProject(project, null) : null));
  const [duration, setDuration] = useState(s.minutes !== null ? formatDuration(s.minutes) : "");
  const [note, setNote] = useState(s.note);
  const [remember, setRemember] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const name = s.title.length > 60 ? `${s.title.slice(0, 57)}...` : s.title;

  function submit() {
    const next: Record<string, string> = {};
    if (!project) next.project = "Choose a project.";
    if (!taskId || !project?.tasks.some((t) => t.id === taskId)) next.task = "Choose a task.";
    const parsed = parseDuration(duration);
    if (!parsed.ok) next.duration = parsed.error;
    if (notesRequired && note.trim() === "") next.note = "This workspace requires a note. Add one.";
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.ok) return;
    onLog({ projectId: project!.id, taskId: taskId!, minutes: parsed.minutes, note: note.trim(), remember });
  }

  return (
    <Floating
      anchor={anchor}
      label={`Log ${s.title}`}
      onClose={onClose}
      returnFocus={returnFocus}
      focus={initialProject ? "[data-autofocus]" : "input"}
    >
      <form
        className={styles.panel}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className={styles.panelHead}>
          <IconCalendarEvent size={16} aria-hidden="true" className={styles.panelGlyph} />
          <div className={styles.panelTitleBlock}>
            <p className={styles.panelTitle} title={s.title}>
              {s.title}
            </p>
            <p className={styles.panelWhen}>{whenText(s)}</p>
            {s.tentative ? <p className={styles.notAccepted}>You have not accepted this invitation.</p> : null}
          </div>
        </div>
        <Field label="Project" error={errors.project}>
          <Combobox
            options={projectOptions(ordered)}
            value={projectId}
            placeholder="Search projects"
            onChange={(id) => {
              setProjectId(id);
              setTaskId(taskForProject(projects.find((p) => p.id === id), taskId));
            }}
          />
        </Field>
        <Field label="Task" error={errors.task}>
          <TaskPicker project={project} value={taskId} placeholder="Choose a task" onChange={setTaskId} />
        </Field>
        <div className={styles.panelRow}>
          <Field label="Duration" error={errors.duration}>
            <Input value={duration} placeholder="1:30" inputMode="decimal" autoComplete="off" onChange={(e) => setDuration(e.target.value)} />
          </Field>
          <Field label="Note" error={errors.note}>
            <Input value={note} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <label className={styles.remember}>
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>
            Remember for events named <q>{name}</q>
          </span>
        </label>
        <div className={styles.panelFooter}>
          <div className={styles.panelSecondary}>
            <IconButton size="sm" label="Not work: hide this event" icon={<IconNotWork />} onClick={onNotWork} />
            <IconButton size="sm" label={`Never suggest events named "${name}"`} icon={<IconNeverSuggest />} onClick={onNeverSuggest} />
          </div>
          <Button type="submit" variant="primary" size="sm" data-autofocus={initialProject ? "" : undefined}>
            Log time
          </Button>
        </div>
      </form>
    </Floating>
  );
}
