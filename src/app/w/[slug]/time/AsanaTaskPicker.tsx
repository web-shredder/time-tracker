"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { noteForTask, stripTaskUrl, taskGidFromUrl, type PickerAsanaTask } from "@/domain/asana/tasks";
import { loadAsanaTasks, resolveAsanaTaskUrl } from "@/server/asana/actions";
import { AsanaMark } from "@/ui/AsanaMark";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";
import { IconButton } from "@/ui/IconButton";
import { Popover } from "@/ui/Popover";
import { IconClose } from "@/ui/icons";
import styles from "./asana-picker.module.css";
import { AsanaTaskLink } from "./AsanaTaskLink";

export { AsanaTaskLink };

export type AsanaChoice = { gid: string; name: string } | null;

// The tasks of each tracker project, read once per page view; the server reads Asana again when
// its cache is older than a few minutes.
const cache = new Map<string, Promise<{ linked: boolean; tasks: PickerAsanaTask[] }>>();

function tasksFor(slug: string, projectId: string) {
  const key = `${slug}|${projectId}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = loadAsanaTasks(slug, projectId).then((r) => (r.ok ? { linked: r.linked, tasks: r.tasks } : { linked: false, tasks: [] }));
    hit.catch(() => cache.delete(key));
    cache.set(key, hit);
  }
  return hit;
}

function shortDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/**
 * The optional "Asana task" picker for an entry, the quick entry row and the timer. It shows only
 * when the chosen project has a linked Asana project. Choosing a task fills an empty note with the
 * task's name (a typed note stays). An Asana task URL pasted into the note is attached and taken
 * out of the note. Asana text is shown as plain text.
 */
export function AsanaTaskPicker({
  projectId,
  value,
  onChange,
  note,
  onNote,
  compact = false,
  bar = false,
  labelClassName,
}: {
  projectId: string | null;
  value: AsanaChoice;
  onChange: (task: AsanaChoice) => void;
  note: string;
  onNote: (note: string) => void;
  /** A smaller control without the label, for the quick entry row and the timer's popover. */
  compact?: boolean;
  /**
   * For the timer's top bar: only a small Asana mark button, colored with the task's name as its
   * tooltip once a task is chosen; it opens the picker in a popover.
   */
  bar?: boolean;
  /** The label's class, to match the host form's labels (the timer window). */
  labelClassName?: string;
}) {
  const [barOpen, setBarOpen] = useState(false);
  const params = useParams<{ slug: string }>();
  const slug = params?.slug ?? "";
  const [state, setState] = useState<{ projectId: string; linked: boolean; tasks: PickerAsanaTask[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ note, value, onChange, onNote });
  useEffect(() => {
    latest.current = { note, value, onChange, onNote };
  });

  useEffect(() => {
    if (!projectId || !slug) return;
    let live = true;
    tasksFor(slug, projectId).then((r) => live && setState({ projectId, ...r }));
    return () => {
      live = false;
    };
  }, [slug, projectId]);

  // A pasted Asana task URL in the note: attach the task and take the URL out of the note.
  const pastedGid = taskGidFromUrl(note);
  useEffect(() => {
    if (!pastedGid || !projectId || !slug || latest.current.value?.gid === pastedGid) return;
    let live = true;
    resolveAsanaTaskUrl(slug, projectId, latest.current.note).then((r) => {
      if (!live) return;
      if (!r.ok) return setError(r.error);
      if (!r.task) return;
      setError(null);
      latest.current.onChange({ gid: r.task.gid, name: r.task.name });
      latest.current.onNote(noteForTask(stripTaskUrl(latest.current.note), r.task.name));
    });
    return () => {
      live = false;
    };
  }, [pastedGid, projectId, slug]);

  const ready = state && state.projectId === projectId ? state : null;
  const options = useMemo<ComboboxOption[]>(() => {
    if (!ready) return [];
    const list: ComboboxOption[] = ready.tasks.map((t) => ({
      value: t.gid,
      label: t.name,
      meta: [t.sectionName, t.dueOn ? `due ${shortDate(t.dueOn)}` : null].filter(Boolean).join(", ") || undefined,
    }));
    if (value && !ready.tasks.some((t) => t.gid === value.gid)) list.unshift({ value: value.gid, label: value.name });
    return list;
  }, [ready, value]);

  if (!projectId || !ready || (!ready.linked && !value)) return null;

  if (bar) {
    return (
      <Popover
        open={barOpen}
        onClose={() => setBarOpen(false)}
        label="Asana task"
        align="end"
        className={styles.barPanel}
        anchor={
          <IconButton
            size="sm"
            className={value ? undefined : styles.barMarkEmpty}
            label={value ? `Asana task: ${value.name}` : "Choose an Asana task"}
            tooltipSide="bottom"
            icon={<AsanaMark size={14} />}
            aria-expanded={barOpen}
            onClick={() => setBarOpen((o) => !o)}
          />
        }
      >
        <AsanaTaskPicker projectId={projectId} value={value} onChange={onChange} note={note} onNote={onNote} />
      </Popover>
    );
  }

  return (
    <div className={compact ? styles.compact : styles.field}>
      {compact ? null : (
        <span className={labelClassName ?? styles.label} id="asana-task-label">
          Asana task
        </span>
      )}
      <div className={styles.control}>
        <span className={styles.mark} aria-hidden="true">
          <AsanaMark size={14} />
        </span>
        <Combobox
          aria-label="Asana task"
          options={options}
          value={value?.gid ?? null}
          placeholder={ready.tasks.length ? "Asana task (optional)" : "No open Asana tasks"}
          emptyText="No Asana task matches."
          disabled={!ready.linked && !value}
          onChange={(gid) => {
            const t = ready.tasks.find((x) => x.gid === gid);
            const name = t?.name ?? value?.name ?? "";
            onChange({ gid, name });
            onNote(noteForTask(note, name));
            setError(null);
          }}
        />
        {value ? <AsanaTaskLink task={value} size={14} /> : null}
        {value ? <IconButton size="sm" label="Remove Asana task" icon={<IconClose />} onClick={() => onChange(null)} /> : null}
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
