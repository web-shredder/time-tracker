"use client";

import { entryInvoiceMarkAction, removeEntryFromInvoiceAction } from "@/server/invoicing/actions";

import { useEffect, useState } from "react";
import { useCreate, type CreatedProject } from "../_create/CreateProvider";
import { DAY_MINUTES, formatDuration, isLongEntry, maxMinutesFor, parseDuration } from "@/domain/duration";
import { isIsoDate } from "@/domain/zoned";
import type { Entry, PickerProject } from "@/server/time-types";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Textarea } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconDuplicate } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { utcToZoned } from "@/domain/zoned";
import { IconNoticeSoon } from "@/ui/icons";
import type { EventChange } from "./calendar/useCalendar";
import { clock, parseTimeInput, timeInputValue, weekdayShort } from "./format";
import { projectOptions } from "./projectOptions";
import { AsanaTaskPicker, type AsanaChoice } from "./AsanaTaskPicker";
import { TaskPicker, taskForProject } from "./TaskPicker";
import { Check } from "../_manage/shared";
import styles from "./time.module.css";

export type EntryValues = Omit<Entry, "id" | "memberId">;

export type DialogState = {
  /** The entry being edited, or null for a new entry. */
  entry: Entry | null;
  projectId: string | null;
  taskId: string | null;
  date: string;
  minutes: number | null;
  start: number | null;
  note: string;
};

type Props = {
  state: DialogState | null;
  projects: PickerProject[];
  /** Name of a project the person can no longer log to, so an old entry still shows it. */
  projectLabel: (id: string) => { name: string; clientName: string; clientLogoUrl?: string | null } | null;
  notesRequired: boolean;
  onClose: () => void;
  onSave: (values: EntryValues, entry: Entry | null) => void;
  onDuplicate: (values: EntryValues) => void;
  onDelete: (entry: Entry) => void;
  /** Reads the picker again after a project is created from it. */
  onProjectCreated?: () => Promise<void>;
  /** The entry's calendar event moved or changed length since it was logged. */
  calendarChange?: EventChange | null;
  timezone?: string;
  /** "update" moves the entry to the event's time; "keep" stops offering the change. */
  onCalendarChange?: (entry: Entry, mode: "update" | "keep") => void;
  /** With the Invoices module on: the workspace, to show the invoice an entry is billed on. */
  billed?: { slug: string } | null;
};

export function EntryDialog(props: Props) {
  const { state } = props;
  return (
    <Dialog
      open={state !== null}
      onClose={props.onClose}
      title={state?.entry ? "Edit entry" : "New entry"}
      width="md"
    >
      {state ? <EntryForm key={state.entry?.id ?? `new-${state.date}-${state.start}`} {...props} state={state} /> : null}
    </Dialog>
  );
}

