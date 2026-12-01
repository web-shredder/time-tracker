"use client";

// Groups on the project page: the project's groups under its name, the teams on the People tab,
// the task groups with a switch each on the Tasks tab, and hours by task group for one month.

import Link from "next/link";
import { useState } from "react";
import { formatHours } from "@/domain/money";
import { setProjectGroups, setProjectTeams, setTaskGroupHidden } from "@/server/groups";
import { GroupTag, GroupTags } from "@/ui/GroupTag";
import { IconButton } from "@/ui/IconButton";
import { IconAddTeam, IconClose, IconGroups, IconNext, IconPrevious } from "@/ui/icons";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { useToast } from "@/ui/Toast";
import { Tooltip } from "@/ui/Tooltip";
import { useRun } from "../../_manage/shared";
import { ChecklistPopover } from "../../_groups/Checklist";
import styles from "./groups.module.css";

type Group = { id: string; name: string; color: number; archived: boolean };
type Team = Group & { memberIds: string[] };
type TaskGroup = { id: string; name: string; kind: string; sortOrder: number };

/** The project's groups as small colored squares with names, and a control to change them. */
export function GroupsLine({
  slug,
  projectId,
  groups,
  groupIds,
  canEdit,
}: {
  slug: string;
  projectId: string;
  groups: Group[];
  groupIds: string[];
  canEdit: boolean;
}) {
  const { run, pending } = useRun();
  const [open, setOpen] = useState(0);
  const mine = groups.filter((g) => groupIds.includes(g.id));
  if (!mine.length && (!canEdit || !groups.length)) return null;
  return (
    <div className={styles.groupsLine}>
      {mine.length ? <GroupTags groups={mine} max={6} /> : <span className={styles.faint}>No project groups</span>}
      {canEdit && groups.length ? (
        <ChecklistPopover
          key={open}
          open={open > 0}
          onClose={() => setOpen(0)}
          label="Project groups"
          items={groups.filter((g) => !g.archived || groupIds.includes(g.id)).map((g) => ({ id: g.id, label: g.name, color: g.color }))}
          initial={groupIds}
          empty="No project groups yet."
          pending={pending}
          onApply={(ids) => run(() => setProjectGroups(slug, projectId, ids), { success: "Groups saved.", onOk: () => setOpen(0) })}
          anchor={
            <IconButton size="sm" label="Change project groups" icon={<IconGroups size={16} />} onClick={() => setOpen(open > 0 ? 0 : Date.now())} />
          }
        />
      ) : null}
    </div>
  );
}

