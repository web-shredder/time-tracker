"use client";

// "Project groups" from the Projects screen toolbar (owners and admins): the workspace's project
// groups in order, each with its color, name and project count. A group can be renamed,
// recolored, moved up or down, archived or restored, and filled with several projects at once.

import { useState } from "react";
import {
  addProjectsToGroup,
  archiveProjectGroup,
  createProjectGroup,
  reorderProjectGroups,
  updateProjectGroup,
} from "@/server/groups";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { ColorSquare } from "@/ui/GroupTag";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconArchive, IconEdit, IconMoveDown, IconMoveUp, IconRestore } from "@/ui/icons";
import { Tooltip } from "@/ui/Tooltip";
import { FormError, useRun } from "../_manage/shared";
import { ColorChoice, CheckList, nextColor } from "../_groups/Checklist";
import styles from "../_groups/groups.module.css";

export type ProjectGroupRow = { id: string; name: string; color: number; archived: boolean; sortOrder: number; projectIds: string[] };

type ProjectChoice = { id: string; name: string; clientName: string };

export function ProjectGroupsDialog({
  slug,
  groups,
  projects,
  onClose,
  onShow,
}: {
  slug: string;
  groups: ProjectGroupRow[];
  projects: ProjectChoice[];
  onClose: () => void;
  /** Shows the Projects screen filtered by the group. */
  onShow: (groupId: string) => void;
}) {
  const { run, pending } = useRun();
  const [mode, setMode] = useState<{ kind: "list" } | { kind: "edit"; group: ProjectGroupRow | null } | { kind: "fill"; group: ProjectGroupRow }>({
    kind: "list",
  });
  const active = groups.filter((g) => !g.archived);
  const archived = groups.filter((g) => g.archived);

  if (mode.kind === "edit") {
    return (
      <GroupForm
        slug={slug}
        group={mode.group}
        defaultColor={nextColor(groups.map((g) => g.color))}
        onDone={() => setMode({ kind: "list" })}
        onClose={onClose}
      />
    );
  }
  if (mode.kind === "fill") {
    return <FillGroup slug={slug} group={mode.group} projects={projects} onDone={() => setMode({ kind: "list" })} onClose={onClose} />;
  }

  const move = (index: number, by: -1 | 1) => {
    const ids = active.map((g) => g.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + by, 0, id);
    run(() => reorderProjectGroups(slug, ids), { success: "Order saved." });
  };

  const row = (g: ProjectGroupRow, index: number | null) => (
    <li key={g.id} className={styles.row}>
      <ColorSquare color={g.color} size={12} />
      <Tooltip label={`Show projects in ${g.name}`}>
        <button type="button" className={styles.nameButton} onClick={() => onShow(g.id)}>
          {g.name}
        </button>
      </Tooltip>
      <span className={styles.rowMeta}>{g.projectIds.length === 1 ? "1 project" : `${g.projectIds.length} projects`}</span>
      <span className={styles.rowEnd}>
        {index !== null ? (
          <>
            <IconButton size="sm" label={`Move ${g.name} up`} icon={<IconMoveUp size={16} />} disabled={pending || index === 0} onClick={() => move(index, -1)} />
            <IconButton
              size="sm"
              label={`Move ${g.name} down`}
              icon={<IconMoveDown size={16} />}
              disabled={pending || index === active.length - 1}
              onClick={() => move(index, 1)}
            />
          </>
        ) : null}
        {!g.archived ? <IconButton size="sm" label={`Add projects to ${g.name}`} icon={<IconAdd size={16} />} onClick={() => setMode({ kind: "fill", group: g })} /> : null}
        <IconButton size="sm" label={`Edit ${g.name}`} icon={<IconEdit size={16} />} onClick={() => setMode({ kind: "edit", group: g })} />
        <IconButton
          size="sm"
          label={g.archived ? `Restore ${g.name}` : `Archive ${g.name}`}
          icon={g.archived ? <IconRestore size={16} /> : <IconArchive size={16} />}
          disabled={pending}
          onClick={() => run(() => archiveProjectGroup(slug, g.id, !g.archived), { success: g.archived ? "Group restored." : "Group archived." })}
        />
      </span>
    </li>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      title="Project groups"
      description="Groups label projects beyond their client, such as a service line. A project can be in several. They filter lists and reports and change no one's access."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" icon={<IconAdd />} onClick={() => setMode({ kind: "edit", group: null })}>
            New group
          </Button>
        </>
      }
    >
      {groups.length ? (
        <div className={styles.panelSection}>
          <ul className={styles.rows} aria-label="Project groups">
            {active.map((g, i) => row(g, i))}
          </ul>
          {archived.length ? (
            <>
              <h3 className={styles.sectionTitle}>Archived</h3>
              <ul className={styles.rows} aria-label="Archived project groups">
                {archived.map((g) => row(g, null))}
              </ul>
            </>
          ) : null}
        </div>
      ) : (
        <p className={styles.note}>No project groups yet.</p>
      )}
    </Dialog>
  );
}

function GroupForm({
  slug,
  group,
  defaultColor,
  onDone,
  onClose,
}: {
  slug: string;
  group: ProjectGroupRow | null;
  defaultColor: number;
  onDone: () => void;
  onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [name, setName] = useState(group?.name ?? "");
  const [color, setColor] = useState(group?.color ?? defaultColor);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onClose={onClose}
      width="sm"
      title={group ? "Edit project group" : "New project group"}
      footer={
        <>
          <Button variant="quiet" onClick={onDone}>
            Back
          </Button>
          <Button variant="primary" type="submit" form="project-group-form" loading={pending}>
            {group ? "Save group" : "Create group"}
          </Button>
        </>
      }
    >
      <form
        id="project-group-form"
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          run(() => (group ? updateProjectGroup(slug, group.id, { name, color }) : createProjectGroup(slug, { name, color })), {
            success: group ? "Group saved." : `${name.trim()} created.`,
            onError: setError,
            onOk: onDone,
          });
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Websites" autoFocus />
        </Field>
        <Field label="Color">
          <ColorChoice value={color} onChange={setColor} name="Group" />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}

function FillGroup({
  slug,
  group,
  projects,
  onDone,
  onClose,
}: {
  slug: string;
  group: ProjectGroupRow;
  projects: ProjectChoice[];
  onDone: () => void;
  onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const items = projects
    .filter((p) => !group.projectIds.includes(p.id))
    .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, label: `${p.clientName} / ${p.name}` }));
  return (
    <Dialog
      open
      onClose={onClose}
      width="sm"
      title={`Add projects to ${group.name}`}
      footer={
        <>
          <Button variant="quiet" onClick={onDone}>
            Back
          </Button>
          <Button
            variant="primary"
            loading={pending}
            disabled={chosen.size === 0}
            onClick={() =>
              run(() => addProjectsToGroup(slug, group.id, [...chosen]), {
                success: chosen.size === 1 ? "Project added." : `${chosen.size} projects added.`,
                onOk: onDone,
              })
            }
          >
            {chosen.size > 1 ? `Add ${chosen.size} projects` : "Add project"}
          </Button>
        </>
      }
    >
      <CheckList
        items={items}
        chosen={chosen}
        label="Projects"
        empty="Every active project is in this group."
        onToggle={(id, on) =>
          setChosen((s) => {
            const n = new Set(s);
            if (on) n.add(id);
            else n.delete(id);
            return n;
          })
        }
      />
    </Dialog>
  );
}
