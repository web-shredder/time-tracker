"use client";

import Link from "next/link";
import { useOptimistic, useState } from "react";
import { formatHours, formatMoney, moneyInputValue, parseOptionalMoney } from "@/domain/money";
import {
  addRetainerTerms,
  archiveProject,
  setProjectMembers,
  setProjectTasks,
  updateRetainerTerms,
  type ProjectType,
} from "@/server/projects";
import { setProjectRate } from "@/server/rates";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { Logo } from "@/ui/Logo";
import { IconAdd, IconArchive, IconBack, IconEdit, IconInvite, IconRemovePerson, IconRestore } from "@/ui/icons";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { Field, Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { Table, type TableColumn } from "@/ui/Table";
import { Truncate } from "@/ui/columns/Truncate";
import { Tabs } from "@/ui/Tabs";
import {
  FormError,
  ROLE_LABELS,
  TYPE_LABELS,
  formatDate,
  formatMonth,
  rolloverText,
  useRun,
} from "../../_manage/shared";
import styles from "../../_manage/manage.module.css";
import { ProjectDialog, ROLLOVER_OPTIONS } from "../ProjectDialog";
import type { Contract, ContractPerson } from "../../_contracts/ContractDialog";
import { ContractTab } from "./ContractTab";
import { BillingTab } from "./BillingTab";
import type { ProjectBillingMonth } from "@/server/billings";
import { AddTeam, GroupsLine, TaskGroupHours, TasksByGroup, TeamsOnProject } from "./ProjectGroups";
import { AsanaLinksRow, AsanaTaskHoursSection, type ProjectAsanaData } from "./ProjectAsana";
import { ProjectUsageLine, type ProjectUsage } from "./ProjectUsage";
import { BudgetSummary } from "../../_budget/BudgetSummary";
import type { ProjectReportRow } from "@/domain/reports/projects";

type Terms = { id: string; startsOn: string; monthlyMinutes: number; monthlyFeeCents: number | null; rolloverMonths: number };
type Person = { id: string; name: string; email: string; role: string; archived: boolean; avatarUrl: string | null };
type PersonRow = { memberId: string; isManager: boolean; rateCents: number | null; direct?: boolean };
type TeamOption = { id: string; name: string; color: number; archived: boolean; memberIds: string[] };
type GroupOption = { id: string; name: string; color: number; archived: boolean };
type TaskGroupOption = { id: string; name: string; kind: string; sortOrder: number };
type TaskRow = { taskId: string; billable: boolean };
type TaskOption = { id: string; name: string; billableDefault: boolean; archived: boolean };

export type ProjectData = {
  /** Billed amounts by month: owner, admin and a managing manager on client work; null otherwise. */
  billing: { months: ProjectBillingMonth[]; currentMonth: string; canEdit: boolean } | null;
  project: {
    id: string;
    name: string;
    type: ProjectType;
    clientId: string;
    openToAll: boolean;
    archived: boolean;
    budgetMinutes: number | null;
    budgetSource: "set" | "estimated" | null;
    budgetCents: number | null;
    startsOn: string | null;
    endsOn: string | null;
  };
  clients: { id: string; name: string; archived: boolean; logoUrl?: string | null }[];
  tasks: TaskRow[];
  allTasks: TaskOption[];
  people: PersonRow[];
  allPeople: Person[];
  projectRateCents: number | null;
  terms: Terms[];
  contracts: Contract[];
  contractPeople: ContractPerson[];
  /** Today in the workspace's time zone. */
  today: string;
  /** The project's row of the Projects report: fixed fee and hourly, for owner, admin and its managers. */
  budget: ProjectReportRow | null;
  teams: TeamOption[];
  /** Teams assigned to the project. */
  teamIds: string[];
  projectGroups: GroupOption[];
  /** The project's groups. */
  groupIds: string[];
  taskGroups: TaskGroupOption[];
  /** Task id to its group id. */
  taskGroupOf: Record<string, string | null>;
  /** Task id to its order inside its group. */
  taskOrder: Record<string, number>;
  hiddenGroupIds: string[];
  /** First day of the month the hours by task group cover. */
  month: string;
  monthByGroup: { groupId: string | null; minutes: number }[];
  /** The hours count every person's entries; false when they count only the caller's own. */
  seesAllEntries: boolean;
  /** Linked Asana projects and hours by Asana task for the month. */
  asana: ProjectAsanaData;
};

export function ProjectScreen({
  slug,
  data,
  canEdit,
  canSetManager,
  seesMoney,
  showContract,
  initialTab,
  usage,
  seesCost = false,
}: {
  slug: string;
  data: ProjectData;
  /** Owner only: margin in the budget block. */
  seesCost?: boolean;
  canEdit: boolean;
  canSetManager: boolean;
  seesMoney: boolean;
  /** Owner, admin or a managing manager, on a billable project. */
  showContract: boolean;
  initialTab?: string;
  /** AI usage on the project in the month shown. */
  usage?: ProjectUsage | null;
}) {
  const { project } = data;
  const showTerms = seesMoney && project.type === "retainer";
  const allowed = [...(showTerms ? ["terms"] : []), ...(showContract ? ["contract"] : []), ...(data.billing ? ["billing"] : []), "tasks", "people"];
  const [tab, setTab] = useState(initialTab && allowed.includes(initialTab) ? initialTab : showTerms ? "terms" : "tasks");
  const [editing, setEditing] = useState(false);
  const [editKey, setEditKey] = useState(0);
  const { run, pending } = useRun();
  const client = data.clients.find((c) => c.id === project.clientId);

  const dates =
    project.startsOn || project.endsOn
      ? `${project.startsOn ? formatDate(project.startsOn) : "No start"} to ${project.endsOn ? formatDate(project.endsOn) : "no end"}`
      : null;
  const current = currentOf(data.terms);

  const tabs = [
    ...(showTerms ? [{ value: "terms", label: "Terms", count: data.terms.length }] : []),
    ...(showContract ? [{ value: "contract", label: "Contract" }] : []),
    ...(data.billing ? [{ value: "billing", label: "Billing", count: data.billing.months.filter((x) => x.cents !== null).length }] : []),
    { value: "tasks", label: "Tasks", count: data.tasks.length },
    { value: "people", label: "People", count: data.people.length },
  ];

  return (
    <div className={`${styles.page} ${styles.narrow}`}>
      <Link href={`/w/${slug}/projects`} className={styles.back}>
        <IconBack />
        Projects
      </Link>

      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>{project.name}</h1>
          <p className={`${styles.subtitle} ${styles.subtitleWithMark}`}>
            {client ? <Logo name={client.name} src={client.logoUrl} size={16} /> : null}
            <span>
              {client?.name ?? "Unknown client"}, {TYPE_LABELS[project.type].toLowerCase()}
              {project.archived ? ", archived" : ""}
            </span>
          </p>
          <GroupsLine slug={slug} projectId={project.id} groups={data.projectGroups} groupIds={data.groupIds} canEdit={canEdit} />
        </div>
        {canEdit ? (
          <div className={styles.actions}>
            <IconButton
              variant="secondary"
              label="Edit project"
              icon={<IconEdit />}
              onClick={() => {
                setEditKey((k) => k + 1);
                setEditing(true);
              }}
            />
            <IconButton
              variant="secondary"
              label={project.archived ? "Restore project" : "Archive project"}
              icon={project.archived ? <IconRestore /> : <IconArchive />}
              disabled={pending}
              onClick={() =>
                run(() => archiveProject(slug, project.id, !project.archived), {
                  success: project.archived ? "Project restored." : "Project archived.",
                })
              }
            />
          </div>
        ) : null}
      </div>

      {data.budget ? <BudgetSummary slug={slug} row={data.budget} canEdit={canEdit} seesCost={seesCost} /> : null}

      <dl className={styles.details}>
        <Detail label="Who can log time">{project.openToAll ? "Everyone in the workspace" : "Assigned people"}</Detail>
        {showTerms ? (
          <Detail label="This month">
            {current ? (
              <>
                {formatHours(current.monthlyMinutes)} h
                {current.monthlyFeeCents !== null ? <span className={styles.muted}> for {formatMoney(current.monthlyFeeCents)}</span> : null}
              </>
            ) : (
              <span className={styles.faint}>No terms</span>
            )}
          </Detail>
        ) : null}
        {!data.budget && (project.type === "fixed_fee" || project.type === "hourly") ? (
          <Detail label="Dates">{dates ?? <span className={styles.faint}>None</span>}</Detail>
        ) : null}
        {seesMoney ? (
          <Detail label="Project rate">
            {data.projectRateCents !== null ? formatMoney(data.projectRateCents) : <span className={styles.faint}>Each person&apos;s rate</span>}
          </Detail>
        ) : null}
        <AsanaLinksRow slug={slug} projectId={project.id} data={data.asana} />
      </dl>

      <TaskGroupHours
        slug={slug}
        projectId={project.id}
        month={data.month}
        rows={data.monthByGroup}
        taskGroups={data.taskGroups}
        seesAll={data.seesAllEntries}
      />
      {usage ? (
        <ProjectUsageLine
          slug={slug}
          projectId={project.id}
          monthLabel={new Date(`${data.month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" })}
          usage={usage}
        />
      ) : null}
      <AsanaTaskHoursSection
        monthLabel={new Date(`${data.month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" })}
        rows={data.asana.hours}
        hasEstimates={data.asana.hasEstimates}
        seesAll={data.seesAllEntries}
        entriesHref={(gid) => asanaEntriesHref(slug, project.id, data.month, gid)}
      />

      <Tabs aria-label="Project sections" value={tab} onChange={setTab} items={tabs}>
        {tab === "terms" ? (
          <TermsTab slug={slug} projectId={project.id} terms={data.terms} canEdit={canEdit} />
        ) : tab === "contract" ? (
          <ContractTab slug={slug} projectId={project.id} contracts={data.contracts} people={data.contractPeople} today={data.today} />
        ) : tab === "billing" && data.billing ? (
          <BillingTab
            slug={slug}
            projectId={project.id}
            isRetainer={project.type === "retainer"}
            months={data.billing.months}
            currentMonth={data.billing.currentMonth}
            canEdit={data.billing.canEdit}
          />
        ) : tab === "tasks" ? (
          <TasksTab slug={slug} projectId={project.id} rows={data.tasks} options={data.allTasks} canEdit={canEdit} data={data} />
        ) : (
          <PeopleTab
            slug={slug}
            data={data}
            projectId={project.id}
            rows={data.people}
            people={data.allPeople}
            projectRateCents={data.projectRateCents}
            canEdit={canEdit}
            canSetManager={canSetManager}
            seesMoney={seesMoney}
          />
        )}
      </Tabs>

      {canEdit ? (
        <ProjectDialog
          key={editKey}
          slug={slug}
          open={editing}
          onClose={() => setEditing(false)}
          clients={data.clients}
          project={project}
          canChangeType={canSetManager}
        />
      ) : null}
    </div>
  );
}

/** The Time report's entries for one Asana task on this project in the month. */
function asanaEntriesHref(slug: string, projectId: string, month: string, gid: string): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const params = new URLSearchParams({ from: month, to: last, project: projectId, view: "entries", asana: gid });
  return `/w/${slug}/reports/time?${params.toString()}`;
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.detail}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function currentOf(terms: Terms[]): Terms | null {
  if (!terms.length) return null;
  const d = new Date();
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
  return terms.filter((t) => t.startsOn <= month).at(-1) ?? terms[0];
}

/* Tasks */

function TasksTab({
  slug,
  projectId,
  rows: serverRows,
  options,
  canEdit,
  data,
}: {
  slug: string;
  projectId: string;
  rows: TaskRow[];
  options: TaskOption[];
  canEdit: boolean;
  data: ProjectData;
}) {
  const { run, pending } = useRun();
  const [adding, setAdding] = useState("");
  const [rows, setRows] = useOptimistic(serverRows);
  const byId = new Map(options.map((t) => [t.id, t]));
  const sorted = [...rows].sort((a, b) => (byId.get(a.taskId)?.name ?? "").localeCompare(byId.get(b.taskId)?.name ?? ""));
  const available = options.filter((t) => !t.archived && !rows.some((r) => r.taskId === t.id));

  const save = (next: TaskRow[], success: string) =>
    run(() => setProjectTasks(slug, projectId, next), { success, optimistic: () => setRows(next) });

  return (
    <div className={styles.stack}>
      {sorted.length ? (
        <TasksByGroup
          slug={slug}
          projectId={projectId}
          rows={sorted}
          taskName={(id) => byId.get(id)?.name ?? "Unknown task"}
          taskArchived={(id) => byId.get(id)?.archived ?? false}
          taskGroups={data.taskGroups}
          taskGroupOf={data.taskGroupOf}
          taskOrder={data.taskOrder}
          hiddenGroupIds={data.hiddenGroupIds}
          canEdit={canEdit}
          pending={pending}
          onBillable={(taskId, billable) => save(rows.map((x) => (x.taskId === taskId ? { ...x, billable } : x)), "Task saved.")}
          onRemove={(taskId) => save(rows.filter((x) => x.taskId !== taskId), "Task removed.")}
        />
      ) : (
        <EmptyState title="No tasks" description="Add a task so people can log time to this project." />
      )}
      {canEdit ? (
        <div className={styles.addRow}>
          <Select
            size="sm"
            aria-label="Task to add"
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            placeholder={available.length ? "Choose a task" : "Every task is added"}
            options={available.map((t) => ({ value: t.id, label: t.name }))}
            disabled={!available.length}
          />
          <IconButton
            size="sm"
            variant="primary"
            label="Add task"
            icon={<IconAdd size={16} />}
            disabled={!adding || pending}
            onClick={() => {
              const t = byId.get(adding);
              if (!t) return;
              save([...rows, { taskId: t.id, billable: t.billableDefault }], `Added ${t.name}.`);
              setAdding("");
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

/* People */

function PeopleTab({
  slug,
  data,
  projectId,
  rows: serverRows,
  people,
  projectRateCents,
  canEdit,
  canSetManager,
  seesMoney,
}: {
  slug: string;
  data: ProjectData;
  projectId: string;
  rows: PersonRow[];
  people: Person[];
  projectRateCents: number | null;
  canEdit: boolean;
  canSetManager: boolean;
  seesMoney: boolean;
}) {
  const { run, pending } = useRun();
  const [adding, setAdding] = useState("");
  const [rows, setRows] = useOptimistic(serverRows);
  const [projectRate, setProjectRateText] = useState(moneyInputValue(projectRateCents));
  const [rateError, setRateError] = useState<string | null>(null);
  const byId = new Map(people.map((p) => [p.id, p]));
  const sorted = [...rows].sort((a, b) => (byId.get(a.memberId)?.name ?? "").localeCompare(byId.get(b.memberId)?.name ?? ""));
  const available = people.filter((p) => !p.archived && !rows.some((r) => r.memberId === p.id));
  const editRates = canEdit && seesMoney;
  const projectTeams = data.teams.filter((t) => data.teamIds.includes(t.id));
  const teamsOf = (memberId: string) => projectTeams.filter((t) => !t.archived && t.memberIds.includes(memberId)).map((t) => t.name);

  const save = (next: PersonRow[], success: string) =>
    run(() => setProjectMembers(slug, projectId, next), { success, optimistic: () => setRows(next) });

  function saveRate(r: PersonRow, text: string) {
    const parsed = parseOptionalMoney(text);
    if (!parsed.ok) {
      run(async () => ({ ok: false as const, error: parsed.error }));
      return;
    }
    if (parsed.value === r.rateCents) return;
    save(
      rows.map((x) => (x.memberId === r.memberId ? { ...x, rateCents: parsed.value } : x)),
      "Rate saved.",
    );
  }

  const columns: TableColumn<PersonRow>[] = [
    {
      key: "name",
      header: "Person",
      render: (r) => {
        const p = byId.get(r.memberId);
        return (
          <span className={styles.nameCell}>
            <Avatar name={p?.name ?? "?"} src={p?.avatarUrl ?? null} size={20} />
            <Truncate text={p?.name ?? "Unknown person"} />
            {p?.archived ? <span className={styles.tag}>Archived</span> : null}
            {teamsOf(r.memberId).length ? <span className={styles.faint} style={{ fontSize: "var(--text-xs)" }}>{teamsOf(r.memberId).join(", ")}</span> : null}
          </span>
        );
      },
    },
    {
      key: "role",
      header: "Role",
      width: "96px",
      hideOnMobile: true,
      render: (r) => <span className={styles.muted}>{ROLE_LABELS[byId.get(r.memberId)?.role ?? ""] ?? ""}</span>,
    },
    {
      key: "manager",
      header: "Manager",
      width: "88px",
      render: (r) => (
        <input
          type="checkbox"
          className={styles.checkbox}
          aria-label={`${byId.get(r.memberId)?.name ?? "Person"} manages this project`}
          checked={r.isManager}
          disabled={!canSetManager || pending}
          title={canSetManager ? undefined : "Only an owner or admin can change this."}
          onChange={(e) =>
            save(
              rows.map((x) => (x.memberId === r.memberId ? { ...x, isManager: e.target.checked } : x)),
              e.target.checked ? "Manager added." : "Manager removed.",
            )
          }
        />
      ),
    },
    ...(seesMoney
      ? [
          {
            key: "rate",
            header: "Rate on this project",
            width: "168px",
            numeric: true,
            hideOnMobile: true,
            render: (r: PersonRow) =>
              editRates ? (
                <Input
                  key={`${r.memberId}-${r.rateCents}`}
                  className={styles.cellInput}
                  aria-label={`${byId.get(r.memberId)?.name ?? "Person"} rate on this project`}
                  defaultValue={moneyInputValue(r.rateCents)}
                  placeholder={projectRateCents !== null ? formatMoney(projectRateCents) : "Default"}
                  inputMode="decimal"
                  disabled={pending}
                  onBlur={(e) => saveRate(r, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  }}
                />
              ) : r.rateCents !== null ? (
                formatMoney(r.rateCents)
              ) : (
                <span className={styles.faint}>Default</span>
              ),
          },
        ]
      : []),
    ...(canEdit
      ? [
          {
            key: "actions",
            header: <span className="visually-hidden">Actions</span>,
            label: "Actions",
            fixed: true,
            width: "64px",
            render: (r: PersonRow) => (
              <div className={styles.rowActions}>
                <IconButton
                  size="sm"
                  label={
                    r.direct === false
                      ? `${byId.get(r.memberId)?.name ?? "This person"} is on this project through ${teamsOf(r.memberId).join(" and ") || "a team"}. Remove the team or take them off it.`
                      : `Remove ${byId.get(r.memberId)?.name ?? "person"} from this project`
                  }
                  icon={<IconRemovePerson size={16} />}
                  disabled={pending || (r.isManager && !canSetManager) || r.direct === false}
                  onClick={() => save(rows.filter((x) => x.memberId !== r.memberId), "Person removed.")}
                />
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className={styles.stack}>
      {editRates ? (
        <form
          className={styles.rateForm}
          onSubmit={(e) => {
            e.preventDefault();
            setRateError(null);
            const parsed = parseOptionalMoney(projectRate);
            if (!parsed.ok) {
              setRateError(parsed.error);
              return;
            }
            run(() => setProjectRate(slug, projectId, parsed.value), {
              success: parsed.value === null ? "Project rate cleared." : "Project rate saved.",
              onError: setRateError,
            });
          }}
        >
          <Field
            label="Project rate"
            error={rateError ?? undefined}
            hint="One billable rate for everyone on this project. Leave it empty to use each person's own rate."
          >
            <Input value={projectRate} onChange={(e) => setProjectRateText(e.target.value)} inputMode="decimal" placeholder="$0.00" />
          </Field>
          <Button type="submit" disabled={pending}>
            Save rate
          </Button>
        </form>
      ) : null}

      {sorted.length ? (
        <Table tableKey="project.people" caption="People on this project" columns={columns} rows={sorted} rowKey={(r) => r.memberId} />
      ) : (
        <EmptyState
          title="No people assigned"
          description="Assign people or a team so they can log time here, or make the project open to everyone."
        />
      )}
      <TeamsOnProject slug={slug} projectId={projectId} teams={data.teams} teamIds={data.teamIds} canEdit={canEdit} />
      {canEdit ? (
        <div className={styles.addRow}>
          <Select
            size="sm"
            aria-label="Person to assign"
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            placeholder={available.length ? "Choose a person" : "Everyone is assigned"}
            options={available.map((p) => ({ value: p.id, label: p.name }))}
            disabled={!available.length}
          />
          <IconButton
            size="sm"
            variant="primary"
            label="Assign person"
            icon={<IconInvite size={16} />}
            disabled={!adding || pending}
            onClick={() => {
              const p = byId.get(adding);
              if (!p) return;
              save([...rows, { memberId: p.id, isManager: false, rateCents: null }], `Assigned ${p.name}.`);
              setAdding("");
            }}
          />
          <AddTeam slug={slug} projectId={projectId} teams={data.teams} teamIds={data.teamIds} />
        </div>
      ) : null}
    </div>
  );
}

/* Terms */

function TermsTab({ slug, projectId, terms, canEdit }: { slug: string; projectId: string; terms: Terms[]; canEdit: boolean }) {
  const [dialog, setDialog] = useState<{ mode: "add" | "edit"; key: number } | null>(null);
  const sorted = [...terms].sort((a, b) => b.startsOn.localeCompare(a.startsOn));
  const current = currentOf(terms);
  const latest = sorted[0] ?? null;

  const columns: TableColumn<Terms>[] = [
    {
      key: "start",
      header: "Starts",
      render: (t) => (
        <span className={styles.nameCell}>
          <span className={styles.nameText}>{formatMonth(t.startsOn, true)}</span>
          {current?.id === t.id ? <span className={`${styles.tag} ${styles.tagAccent} ${styles.hideOnPhone}`}>Current</span> : null}
        </span>
      ),
    },
    { key: "hours", header: "Monthly hours", width: "120px", numeric: true, render: (t) => formatHours(t.monthlyMinutes) },
    {
      key: "fee",
      header: "Monthly fee",
      width: "120px",
      numeric: true,
      render: (t) => (t.monthlyFeeCents !== null ? formatMoney(t.monthlyFeeCents) : null),
    },
    { key: "rollover", header: "Rollover", width: "112px", hideOnMobile: true, render: (t) => (t.rolloverMonths ? rolloverText(t.rolloverMonths) : null) },
    ...(canEdit && terms.length === 1
      ? [
          {
            key: "actions",
            header: <span className="visually-hidden">Actions</span>,
            label: "Actions",
            fixed: true,
            width: "64px",
            render: () => (
              <div className={styles.rowActions}>
                <IconButton size="sm" label="Edit terms" icon={<IconEdit size={16} />} onClick={() => setDialog({ mode: "edit", key: Date.now() })} />
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <p className={styles.note}>
          Changing the terms adds a row from a start month. Earlier months keep the terms that applied to them.
        </p>
        {canEdit ? (
          <Button size="sm" onClick={() => setDialog({ mode: "add", key: Date.now() })}>
            {terms.length ? "Change terms" : "Add terms"}
          </Button>
        ) : null}
      </div>
      {sorted.length ? (
        <Table tableKey="project.terms" caption="Retainer terms" columns={columns} rows={sorted} rowKey={(t) => t.id} />
      ) : (
        <EmptyState title="No terms" description="Add the monthly hours and fee the retainer starts with." />
      )}
      {dialog ? (
        <TermsDialog
          key={dialog.key}
          slug={slug}
          projectId={projectId}
          mode={dialog.mode}
          base={dialog.mode === "edit" ? sorted[0] : latest}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

function nextMonth(after: string | null): string {
  const d = new Date();
  let y = d.getFullYear();
  let m = d.getMonth() + 2; // next calendar month, 1-based
  if (after) {
    const [ay, am] = after.split("-").map(Number);
    if (ay * 12 + am >= y * 12 + m) {
      y = ay;
      m = am + 1;
    }
  }
  if (m > 12) {
    y += Math.floor((m - 1) / 12);
    m = ((m - 1) % 12) + 1;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}

function TermsDialog({
  slug,
  projectId,
  mode,
  base,
  onClose,
}: {
  slug: string;
  projectId: string;
  mode: "add" | "edit";
  base: Terms | null;
  onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [startMonth, setStartMonth] = useState(mode === "edit" && base ? base.startsOn.slice(0, 7) : nextMonth(base?.startsOn ?? null));
  const [hours, setHours] = useState(base ? formatHours(base.monthlyMinutes).replace(/,/g, "") : "");
  const [fee, setFee] = useState(moneyInputValue(base?.monthlyFeeCents));
  const [rollover, setRollover] = useState(String(base?.rolloverMonths ?? 0));
  const [error, setError] = useState<string | null>(null);

  function save() {
    setError(null);
    const input = { startMonth, monthlyHours: hours, monthlyFee: fee, rolloverMonths: Number(rollover) };
    run(() => (mode === "edit" && base ? updateRetainerTerms(slug, base.id, input) : addRetainerTerms(slug, projectId, input)), {
      success: mode === "edit" ? "Terms saved." : "Terms changed.",
      onOk: onClose,
      onError: setError,
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={mode === "edit" ? "Edit terms" : base ? "Change terms" : "Add terms"}
      description={
        mode === "add" && base
          ? `The new terms apply from their start month. Months before it keep ${formatHours(base.monthlyMinutes)} hours.`
          : undefined
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="terms-form" loading={pending}>
            {mode === "edit" ? "Save terms" : base ? "Change terms" : "Add terms"}
          </Button>
        </>
      }
    >
      <form
        id="terms-form"
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field label="Start month">
          <Input type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} data-autofocus />
        </Field>
        <div className={styles.formRow}>
          <Field label="Monthly hours">
            <Input value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" placeholder="20" />
          </Field>
          <Field label="Monthly fee" hint="Optional.">
            <Input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="decimal" placeholder="$0.00" />
          </Field>
        </div>
        <Field label="Rollover" hint="Unused hours added to the next 1 to 3 months.">
          <Select value={rollover} onChange={(e) => setRollover(e.target.value)} options={ROLLOVER_OPTIONS} />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