/** The teams assigned to the project, each removable. */
export function TeamsOnProject({
  slug,
  projectId,
  teams,
  teamIds,
  canEdit,
}: {
  slug: string;
  projectId: string;
  teams: Team[];
  teamIds: string[];
  canEdit: boolean;
}) {
  const { run, pending } = useRun();
  const on = teams.filter((t) => teamIds.includes(t.id));
  if (!on.length) return null;
  return (
    <div className={styles.teamsBlock}>
      {on.length ? (
        <ul className={styles.teamRows} aria-label="Teams on this project">
          {on.map((t) => (
            <li key={t.id} className={styles.teamRow}>
              <GroupTag name={t.name} color={t.color} />
              <span className={styles.faint}>
                {t.memberIds.length === 1 ? "1 person" : `${t.memberIds.length} people`}
                {t.archived ? ", archived" : ""}
              </span>
              {canEdit ? (
                <IconButton
                  size="sm"
                  label={`Remove ${t.name} from this project`}
                  icon={<IconClose size={16} />}
                  disabled={pending}
                  onClick={() =>
                    run(() => setProjectTeams(slug, projectId, teamIds.filter((id) => id !== t.id)), {
                      success: `${t.name} removed. People on the project only through it were removed.`,
                    })
                  }
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "Add a team": a team's people join the project through it, and people added to the team later too. */
export function AddTeam({ slug, projectId, teams, teamIds }: { slug: string; projectId: string; teams: Team[]; teamIds: string[] }) {
  const { run, pending } = useRun();
  const [adding, setAdding] = useState("");
  const available = teams.filter((t) => !t.archived && !teamIds.includes(t.id));
  if (!teams.length) return null;
  const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);
  return (
    <span className={styles.inlineAdd}>
      <Select
        size="sm"
        aria-label="Team to add"
        value={adding}
        onChange={(e) => setAdding(e.target.value)}
        placeholder={available.length ? "Add a team" : "Every team is added"}
        options={available.map((t) => ({ value: t.id, label: `${t.name}, ${people(t.memberIds.length)}` }))}
        disabled={!available.length}
      />
      <IconButton
        size="sm"
        variant="primary"
        label="Add team"
        icon={<IconAddTeam size={16} />}
        disabled={!adding || pending}
        onClick={() => {
          const t = teams.find((x) => x.id === adding);
          if (!t) return;
          run(() => setProjectTeams(slug, projectId, [...teamIds, t.id]), {
            success: `${t.name} added. Its people can log time here.`,
            onOk: () => setAdding(""),
          });
        }}
      />
    </span>
  );
}

/** The project's tasks under their groups, with a switch per group for the task picker. */
export function TasksByGroup({
  slug,
  projectId,
  rows,
  taskName,
  taskArchived,
  taskGroups,
  taskGroupOf,
  taskOrder,
  hiddenGroupIds,
  canEdit,
  pending,
  onBillable,
  onRemove,
}: {
  slug: string;
  projectId: string;
  rows: { taskId: string; billable: boolean }[];
  taskName: (id: string) => string;
  taskArchived: (id: string) => boolean;
  taskGroups: TaskGroup[];
  taskGroupOf: Record<string, string | null>;
  taskOrder: Record<string, number>;
  hiddenGroupIds: string[];
  canEdit: boolean;
  pending: boolean;
  onBillable: (taskId: string, billable: boolean) => void;
  onRemove: (taskId: string) => void;
}) {
  const { run, pending: switching } = useRun();
  const toast = useToast();
  const [hidden, setHidden] = useState(() => new Set(hiddenGroupIds));
  const sections = [...taskGroups, { id: "", name: "No group", kind: "client_work", sortOrder: Number.MAX_SAFE_INTEGER }]
    .map((g) => ({
      group: g,
      rows: rows
        .filter((r) => (taskGroupOf[r.taskId] ?? "") === g.id)
        .sort((a, b) => (taskOrder[a.taskId] ?? 999) - (taskOrder[b.taskId] ?? 999) || taskName(a.taskId).localeCompare(taskName(b.taskId))),
    }))
    .filter((s) => s.rows.length > 0);

  return (
    <div className={styles.taskGroups}>
      {sections.map(({ group, rows: list }) => {
        const isHidden = group.id !== "" && hidden.has(group.id);
        return (
          <section key={group.id || "none"} className={styles.taskGroup} data-hidden={isHidden ? "" : undefined} aria-label={group.name}>
            <div className={styles.taskGroupHead}>
              <h3 className={styles.taskGroupName}>{group.name}</h3>
              <span className={styles.faint}>{list.length === 1 ? "1 task" : `${list.length} tasks`}</span>
              {group.id ? (
                <span className={styles.groupSwitch}>
                  <Switch
                    checked={!isHidden}
                    disabled={!canEdit || switching}
                    label={`${group.name} shown in this project's task picker`}
                    text={isHidden ? "Hidden" : "Shown"}
                    onChange={(show) => {
                      const next = new Set(hidden);
                      if (show) next.delete(group.id);
                      else next.add(group.id);
                      setHidden(next);
                      run(() => setTaskGroupHidden(slug, projectId, group.id, !show), {
                        success: show ? `${group.name} is shown in the task picker.` : `${group.name} is hidden from the task picker. Its past entries stay.`,
                        onError: (e) => {
                          setHidden(hidden);
                          toast.show({ message: e, tone: "error" });
                        },
                      });
                    }}
                  />
                </span>
              ) : null}
            </div>
            <ul className={styles.taskRows}>
              {list.map((r) => (
                <li key={r.taskId} className={styles.taskRow}>
                  <span className={styles.taskName}>{taskName(r.taskId)}</span>
                  {taskArchived(r.taskId) ? <span className={styles.faint}>Archived</span> : null}
                  <label className={styles.billable}>
                    <input
                      type="checkbox"
                      checked={r.billable}
                      disabled={!canEdit || pending}
                      onChange={(e) => onBillable(r.taskId, e.target.checked)}
                    />
                    Billable
                  </label>
                  {canEdit ? (
                    <IconButton
                      size="sm"
                      label={`Remove ${taskName(r.taskId)} from this project`}
                      icon={<IconClose size={16} />}
                      disabled={pending}
                      onClick={() => onRemove(r.taskId)}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <p className={styles.note}>A hidden group stays on the project: its entries and reports are unchanged, and a task someone used here in the last 30 days still shows under Recent.</p>
    </div>
  );
}

const SEGMENT_FILLS = ["var(--lavender-700)", "var(--lavender-600)", "var(--lavender-400)", "var(--lavender-300)", "var(--lavender-200)", "var(--lavender-100)", "var(--stone-200)"];

function monthLabel(month: string): string {
  return new Date(`${month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Hours by task group for one month: one compact bar, each segment labelled with its group and hours. */
export function TaskGroupHours({
  slug,
  projectId,
  month,
  rows,
  taskGroups,
  seesAll,
}: {
  slug: string;
  projectId: string;
  month: string;
  rows: { groupId: string | null; minutes: number }[];
  taskGroups: TaskGroup[];
  seesAll: boolean;
}) {
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  const order = new Map(taskGroups.map((g, i) => [g.id, i]));
  const name = new Map(taskGroups.map((g) => [g.id, g.name]));
  const segments = rows
    .filter((r) => r.minutes > 0)
    .sort((a, b) => (order.get(a.groupId ?? "") ?? 999) - (order.get(b.groupId ?? "") ?? 999))
    .map((r, i) => ({ ...r, name: r.groupId ? (name.get(r.groupId) ?? "Other") : "No group", fill: SEGMENT_FILLS[Math.min(i, SEGMENT_FILLS.length - 1)] }));
  const base = `/w/${slug}/projects/${projectId}`;
  return (
    <section className={styles.hours} aria-labelledby="hours-by-group">
      <div className={styles.hoursHead}>
        <h2 className={styles.hoursTitle} id="hours-by-group">
          {seesAll ? "Hours by task group" : "Your hours by task group"}, {monthLabel(month)}
        </h2>
        <span className={styles.hoursTotal}>{formatHours(total)} h</span>
        <span className={styles.monthNav}>
          <Tooltip label="Previous month">
            <Link href={`${base}?month=${shiftMonth(month, -1)}`} className={styles.monthLink} aria-label="Previous month" scroll={false}>
              <IconPrevious size={16} />
            </Link>
          </Tooltip>
          <Tooltip label="Next month">
            <Link href={`${base}?month=${shiftMonth(month, 1)}`} className={styles.monthLink} aria-label="Next month" scroll={false}>
              <IconNext size={16} />
            </Link>
          </Tooltip>
        </span>
      </div>
      {total > 0 ? (
        <>
          <div className={styles.bar} role="img" aria-label={segments.map((s) => `${s.name} ${formatHours(s.minutes)} hours`).join(", ")}>
            {segments.map((s) => (
              <span key={s.groupId ?? "none"} className={styles.segment} style={{ flexGrow: s.minutes, background: s.fill }} />
            ))}
          </div>
          <ul className={styles.segmentLabels}>
            {segments.map((s) => (
              <li key={s.groupId ?? "none"}>
                <span className={styles.segmentSquare} style={{ background: s.fill }} aria-hidden="true" />
                <span className={styles.segmentName}>{s.name}</span>
                <span className={styles.segmentFigure}>{formatHours(s.minutes)} h</span>
                <span className={styles.faint}>{Math.round((s.minutes / total) * 100)}%</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className={styles.note}>No time logged in {monthLabel(month)}.</p>
      )}
    </section>
  );
}
