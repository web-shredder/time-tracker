"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatHours, moneyInputValue } from "@/domain/money";
import { changeProjectType, createProject, updateProject, type BudgetKind, type ProjectType } from "@/server/projects";
import { CLIENT_WORK_TYPES } from "@/domain/projects/type-change";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { Check, FormError, TYPE_LABELS, useRun } from "../_manage/shared";
import styles from "../_manage/manage.module.css";
import { setProjectGroups, setProjectTeams } from "@/server/groups";
import { InlineChecks } from "../_groups/Checklist";

type GroupChoice = { all: { id: string; name: string; color: number; archived: boolean }[]; ids: string[] };

export type ProjectFormValues = {
  id: string;
  clientId: string;
  name: string;
  type: ProjectType;
  openToAll: boolean;
  budgetMinutes: number | null;
  budgetCents: number | null;
  startsOn: string | null;
  endsOn: string | null;
};

export const ROLLOVER_OPTIONS = [
  { value: "0", label: "None" },
  { value: "1", label: "1 month" },
  { value: "2", label: "2 months" },
  { value: "3", label: "3 months" },
];

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * New project, or Edit details of an existing one. An owner or admin can change an existing
 * project's type between retainer, fixed fee and hourly (changeProjectType).
 */
export function ProjectDialog({
  slug,
  open,
  onClose,
  clients,
  project,
  defaultClientId,
  groups,
  teams,
  canChangeType = false,
}: {
  slug: string;
  open: boolean;
  onClose: () => void;
  clients: { id: string; name: string; archived: boolean }[];
  project?: ProjectFormValues;
  defaultClientId?: string;
  /** The project's groups and the workspace's groups, when editing. */
  groups?: GroupChoice;
  /** Owner and admin: the Type field stays when editing a retainer, fixed-fee or hourly project. */
  canChangeType?: boolean;
  /** The project's teams and the workspace's teams, when editing. */
  teams?: GroupChoice;
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const editing = Boolean(project);
  const [clientId, setClientId] = useState(project?.clientId ?? defaultClientId ?? "");
  const [name, setName] = useState(project?.name ?? "");
  const [type, setType] = useState<ProjectType>(project?.type ?? "retainer");
  const [openToAll, setOpenToAll] = useState(project?.openToAll ?? false);
  const [budgetKind, setBudgetKind] = useState<BudgetKind>(
    project?.budgetMinutes != null ? "hours" : project?.budgetCents != null ? "dollars" : "none",
  );
  const [budget, setBudget] = useState(
    project?.budgetMinutes != null
      ? formatHours(project.budgetMinutes)
      : project?.budgetCents != null
        ? moneyInputValue(project.budgetCents)
        : "",
  );
  const [startsOn, setStartsOn] = useState(project?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(project?.endsOn ?? "");
  const [monthlyHours, setMonthlyHours] = useState("");
  const [monthlyFee, setMonthlyFee] = useState("");
  const [startMonth, setStartMonth] = useState(thisMonth());
  const [rollover, setRollover] = useState("0");
  const [error, setError] = useState<string | null>(null);
  const [groupIds, setGroupIds] = useState(groups?.ids ?? []);
  const [teamIds, setTeamIds] = useState(teams?.ids ?? []);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

  const clientOptions = clients
    .filter((c) => !c.archived || c.id === project?.clientId)
    .map((c) => ({ value: c.id, label: c.name }));
  const dated = type === "fixed_fee" || type === "hourly";
  const typeChangeable = canChangeType && project !== undefined && (CLIENT_WORK_TYPES as readonly string[]).includes(project.type);

  function save() {
    setError(null);
    const base = { clientId, name, openToAll, budgetKind, budget, startsOn, endsOn };
    if (project) {
      run(
        async () => {
          if (type !== project.type) {
            const t = await changeProjectType(slug, project.id, type);
            if (!t.ok) return t;
          }
          const r = await updateProject(slug, project.id, base);
          if (!r.ok) return r;
          if (groups && !same(groupIds, groups.ids)) {
            const g = await setProjectGroups(slug, project.id, groupIds);
            if (!g.ok) return g;
          }
          if (teams && !same(teamIds, teams.ids)) {
            const t = await setProjectTeams(slug, project.id, teamIds);
            if (!t.ok) return t;
          }
          return r;
        },
        { success: "Project saved.", onOk: onClose, onError: setError },
      );
      return;
    }
    run(
      () =>
        createProject(slug, {
          ...base,
          type,
          terms: type === "retainer" ? { startMonth, monthlyHours, monthlyFee, rolloverMonths: Number(rollover) } : undefined,
        }),
      {
        success: `Created ${name.trim()}.`,
        onOk: (r) => {
          onClose();
          router.push(`/w/${slug}/projects/${r.id}`);
        },
        onError: setError,
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={editing ? "Edit project" : "New project"}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="project-form" loading={pending}>
            {editing ? "Save project" : "Create project"}
          </Button>
        </>
      }
    >
      <form
        id="project-form"
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field label="Client">
          <Select
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Choose a client"
            options={clientOptions}
          />
        </Field>
        <Field label="Project name">
          <Input value={name} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
        </Field>
        {!editing ? (
          <Field label="Type">
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as ProjectType)}
              options={Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }))}
            />
          </Field>
        ) : typeChangeable ? (
          <Field
            label="Type"
            hint={
              type === project?.type
                ? undefined
                : type === "retainer"
                  ? "Add its monthly hours and fee on the Terms tab after saving."
                  : project?.type === "retainer"
                    ? "Its retainer terms stay on record but no longer count."
                    : undefined
            }
          >
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as ProjectType)}
              options={CLIENT_WORK_TYPES.map((value) => ({ value, label: TYPE_LABELS[value] }))}
            />
          </Field>
        ) : null}

        {type === "retainer" && !editing ? (
          <>
            <div className={styles.formRow}>
              <Field label="Monthly hours">
                <Input value={monthlyHours} onChange={(e) => setMonthlyHours(e.target.value)} inputMode="decimal" placeholder="20" />
              </Field>
              <Field label="Monthly fee" hint="Optional.">
                <Input value={monthlyFee} onChange={(e) => setMonthlyFee(e.target.value)} inputMode="decimal" placeholder="$0.00" />
              </Field>
            </div>
            <div className={styles.formRow}>
              <Field label="Start month">
                <Input type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} />
              </Field>
              <Field label="Rollover" hint="Unused hours added to later months.">
                <Select value={rollover} onChange={(e) => setRollover(e.target.value)} options={ROLLOVER_OPTIONS} />
              </Field>
            </div>
          </>
        ) : null}

        {dated ? (
          <>
            <div className={styles.formRow}>
              <Field label="Budget">
                <Select
                  value={budgetKind}
                  onChange={(e) => setBudgetKind(e.target.value as BudgetKind)}
                  options={[
                    { value: "none", label: "No budget" },
                    { value: "hours", label: "Total hours" },
                    { value: "dollars", label: "Total dollars" },
                  ]}
                />
              </Field>
              <Field label={budgetKind === "dollars" ? "Budget in dollars" : "Budget in hours"}>
                <Input
                  value={budgetKind === "none" ? "" : budget}
                  onChange={(e) => setBudget(e.target.value)}
                  disabled={budgetKind === "none"}
                  inputMode="decimal"
                  placeholder={budgetKind === "dollars" ? "$12,000.00" : budgetKind === "hours" ? "120" : ""}
                />
              </Field>
            </div>
            <div className={styles.formRow}>
              <Field label="Start date" hint="Optional.">
                <Input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
              </Field>
              <Field label="End date" hint="Optional.">
                <Input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            </div>
          </>
        ) : null}

        {editing && groups && groups.all.length ? (
          <Field label="Project groups">
            <InlineChecks
              label="Project groups"
              items={groups.all.filter((g) => !g.archived || groupIds.includes(g.id)).map((g) => ({ id: g.id, label: g.name, color: g.color }))}
              chosen={groupIds}
              onChange={setGroupIds}
            />
          </Field>
        ) : null}
        {editing && teams && teams.all.length ? (
          <Field label="Teams" hint="Each team's people can log time here, and people added to the team later too.">
            <InlineChecks
              label="Teams"
              items={teams.all.filter((t) => !t.archived || teamIds.includes(t.id)).map((t) => ({ id: t.id, label: t.name, color: t.color }))}
              chosen={teamIds}
              onChange={setTeamIds}
            />
          </Field>
        ) : null}

        <Check
          label="Open to the whole workspace"
          hint="Anyone in the workspace can log time here, not only the people assigned."
          checked={openToAll}
          onChange={setOpenToAll}
        />
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
