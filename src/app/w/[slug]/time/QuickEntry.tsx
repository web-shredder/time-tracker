"use client";

import { useRef, useState, type FormEvent } from "react";
import { useCreate } from "../_create/CreateProvider";
import { parseDuration } from "@/domain/duration";
import type { PickerProject } from "@/server/time-types";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Input } from "@/ui/Field";
import { dayTitle } from "./format";
import { projectOptions } from "./projectOptions";
import { TaskPicker, taskForProject } from "./TaskPicker";
import { AsanaTaskPicker, type AsanaChoice } from "./AsanaTaskPicker";
import styles from "./time.module.css";

export type QuickValues = { projectId: string; taskId: string; minutes: number; note: string; asana?: AsanaChoice };

type Props = {
  date: string;
  projects: PickerProject[];
  projectId: string | null;
  taskId: string | null;
  notesRequired: boolean;
  onProjectChange: (projectId: string, taskId: string | null) => void;
  onTaskChange: (taskId: string) => void;
  /** Resolves true when the entry was accepted (it saves in the background). */
  onSubmit: (values: QuickValues) => boolean;
  /** Reads the picker again after a project is created from it, then selects it. */
  onProjectCreated?: (projectId: string) => Promise<void>;
};

/**
 * One row: project, task, duration, note. Enter saves to the selected day. Project and task stay
 * selected for the next entry, and focus returns to the duration field.
 */
export function QuickEntry({
  date,
  projects,
  projectId,
  taskId,
  notesRequired,
  onProjectChange,
  onTaskChange,
  onSubmit,
  onProjectCreated,
}: Props) {
  const create = useCreate();
  const [duration, setDuration] = useState("");
  const [note, setNote] = useState("");
  const [asana, setAsana] = useState<AsanaChoice>(null);
  const [errors, setErrors] = useState<{ project?: string; duration?: string; note?: string }>({});
  const durationRef = useRef<HTMLInputElement>(null);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const tasks = project?.tasks ?? [];

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!project) next.project = "Choose a project.";
    else if (!taskId || !tasks.some((t) => t.id === taskId)) next.project = "Choose a task.";
    const parsed = parseDuration(duration);
    if (!parsed.ok) next.duration = parsed.error;
    if (notesRequired && note.trim() === "") next.note = "Add a note.";
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.ok || !project || !taskId) {
      if (next.duration) durationRef.current?.focus();
      return;
    }
    const accepted = onSubmit({ projectId: project.id, taskId, minutes: parsed.minutes, note: note.trim(), ...(asana ? { asana } : {}) });
    if (accepted) {
      setDuration("");
      setNote("");
      setAsana(null);
      durationRef.current?.focus();
    }
  }

  const error = errors.project ?? errors.duration ?? errors.note;

  return (
    <form className={styles.quick} onSubmit={submit} aria-label="Quick entry" noValidate>
      <div className={styles.quickFields}>
        <div className={styles.quickProject}>
          <Combobox
            aria-label="Project"
            options={projectOptions(projects)}
            value={projectId}
            placeholder="Project"
            aria-invalid={errors.project ? true : undefined}
            onChange={(id) => {
              onProjectChange(id, taskForProject(projects.find((x) => x.id === id), taskId));
              if (id !== projectId) setAsana(null);
              setErrors((x) => ({ ...x, project: undefined }));
            }}
            action={
              create?.canCreate
                ? { label: () => "New project", onSelect: () => create.openProject({ onCreated: (p) => void onProjectCreated?.(p.id) }) }
                : undefined
            }
          />
        </div>
        <div className={styles.quickTask}>
          <TaskPicker
            aria-label="Task"
            project={project}
            value={taskId}
            onChange={(id) => {
              onTaskChange(id);
              setErrors((x) => ({ ...x, project: undefined }));
            }}
          />
        </div>
        <div className={styles.quickDuration}>
          <Input
            ref={durationRef}
            aria-label="Duration"
            placeholder="1:30"
            inputMode="decimal"
            autoComplete="off"
            value={duration}
            aria-invalid={errors.duration ? true : undefined}
            aria-describedby={error ? "quick-error" : undefined}
            onChange={(e) => {
              setDuration(e.target.value);
              if (errors.duration) setErrors((x) => ({ ...x, duration: undefined }));
            }}
          />
        </div>
        <div className={styles.quickNote}>
          <Input
            aria-label="Note"
            placeholder={notesRequired ? "Note" : "Note (optional)"}
            autoComplete="off"
            value={note}
            aria-invalid={errors.note ? true : undefined}
            onChange={(e) => {
              setNote(e.target.value);
              if (errors.note) setErrors((x) => ({ ...x, note: undefined }));
            }}
          />
        </div>
        <Button type="submit" variant="secondary" className={styles.quickSubmit}>
          Add to {dayTitle(date).split(",")[0]}
        </Button>
      </div>
      <AsanaTaskPicker compact projectId={projectId} value={asana} onChange={setAsana} note={note} onNote={setNote} />
      {error ? (
        <p id="quick-error" className={styles.quickError} role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