function EntryForm({ state, projects, projectLabel, notesRequired, onClose, onSave, onDuplicate, onDelete, onProjectCreated, calendarChange, timezone, onCalendarChange, billed }: Props & { state: DialogState }) {
  const create = useCreate();
  // A project created from the picker, shown selected until the refreshed picker lists it.
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const [projectId, setProjectId] = useState<string | null>(state.projectId);
  const [taskId, setTaskId] = useState<string | null>(state.taskId);
  const [date, setDate] = useState(state.date);
  const [duration, setDuration] = useState(state.minutes ? formatDuration(state.minutes) : "");
  const [start, setStart] = useState(state.start !== null ? timeInputValue(state.start) : "");
  const [note, setNote] = useState(state.note);
  // The Asana task; sent to the server only when the person changed it here.
  const [asana, setAsana] = useState<AsanaChoice>(state.entry?.asana ?? null);
  const [asanaTouched, setAsanaTouched] = useState(false);
  // The billable flag, for an owner, an admin or the project's manager. Until it is changed here it
  // follows the task (and is not sent), as the database does for everyone else.
  const [billable, setBillable] = useState<boolean | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Keep a project the person can no longer log to selectable for this one entry.
  const options = projectOptions(projects);
  const project = projects.find((p) => p.id === projectId);
  if (projectId && !project && created?.id === projectId) {
    options.unshift({
      value: created.id,
      label: created.name,
      group: created.clientName,
      leading: <Logo name={created.clientName} src={created.clientLogoUrl} size={16} />,
    });
  } else if (projectId && !project) {
    const label = projectLabel(projectId);
    options.unshift({
      value: projectId,
      label: label?.name ?? "Project",
      group: label?.clientName ?? "",
      leading: <Logo name={label?.clientName || "Project"} src={label?.clientLogoUrl} size={16} />,
    });
  }
  const tasks = project?.tasks ?? [];
  const taskBillable = tasks.find((t) => t.id === taskId)?.billable;
  const sameTask = state.entry !== null && state.entry.projectId === projectId && state.entry.taskId === taskId;
  const shownBillable = billable ?? (sameTask && state.entry?.billable !== undefined ? state.entry.billable : (taskBillable ?? true));
  const canSetBillable = project?.canSetBillable === true;
  // An imported entry over 24 hours keeps its real duration and may be edited up to one week.
  const long = state.entry !== null && isLongEntry(state.entry.minutes);
  const maxMinutes = maxMinutesFor(state.entry?.minutes);

  // Once the refreshed picker lists the new project, choose its first task.
  useEffect(() => {
    if (!created || !project || project.id !== created.id || taskId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- picks the task once the new project's tasks arrive
    setTaskId(taskForProject(project, null));
  }, [created, project, taskId]);

  function read(): EntryValues | null {
    const next: Record<string, string> = {};
    if (!projectId || !project) next.project = "Choose a project you can log time to.";
    if (!taskId || !tasks.some((t) => t.id === taskId)) next.task = "Choose a task.";
    if (!isIsoDate(date)) next.date = "Enter a real date.";
    const parsed = parseDuration(duration, maxMinutes);
    if (!parsed.ok) next.duration = parsed.error;
    let startMinutes: number | null = null;
    if (start.trim() !== "") {
      startMinutes = parseTimeInput(start);
      if (startMinutes === null) next.start = "Enter a time, like 9:30 AM.";
      else if (parsed.ok && startMinutes + parsed.minutes > DAY_MINUTES) next.start = "The entry must end by midnight. Choose an earlier start or a shorter duration.";
    }
    if (notesRequired && note.trim() === "") next.note = "This workspace requires a note. Add one.";
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.ok) return null;
    return {
      projectId: projectId!,
      taskId: taskId!,
      entryDate: date,
      minutes: parsed.minutes,
      note: note.trim(),
      start: startMinutes,
      end: startMinutes !== null ? startMinutes + parsed.minutes : null,
      ...(asanaTouched ? { asana } : {}),
      ...(canSetBillable && billable !== null ? { billable } : {}),
    };
  }

  return (
    <form
      className={styles.dialogForm}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const values = read();
        if (values) onSave(values, state.entry);
      }}
    >
      {billed && state.entry ? <BilledNote slug={billed.slug} entryId={state.entry.id} /> : null}
      {calendarChange && state.entry && timezone && onCalendarChange ? (
        <CalendarChangeNotice change={calendarChange} timezone={timezone} onUpdate={() => onCalendarChange(state.entry!, "update")} onKeep={() => onCalendarChange(state.entry!, "keep")} />
      ) : null}
      <Field label="Project" error={errors.project}>
        <Combobox
          options={options}
          value={projectId}
          placeholder="Search projects"
          onChange={(id) => {
            setProjectId(id);
            setTaskId(taskForProject(projects.find((x) => x.id === id), taskId));
          }}
          action={
            create?.canCreate
              ? {
                  label: () => "New project",
                  onSelect: () =>
                    create.openProject({
                      onCreated: (p) => {
                        setCreated(p);
                        setProjectId(p.id);
                        setTaskId(null);
                        void onProjectCreated?.();
                      },
                    }),
                }
              : undefined
          }
        />
      </Field>
      <Field label="Task" error={errors.task}>
        <TaskPicker project={project ?? null} value={taskId} placeholder="Choose a task" onChange={setTaskId} />
      </Field>
      <div className={styles.dialogRow}>
        <Field label="Date" error={errors.date}>
          <Input type="date" value={date} required onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field
          label="Duration"
          error={errors.duration}
          hint={long ? `Imported entry over 24 hours. Up to ${formatDuration(maxMinutes)}.` : undefined}
        >
          <Input
            value={duration}
            placeholder="1:30"
            inputMode="decimal"
            autoComplete="off"
            data-autofocus={state.entry ? undefined : ""}
            onChange={(e) => setDuration(e.target.value)}
          />
        </Field>
        <Field label="Start time" error={errors.start}>
          <Input type="time" step={900} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
      </div>
      <AsanaTaskPicker projectId={projectId} value={asana} onChange={(t) => (setAsana(t), setAsanaTouched(true))} note={note} onNote={setNote} />
      <Field label="Note" error={errors.note}>
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {canSetBillable ? <Check label="Billable" checked={shownBillable} onChange={setBillable} /> : null}
      <div className={styles.dialogFooter}>
        {state.entry ? (
          <div className={styles.dialogSecondary}>
            <Button variant="dangerQuiet" onClick={() => onDelete(state.entry!)}>
              Delete
            </Button>
            <IconButton
              label="Duplicate entry"
              icon={<IconDuplicate />}
              onClick={() => {
                const values = read();
                if (values) onDuplicate(values);
              }}
            />
          </div>
        ) : null}
        <div className={styles.dialogPrimary}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </div>
    </form>
  );
}

