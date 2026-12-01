"use client";

// The Team screen's Teams tab: the workspace's teams on the left, the chosen team on the right
// with its people and the projects it is assigned to. Owners and admins create, rename, color,
// archive and fill teams; everyone else reads them. A person added to a team joins its projects,
// and a person taken off a team leaves the projects they reached only through it.

import Link from "next/link";
import { useState } from "react";
import type { TeamListRow } from "@/server/lists";
import { addTeamMembers, archiveTeam, createTeam, removeTeamMember, updateTeam } from "@/server/groups";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { Field, Input } from "@/ui/Field";
import { ColorSquare } from "@/ui/GroupTag";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconArchive, IconEdit, IconInvite, IconRemovePerson, IconRestore } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { FormError, ROLE_LABELS, useRun } from "../_manage/shared";
import { AddPeopleDialog, ColorChoice, nextColor } from "../_groups/Checklist";
import styles from "../_groups/groups.module.css";

export type TeamView = {
  id: string;
  name: string;
  color: number;
  archived: boolean;
  memberIds: string[];
  projects: { id: string; name: string; clientName: string; clientLogoUrl: string | null; archived: boolean }[];
};

export function TeamsTab({
  slug,
  teams,
  people,
  canManage,
  selected,
  onSelect,
}: {
  slug: string;
  teams: TeamView[];
  people: TeamListRow[];
  canManage: boolean;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const [creating, setCreating] = useState<number | null>(null);
  const active = teams.filter((t) => !t.archived);
  const archived = teams.filter((t) => t.archived);
  const team = teams.find((t) => t.id === selected) ?? active[0] ?? archived[0] ?? null;

  if (!teams.length) {
    return (
      <>
        <EmptyState
          title="No teams"
          description="A team groups people, such as SEO or Content. Assign a team to a project and its people join the project; people added to the team later join too."
          action={
            canManage ? (
              <Button variant="primary" icon={<IconAdd />} onClick={() => setCreating(Date.now())}>
                New team
              </Button>
            ) : undefined
          }
        />
        {creating !== null ? <TeamDialog key={creating} slug={slug} defaultColor={1} onClose={() => setCreating(null)} onCreated={onSelect} /> : null}
      </>
    );
  }

  const item = (t: TeamView) => (
    <li key={t.id}>
      <button
        type="button"
        className={styles.teamItem}
        aria-current={team?.id === t.id ? "true" : undefined}
        data-archived={t.archived ? "" : undefined}
        onClick={() => onSelect(t.id)}
      >
        <ColorSquare color={t.color} size={12} />
        <span className={styles.teamName}>{t.name}</span>
        <span className={styles.teamCount} aria-label={`${t.memberIds.length} people`}>
          {t.memberIds.length}
        </span>
      </button>
    </li>
  );

  return (
    <div className={styles.teams}>
      <div>
        <ul className={styles.teamList} aria-label="Teams">
          {active.map(item)}
          {archived.length ? (
            <li aria-hidden="true">
              <p className={styles.listHeading}>Archived</p>
            </li>
          ) : null}
          {archived.map(item)}
        </ul>
        {canManage ? (
          <div style={{ marginTop: "var(--space-3)" }}>
            <Button size="sm" icon={<IconAdd size={16} />} onClick={() => setCreating(Date.now())}>
              New team
            </Button>
          </div>
        ) : null}
      </div>
      {team ? <TeamPanel key={team.id} slug={slug} team={team} people={people} canManage={canManage} /> : null}
      {creating !== null ? (
        <TeamDialog
          key={creating}
          slug={slug}
          defaultColor={nextColor(teams.map((t) => t.color))}
          onClose={() => setCreating(null)}
          onCreated={onSelect}
        />
      ) : null}
    </div>
  );
}

function TeamPanel({ slug, team, people, canManage }: { slug: string; team: TeamView; people: TeamListRow[]; canManage: boolean }) {
  const { run, pending } = useRun();
  const [editing, setEditing] = useState<number | null>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const byId = new Map(people.map((p) => [p.id, p]));
  const members = team.memberIds
    .map((id) => byId.get(id))
    .filter((p): p is TeamListRow => Boolean(p))
    .sort((a, b) => a.name.localeCompare(b.name));
  const addable = people.filter((p) => !p.archived && !team.memberIds.includes(p.id));

  return (
    <section className={styles.panel} aria-labelledby={`team-${team.id}`}>
      <div className={styles.panelHead}>
        <ColorSquare color={team.color} size={16} />
        <h2 className={styles.panelTitle} id={`team-${team.id}`}>
          {team.name}
        </h2>
        {team.archived ? <span className={styles.rowMeta}>Archived</span> : null}
        {canManage ? (
          <div className={styles.panelActions}>
            <IconButton size="sm" variant="secondary" label="Edit team" icon={<IconEdit size={16} />} onClick={() => setEditing(Date.now())} />
            <IconButton
              size="sm"
              variant="secondary"
              label={team.archived ? "Restore team" : "Archive team"}
              icon={team.archived ? <IconRestore size={16} /> : <IconArchive size={16} />}
              disabled={pending}
              onClick={() => {
                if (
                  !team.archived &&
                  team.projects.length > 0 &&
                  !window.confirm(
                    `Archive ${team.name}? Its people leave the ${team.projects.length === 1 ? "project" : `${team.projects.length} projects`} they reach only through this team. Restoring the team adds them back.`,
                  )
                ) {
                  return;
                }
                run(() => archiveTeam(slug, team.id, !team.archived), { success: team.archived ? "Team restored." : "Team archived." });
              }}
            />
          </div>
        ) : null}
      </div>
      {team.archived ? <p className={styles.note}>An archived team gives no one access to its projects. Restore it to add its people back.</p> : null}

      <div className={styles.panelSection}>
        <div className={styles.sectionHead}>
          <h3 className={styles.sectionTitle}>
            People <span className={styles.figure}>{members.length}</span>
          </h3>
          {canManage ? (
            <span className={styles.sectionAction}>
              <Button size="sm" icon={<IconInvite size={16} />} disabled={!addable.length} onClick={() => setAdding(Date.now())}>
                Add people
              </Button>
            </span>
          ) : null}
        </div>
        {members.length ? (
          <ul className={styles.rows}>
            {members.map((p) => (
              <li key={p.id} className={styles.row}>
                <Avatar name={p.name} src={p.avatarUrl} size={20} />
                <span className={styles.rowName}>{p.name}</span>
                <span className={styles.rowMeta}>{ROLE_LABELS[p.role]}</span>
                {p.archived ? <span className={styles.rowMeta}>Archived</span> : null}
                {canManage ? (
                  <span className={styles.rowEnd}>
                    <IconButton
                      size="sm"
                      label={`Remove ${p.name} from ${team.name}`}
                      icon={<IconRemovePerson size={16} />}
                      disabled={pending}
                      onClick={() => run(() => removeTeamMember(slug, team.id, p.id), { success: `${p.name} removed from ${team.name}.` })}
                    />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.note}>No people on this team.</p>
        )}
      </div>

      <div className={styles.panelSection}>
        <div className={styles.sectionHead}>
          <h3 className={styles.sectionTitle}>
            Projects <span className={styles.figure}>{team.projects.length}</span>
          </h3>
        </div>
        {team.projects.length ? (
          <ul className={styles.rows}>
            {team.projects.map((p) => (
              <li key={p.id} className={styles.row}>
                <Logo name={p.clientName} src={p.clientLogoUrl} size={20} />
                <Link href={`/w/${slug}/projects/${p.id}?tab=people`} className={styles.rowName}>
                  {p.clientName}
                  <span className={styles.rowMeta}> {p.name}</span>
                </Link>
                {p.archived ? <span className={styles.rowMeta}>Archived</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.note}>Not assigned to any project. Add the team on a project&apos;s People tab.</p>
        )}
      </div>

      {editing !== null ? <TeamDialog key={editing} slug={slug} team={team} onClose={() => setEditing(null)} /> : null}
      {adding !== null ? (
        <AddPeopleDialog
          title={`Add people to ${team.name}`}
          description={
            team.projects.length
              ? `They also join the ${team.projects.length === 1 ? "project" : `${team.projects.length} projects`} this team is on.`
              : undefined
          }
          people={addable.map((p) => ({ id: p.id, label: p.name, meta: ROLE_LABELS[p.role], avatarUrl: p.avatarUrl, person: true }))}
          pending={pending}
          onClose={() => setAdding(null)}
          onAdd={(ids) =>
            run(() => addTeamMembers(slug, team.id, ids), {
              success: ids.length === 1 ? "Person added." : `${ids.length} people added.`,
              onOk: () => setAdding(null),
            })
          }
        />
      ) : null}
    </section>
  );
}

function TeamDialog({
  slug,
  team,
  defaultColor = 1,
  onClose,
  onCreated,
}: {
  slug: string;
  team?: TeamView;
  defaultColor?: number;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const { run, pending } = useRun();
  const [name, setName] = useState(team?.name ?? "");
  const [color, setColor] = useState(team?.color ?? defaultColor);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onClose={onClose}
      width="sm"
      title={team ? "Edit team" : "New team"}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="team-form" loading={pending}>
            {team ? "Save team" : "Create team"}
          </Button>
        </>
      }
    >
      <form
        id="team-form"
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (team) {
            run(() => updateTeam(slug, team.id, { name, color }), { success: "Team saved.", onError: setError, onOk: onClose });
          } else {
            run(() => createTeam(slug, { name, color }), {
              success: `${name.trim()} created.`,
              onError: setError,
              onOk: (r) => {
                onClose();
                onCreated?.(r.id);
              },
            });
          }
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="SEO" autoFocus />
        </Field>
        <Field label="Color">
          <ColorChoice value={color} onChange={setColor} name="Team" />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
