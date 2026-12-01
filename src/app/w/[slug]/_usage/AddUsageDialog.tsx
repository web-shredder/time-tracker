"use client";

import { useId, useMemo, useState } from "react";
import { saveUsage } from "@/server/usage/actions";
import type { UsageFormData } from "@/server/usage/form-data";
import { Button } from "@/ui/Button";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Textarea } from "@/ui/Field";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { FormError, useRun } from "../_manage/shared";
import { parseCount } from "./format";
import styles from "./usage.module.css";

type Props = {
  slug: string;
  open: boolean;
  onClose: () => void;
  data: UsageFormData;
  today: string;
  /** Preselects a project, such as the project page's own. */
  projectId?: string | null;
  onSaved?: () => void;
};

/** Add AI usage: one usage entry by hand, beside time entries. Mount it when it opens, so each opening starts fresh. */
export function AddUsageDialog({ slug, open, onClose, data, today, projectId = null, onSaved }: Props) {
  const { run, pending } = useRun();
  const modelsId = useId();
  const [project, setProject] = useState<string | null>(projectId);
  const [task, setTask] = useState("");
  const [date, setDate] = useState(today);
  const [model, setModel] = useState("");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [cached, setCached] = useState("");
  const [requests, setRequests] = useState("1");
  const [person, setPerson] = useState(data.me);
  const [agent, setAgent] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const options: ComboboxOption[] = useMemo(
    () =>
      data.projects.map((p) => ({
        value: p.id,
        label: p.name,
        group: p.clientName,
        leading: <Logo name={p.clientName} src={p.clientLogoUrl} size={16} />,
      })),
    [data.projects],
  );
  const chosen = data.projects.find((p) => p.id === project) ?? null;
  const tasks = chosen?.tasks ?? [];
  // The chosen task, or the project's first task after the project changes.
  const taskId = tasks.some((t) => t.id === task) ? task : (tasks[0]?.id ?? "");

  function save() {
    const counts = [parseCount(input), parseCount(output), parseCount(cached)];
    const req = parseCount(requests);
    if (!project) return setError("Choose a project.");
    if (!taskId) return setError("Choose a task.");
    if (counts.some((c) => c === null)) return setError("Enter token counts as whole numbers, like 12,400.");
    if (req === null || req < 1) return setError("Enter requests as a whole number from 1.");
    const [i, o, c] = counts as number[];
    if (i + o + c === 0) return setError("Enter at least one token.");
    setError(null);
    run(
      () =>
        saveUsage(slug, {
          projectId: project,
          taskId,
          entryDate: date,
          model,
          inputTokens: i,
          outputTokens: o,
          cachedInputTokens: c,
          requests: req,
          memberId: data.canPickPerson ? person || null : data.me,
          agentName: agent || null,
          note,
        }),
      {
        success: "AI usage added.",
        onError: setError,
        onOk: () => {
          setInput("");
          setOutput("");
          setCached("");
          setNote("");
          onSaved?.();
          onClose();
        },
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add AI usage"
      description="Tokens a model used on a project. The cost comes from the price list on its date."
      scroll
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={pending}>
            Add AI usage
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label="Project">
          <Combobox options={options} value={project} onChange={setProject} placeholder="Project" emptyText="No project matches." />
        </Field>
        <div className={styles.row2}>
          <Field label="Task">
            <Select value={taskId} onChange={(e) => setTask(e.target.value)} options={tasks.map((t) => ({ value: t.id, label: t.name }))} placeholder="Task" disabled={!chosen} />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
        </div>
        <Field label="Model" hint="As the price list names it, such as claude-sonnet-5.5.">
          <Input value={model} onChange={(e) => setModel(e.target.value)} list={modelsId} autoComplete="off" maxLength={200} />
        </Field>
        <datalist id={modelsId}>
          {data.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <div className={styles.row3}>
          <Field label="Tokens in">
            <Input inputMode="numeric" value={input} onChange={(e) => setInput(e.target.value)} placeholder="0" />
          </Field>
          <Field label="Tokens out">
            <Input inputMode="numeric" value={output} onChange={(e) => setOutput(e.target.value)} placeholder="0" />
          </Field>
          <Field label="Cached tokens in">
            <Input inputMode="numeric" value={cached} onChange={(e) => setCached(e.target.value)} placeholder="0" />
          </Field>
        </div>
        <div className={styles.row2}>
          <Field label="Requests">
            <Input inputMode="numeric" value={requests} onChange={(e) => setRequests(e.target.value)} />
          </Field>
          {data.canPickPerson ? (
            <Field label="Person">
              <Select value={person} onChange={(e) => setPerson(e.target.value)} options={[{ value: "", label: "Nobody" }, ...data.people.map((p) => ({ value: p.id, label: p.name }))]} />
            </Field>
          ) : null}
        </div>
        <Field label="Agent name" hint="The agent or tool that ran, such as a report script.">
          <Input value={agent} onChange={(e) => setAgent(e.target.value)} maxLength={200} />
        </Field>
        <Field label="Note">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} />
        </Field>
        <FormError error={error} />
      </div>
    </Dialog>
  );
}