/** "Calendar event changed": the event's new time, with Update entry and Keep. Never applied without a click. */
function CalendarChangeNotice({ change, timezone, onUpdate, onKeep }: { change: EventChange; timezone: string; onUpdate: () => void; onKeep: () => void }) {
  const s = utcToZoned(change.startsAt, timezone);
  const e = utcToZoned(change.endsAt, timezone);
  const end = e.date === s.date ? e.minutes : 1440;
  return (
    <div className={styles.changeNotice} role="status">
      <IconNoticeSoon size={16} aria-hidden="true" />
      <p>
        Calendar event changed: now {weekdayShort(s.date)} {Number(s.date.slice(8, 10))}, {clock(s.minutes)} to {clock(end)}. Update the entry?
      </p>
      <div className={styles.changeActions}>
        <Button size="sm" variant="secondary" onClick={onKeep}>
          Keep
        </Button>
        <Button size="sm" variant="primary" onClick={onUpdate}>
          Update entry
        </Button>
      </div>
    </div>
  );
}

/** Why an entry cannot change: the invoice it is billed on, with Remove from invoice for owners and admins. */
function BilledNote({ slug, entryId }: { slug: string; entryId: string }) {
  const [mark, setMark] = useState<{ number: string; state: string; invoiceId: string | null; canRemove: boolean } | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let live = true;
    void entryInvoiceMarkAction(slug, entryId).then((r) => {
      if (live && r.ok) setMark(r.mark);
    });
    return () => {
      live = false;
    };
  }, [slug, entryId]);
  if (!mark || gone) return null;
  const locked = mark.state !== "draft";
  return (
    <p className={styles.billedNote} role="note">
      {locked ? "Billed on invoice " : "On draft invoice "}
      {mark.invoiceId ? <a href={`/w/${slug}/invoices/${mark.invoiceId}`}>{mark.number}</a> : mark.number}.
      {locked ? (mark.canRemove ? " Remove it from the invoice to change it." : " An owner or admin can remove it from the invoice.") : " Sending the invoice locks it."}
      {locked && mark.canRemove ? (
        <button
          type="button"
          className={styles.billedRemove}
          onClick={() => {
            void removeEntryFromInvoiceAction(slug, entryId).then((r) => {
              if (r.ok) setGone(true);
            });
          }}
        >
          Remove from invoice
        </button>
      ) : null}
    </p>
  );
}
