"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { matchWords } from "@/domain/search";
import type { Role } from "@/lib/session";
import type { TeamListRow } from "@/server/lists";
import { formatHours, formatMoney, parseMoney } from "@/domain/money";
import { archiveMember, inviteMember, resendInvitation, updateMember } from "@/server/members";
import { invitationNote, type InvitationOutcome } from "@/server/invitations/send";
import { RemovePersonDialog } from "../_deletion/RemovePerson";
import { addMemberRate } from "@/server/rates";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { IconCopy, IconEdit, IconInvite, IconLink, IconNext, IconPrevious, IconRates, IconResendInvite, IconTime } from "@/ui/icons";
import { useToast } from "@/ui/Toast";
import { IconButton } from "@/ui/IconButton";
import Link from "next/link";
import { addDays } from "@/domain/zoned";
import type { MissingTimeRow } from "@/server/reports/capacity";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { HelpButton, HelpTextLink } from "@/app/help/HelpLink";
import { Field, Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { Tabs } from "@/ui/Tabs";
import { Tooltip } from "@/ui/Tooltip";
import tableStyles from "@/ui/Table.module.css";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { countText, onRowsKeyDown, RowMenu, SearchField, SortHead, useStickyHead, useUrlState, type MenuItem, type SortDir } from "../_lists/parts";
import styles from "../_lists/lists.module.css";
import manageStyles from "../_manage/manage.module.css";
import { FormError, ROLE_LABELS, formatDate, useRun } from "../_manage/shared";
import { TeamsTab, type TeamView } from "./TeamsTab";
import { GroupTags } from "@/ui/GroupTag";

export type TeamRow = TeamListRow;

/** This week's logged time per person, from listMissingTime. */
export type WeekTimeData =
  | { ok: true; weekStart: string; weekEnd: string; today: string; people: MissingTimeRow[] }
  | { ok: false; error: string; weekStart: string };

const shortDate = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });

export type TeamRate = { id: string; memberId: string; kind: "billable" | "cost"; cents: number; effectiveFrom: string };

/** The newest invitation email to a person: when, and whether it reached the provider. */
export type TeamInvitation = { at: string; sent: boolean };

const sentDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Copies text, with a toast either way. */
function useCopy() {
  const toast = useToast();
  return async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.show({ message: done });
    } catch {
      toast.show({ message: "Copying was refused. Select the link and copy it.", tone: "error" });
    }
  };
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function currentRate(rates: TeamRate[], memberId: string, kind: "billable" | "cost"): TeamRate | null {
  const now = today();
  // rates arrive newest first
  return rates.find((r) => r.memberId === memberId && r.kind === kind && r.effectiveFrom <= now) ?? null;
}

function roleOptions(callerRole: Role) {
  const roles: Role[] = callerRole === "owner" ? ["owner", "admin", "manager", "member"] : ["admin", "manager", "member"];
  return roles.map((r) => ({ value: r, label: ROLE_LABELS[r] }));
}

const ROLE_ORDER: Record<string, number> = { owner: 0, admin: 1, manager: 2, member: 3 };
const byText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

export function TeamScreen({
  slug,
  teams,
  rows,
  rates,
  role,
  seesRates,
  seesCost,
  week,
  currentWeek,
  workspaceName = "",
  invitations = {},
  emailOn = false,
  invitationLink = null,
}: {
  /** The newest invitation email per member id. */
  invitations?: Record<string, TeamInvitation>;
  /** The installation can send email. */
  emailOn?: boolean;
  /** The sign-in link for invited people; owner and admin only. */
  invitationLink?: string | null;
  /** For the Remove person dialog. */
  workspaceName?: string;
  slug: string;
  teams: TeamView[];
  rows: TeamRow[];
  rates: TeamRate[];
  role: Role;
  seesRates: boolean;
  /** Owner only: cost rates come from salaries. */
  seesCost: boolean;
  week: WeekTimeData;
  currentWeek: string;
}) {
  const router = useRouter();
  const pageRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useStickyHead(pageRef, headRef);
  const [view, setView] = useUrlState({ q: "", status: "active", sort: "name", dir: "asc", tab: "people", team: "", in: "" });
  const [inviting, setInviting] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ row: TeamRow; key: number } | null>(null);
  const [removing, setRemoving] = useState<TeamRow | null>(null);
  const [rating, setRating] = useState<{ row: TeamRow; key: number } | null>(null);
  const canManage = role === "owner" || role === "admin";
  const copy = useCopy();
  const toast = useToast();
  const resend = useRun();

  // "Invite person" in the command menu opens here with ?invite=1.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("invite") !== "1") return;
    params.delete("invite");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opens the dialog the URL asked for, once
    if (canManage) setInviting(Date.now());
  }, [canManage]);

  const logged = new Map(week.ok ? week.people.map((p) => [p.memberId, p]) : []);
  const isCurrentWeek = week.weekStart === currentWeek;
  const weekLabel = isCurrentWeek ? "This week" : `Week of ${shortDate(week.weekStart, { month: "short", day: "numeric" })}`;
  const goWeek = (start: string) => {
    const url = new URL(window.location.href);
    if (start === currentWeek) url.searchParams.delete("week");
    else url.searchParams.set("week", start);
    router.push(`${url.pathname}${url.search}`, { scroll: false });
  };
  const missingPeople = week.ok ? week.people.filter((p) => p.missingDays.length > 0).length : 0;

  const teamsOf = new Map<string, TeamView[]>();
  for (const t of teams) {
    if (t.archived) continue;
    for (const id of t.memberIds) teamsOf.set(id, [...(teamsOf.get(id) ?? []), t]);
  }
  const inTeam = teams.find((t) => t.id === view.in) ?? null;
  const matches = rows.filter(
    (r) => matchWords(view.q, r.name, r.email) && (!inTeam || inTeam.memberIds.includes(r.id)),
  );
  const active = matches.filter((r) => !r.archived);
  const archived = matches.filter((r) => r.archived);
  const canEditRow = (r: TeamRow) => canManage && (r.role !== "owner" || role === "owner");

  const rateOf = (r: TeamRow, kind: "billable" | "cost") => currentRate(rates, r.id, kind)?.cents ?? null;
  const value = (r: TeamRow): number | string | null => {
    switch (view.sort) {
      case "role":
        return ROLE_ORDER[r.role];
      case "week":
        return logged.get(r.id)?.loggedMinutes ?? 0;
      case "email":
        return r.email;
      case "teams":
        return (teamsOf.get(r.id) ?? []).map((t) => t.name).join(", ") || null;
      case "billable":
        return rateOf(r, "billable");
      case "cost":
        return rateOf(r, "cost");
      default:
        return r.name;
    }
  };
  const dir = view.dir === "desc" ? -1 : 1;
  const shown = [...(view.status === "archived" ? archived : active)].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
    if (va !== null && vb !== null && va !== vb) return (typeof va === "number" ? va - (vb as number) : byText(String(va), String(vb))) * dir;
    return byText(a.name, b.name);
  });

  const specs: ColumnSpec[] = [
    { key: "name", min: 220, sticky: true },
    { key: "role", width: 96, hide: "phone" },
    { key: "week", width: 248, min: 176 },
    ...(teams.length ? [{ key: "teams", width: 200, hide: "tablet" as const }] : []),
    { key: "email", width: 232, hide: "wide" },
    ...(seesRates ? [{ key: "billable", width: 112, hide: "narrow" as const }] : []),
    ...(seesRates && seesCost ? [{ key: "cost", width: 104, hide: "narrow" as const }] : []),
    { key: "menu", width: 52, resizable: false },
  ];
  const sizing = useColumnSizing(`team.list${teams.length ? ".teams" : ""}${seesCost ? ".cost" : seesRates ? ".rates" : ""}`, specs);
  const sort = (col: string, d: SortDir) => setView({ sort: col, dir: d });
  const openPerson = (r: TeamRow) => router.push(`/w/${slug}/time?person=${r.id}${isCurrentWeek ? "" : `&week=${week.weekStart}`}`);

  // Hours logged in the week against capacity, and the weekdays so far with no entries, each a
  // link to that day on the Time screen.
  const weekCell = (r: TeamRow) => {
    const p = logged.get(r.id);
    if (!p) return null;
    if (!p.tracksTime) {
      return (
        <Tooltip label="Does not track time: left out of capacity and utilization">
          <span className={`${styles.week} ${styles.muted}`}>{p.loggedMinutes > 0 ? formatHours(p.loggedMinutes) : "Does not track time"}</span>
        </Tooltip>
      );
    }
    const cap = p.weeklyCapacityMinutes;
    const over = cap > 0 && p.loggedMinutes > cap;
    return (
      <span className={styles.week}>
        {p.missingDays.length ? (
          <span className={styles.missingDays} onClick={(e) => e.stopPropagation()}>
            {p.missingDays.map((d) => (
              <Tooltip key={d} label={`No time on ${shortDate(d, { weekday: "long", month: "short", day: "numeric" })}`}>
                <Link className={styles.missingDay} href={`/w/${slug}/time?week=${d}&view=day&person=${p.memberId}`} aria-label={`${r.name} has no time on ${shortDate(d, { weekday: "long", month: "long", day: "numeric" })}`}>
                  {shortDate(d, { weekday: "short" })}
                </Link>
              </Tooltip>
            ))}
          </span>
        ) : null}
        <span className={`${styles.monthFigure} ${over ? styles.monthOver : ""}`}>
          {formatHours(p.loggedMinutes)}
          {cap > 0 ? <span className={styles.monthOf}> / {formatHours(cap)}</span> : null}
        </span>
        {cap > 0 ? (
          <span className={styles.bar} data-over={over ? "" : undefined} role="img" aria-label={`${Math.round((p.loggedMinutes / cap) * 100)}% of weekly capacity`}>
            <span className={styles.barFill} style={{ width: `${Math.min(1, p.loggedMinutes / cap) * 100}%` }} />
          </span>
        ) : null}
      </span>
    );
  };

  return (
    <div className={styles.page} ref={pageRef}>
      <div className={styles.stickyHead} ref={headRef}>
        <div className={styles.headRow}>
          <h1 className={styles.title}>Team</h1>
          <div className={styles.headActions}>
            {view.tab === "people" ? (
              <span className={styles.weekStepper}>
                <IconButton size="sm" variant="secondary" label="Previous week" icon={<IconPrevious size={16} />} onClick={() => goWeek(addDays(week.weekStart, -7))} />
                <span className={styles.weekStepperLabel}>{weekLabel}</span>
                <IconButton size="sm" variant="secondary" label="Next week" icon={<IconNext size={16} />} onClick={() => goWeek(addDays(week.weekStart, 7))} />
              </span>
            ) : null}
            {canManage ? (
              <Button variant="primary" icon={<IconInvite />} onClick={() => setInviting(Date.now())}>
                Invite person
              </Button>
            ) : null}
            <HelpButton topic="team" />
          </div>
        </div>
        <Tabs
          aria-label="Team sections"
          value={view.tab}
          onChange={(tab) => setView({ tab })}
          items={[
            { value: "people", label: "People", count: rows.filter((r) => !r.archived).length },
            { value: "teams", label: "Teams", count: teams.filter((t) => !t.archived).length },
          ]}
        />
        {view.tab === "people" ? (
        <div className={styles.toolbar} role="search" aria-label="Find people">
          <SearchField value={view.q} onChange={(q) => setView({ q })} label="Search people by name or email" placeholder="Search people" />
          <Tabs
            aria-label="People status"
            size="sm"
            value={view.status}
            onChange={(status) => setView({ status })}
            items={[
              { value: "active", label: "Active", count: active.length },
              { value: "archived", label: "Archived", count: archived.length },
            ]}
          />
          {teams.length ? (
            <Select
              size="sm"
              className={styles.filter}
              aria-label="Team"
              value={view.in}
              onChange={(e) => setView({ in: e.target.value })}
              options={[{ value: "", label: "All teams" }, ...teams.filter((t) => !t.archived || t.id === view.in).map((t) => ({ value: t.id, label: t.name }))]}
            />
          ) : null}
          <div className={styles.toolbarEnd}>
            <span className={styles.count} aria-live="polite">
              {countText(shown.length, "person", "people")}
              {week.ok && missingPeople > 0 ? `, ${missingPeople} with weekdays with no time` : ""}
            </span>
          </div>
        </div>
        ) : null}
      </div>

      {view.tab === "teams" ? (
        <TeamsTab slug={slug} teams={teams} people={rows} canManage={canManage} selected={view.team} onSelect={(team) => setView({ team })} />
      ) : shown.length ? (
        <SizedTable sizing={sizing} cardClassName={tableStyles.scroller} className={`${tableStyles.table} ${tableStyles.clickable} ${styles.table}`} caption="People">
          <thead>
            <tr>
              <SortHead sizing={sizing} col="name" label="Name" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <SortHead sizing={sizing} col="role" label="Role" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <SortHead
                sizing={sizing}
                col="week"
                label={weekLabel}
                title="Hours logged in the week, time off included, against weekly capacity, and the weekdays so far with no time."
                numeric
                firstDir="desc"
                sort={view.sort}
                dir={view.dir as SortDir}
                onSort={sort}
              />
              {teams.length ? <SortHead sizing={sizing} col="teams" label="Teams" sort={view.sort} dir={view.dir as SortDir} onSort={sort} /> : null}
              <SortHead sizing={sizing} col="email" label="Email" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              {seesRates ? <SortHead sizing={sizing} col="billable" label="Billable rate" numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} /> : null}
              {seesRates && seesCost ? <SortHead sizing={sizing} col="cost" label="Cost rate" numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} /> : null}
              <HeadCell sizing={sizing} col="menu" label="Actions">
                <span className="visually-hidden">Actions</span>
              </HeadCell>
            </tr>
          </thead>
          <tbody onKeyDown={onRowsKeyDown}>
            {shown.map((r, i) => {
              const billable = rateOf(r, "billable");
              const cost = rateOf(r, "cost");
              const items: MenuItem[] = [{ kind: "link", label: "Show entries", href: `/w/${slug}/time?person=${r.id}`, icon: <IconTime size={16} /> }];
              if (canEditRow(r)) {
                items.push(
                  { kind: "button", label: "Edit", icon: <IconEdit size={16} />, onSelect: () => setEditing({ row: r, key: Date.now() }) },
                  { kind: "button", label: "Rates", icon: <IconRates size={16} />, onSelect: () => setRating({ row: r, key: Date.now() }) },
                );
              }
              const invite = r.invited && !r.archived ? invitations[r.id] ?? null : null;
              const sendAgain = () =>
                resend.run(() => resendInvitation(slug, r.id), {
                  onOk: () => toast.show({ message: `Invitation sent to ${r.email}.` }),
                });
              const copyLink = () => invitationLink && void copy(invitationLink, `Invitation link copied. Send it to ${r.email}.`);
              if (canManage && r.invited && !r.archived) {
                if (emailOn) items.push({ kind: "button", label: invite ? "Send invitation again" : "Send invitation", icon: <IconResendInvite size={16} />, onSelect: sendAgain });
                if (invitationLink) items.push({ kind: "button", label: "Copy invitation link", icon: <IconLink size={16} />, onSelect: copyLink });
              }
              return (
                <tr
                  key={r.id}
                  className={styles.row}
                  data-list-row=""
                  data-muted={r.archived ? "" : undefined}
                  tabIndex={i === 0 ? 0 : -1}
                  onClick={() => openPerson(r)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) openPerson(r);
                  }}
                >
                  <td {...sizing.cell("name")}>
                    <span className={styles.nameCell}>
                      <span className={styles.rowLogo}>
                        <Avatar name={r.name} src={r.avatarUrl} size={20} />
                      </span>
                      <Tooltip label={r.name} ifTruncated>
                        <span className={styles.primary} data-truncate="">
                          {r.name}
                        </span>
                      </Tooltip>
                      {r.isMe ? <span className={styles.flag}>You</span> : null}
                      {r.invited ? (
                        <span className={styles.flag}>
                          {invite ? (
                            <>
                              <span className={styles.flagLong}>{invite.sent ? `Invitation sent ${sentDate(invite.at)}` : "Invitation not sent"}</span>
                              <span className={styles.flagShort}>{invite.sent ? "Invited" : "Not sent"}</span>
                            </>
                          ) : (
                            "Invited"
                          )}
                        </span>
                      ) : null}
                      {canManage && r.invited && !r.archived ? (
                        <span className={styles.inviteActions} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          {emailOn ? (
                            <IconButton
                              size="sm"
                              label={invite ? "Send again" : "Send invitation"}
                              icon={<IconResendInvite size={16} />}
                              loading={resend.pending}
                              onClick={sendAgain}
                            />
                          ) : null}
                          {invitationLink ? <IconButton size="sm" label="Copy invitation link" icon={<IconLink size={16} />} onClick={copyLink} /> : null}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td {...sizing.cell("role")}>
                    <span className={styles.muted}>{ROLE_LABELS[r.role]}</span>
                  </td>
                  <td {...sizing.cell("week", tableStyles.numeric)}>
                    {weekCell(r)}
                  </td>
                  {teams.length ? (
                    <td {...sizing.cell("teams")}>
                      <GroupTags groups={teamsOf.get(r.id) ?? []} max={2} />
                    </td>
                  ) : null}
                  <td {...sizing.cell("email")}>
                    <span className={styles.muted}>{r.email}</span>
                  </td>
                  {seesRates ? <td {...sizing.cell("billable", tableStyles.numeric)}>{billable !== null ? formatMoney(billable) : null}</td> : null}
                  {seesRates && seesCost ? <td {...sizing.cell("cost", tableStyles.numeric)}>{cost !== null ? formatMoney(cost) : null}</td> : null}
                  <td {...sizing.cell("menu")}>
                    <RowMenu label={`Actions for ${r.name}`} items={items} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </SizedTable>
      ) : view.q ? (
        <EmptyState title="No matching people" description={`No name or email matches "${view.q}".`} />
      ) : inTeam ? (
        <EmptyState title={`No people on ${inTeam.name}`} description="Add people to the team on the Teams tab." />
      ) : view.status === "active" ? (
        <EmptyState
          title="No people"
          description="Invite people by email. Each person joins when they sign in with Google using that address."
          footnote={<HelpTextLink topic="team" />}
        />
      ) : (
        <EmptyState title="No archived people" description="People you archive are listed here and can be restored." />
      )}

      {view.tab === "people" && !week.ok ? (
        <p className={styles.weekError} role="alert">
          {week.error}
        </p>
      ) : null}

      {inviting !== null ? <InviteDialog key={inviting} slug={slug} role={role} onClose={() => setInviting(null)} /> : null}
      {editing ? (
        <EditDialog
          key={editing.key}
          slug={slug}
          role={role}
          row={editing.row}
          onClose={() => setEditing(null)}
          onRemove={() => {
            setRemoving(editing.row);
            setEditing(null);
          }}
        />
      ) : null}
      {removing ? (
        <RemovePersonDialog slug={slug} workspaceName={workspaceName} memberId={removing.id} callerRole={role} onClose={() => setRemoving(null)} />
      ) : null}
      {rating ? (
        <RatesDialog
          key={rating.key}
          slug={slug}
          row={rating.row}
          rates={rates.filter((r) => r.memberId === rating.row.id)}
          seesCost={seesCost}
          onClose={() => setRating(null)}
        />
      ) : null}
    </div>
  );
}

function InviteDialog({ slug, role, onClose }: { slug: string; role: Role; onClose: () => void }) {
  const { run, pending } = useRun();
  const toast = useToast();
  const copy = useCopy();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [newRole, setNewRole] = useState<Role>("member");
  const [error, setError] = useState<string | null>(null);
  // After the invite, when no email went out: the link to send by hand.
  const [handOff, setHandOff] = useState<{ who: string; address: string; invitation: InvitationOutcome } | null>(null);

  if (handOff) {
    const inv = handOff.invitation;
    return (
      <Dialog
        open
        onClose={onClose}
        title={inv.link ? "Send them this link" : "Invitation email not sent"}
        description={`${handOff.who} is invited. ${invitationNote(inv)} They sign in with Google using ${handOff.address}.`}
        footer={
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        }
      >
        {inv.link ? (
          <div className={manageStyles.form}>
            <Field label="Invitation link">
              <span className={styles.linkRow}>
                <Input value={inv.link} readOnly onFocus={(e) => e.currentTarget.select()} data-autofocus />
                <Button variant="secondary" icon={<IconCopy size={16} />} onClick={() => inv.link && void copy(inv.link, "Invitation link copied.")}>
                  Copy
                </Button>
              </span>
            </Field>
          </div>
        ) : null}
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Invite person"
      description="They join this workspace when they sign in with Google using this email address."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="invite-form" loading={pending}>
            Invite person
          </Button>
        </>
      }
    >
      <form
        id="invite-form"
        className={manageStyles.form}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          const who = name.trim() || email.trim();
          const address = email.trim().toLowerCase();
          run(() => inviteMember(slug, email, name, newRole), {
            onOk: (r) => {
              if (r.invitation.status === "sent") {
                toast.show({ message: `Invited ${who}. Invitation sent to ${address}.` });
                onClose();
              } else {
                setHandOff({ who, address, invitation: r.invitation });
              }
            },
            onError: setError,
          });
        }}
      >
        <Field label="Email">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} data-autofocus autoComplete="off" />
        </Field>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Role">
          <Select value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} options={roleOptions(role)} />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}

function EditDialog({ slug, role, row, onClose, onRemove }: { slug: string; role: Role; row: TeamRow; onClose: () => void; onRemove: () => void }) {
  // Owners and admins remove people; an admin cannot remove an owner. A person leaves from the account menu.
  const canRemove = !row.isMe && (role === "owner" || (role === "admin" && row.role !== "owner"));
  const { run, pending } = useRun();
  const [name, setName] = useState(row.name);
  const [newRole, setNewRole] = useState<Role>(row.role);
  const [hours, setHours] = useState(formatHours(row.weeklyMinutes).replace(/,/g, ""));
  const [tracks, setTracks] = useState(row.tracksTime);
  const [error, setError] = useState<string | null>(null);

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${row.name}`}
      description={row.email}
      footer={
        <div className={manageStyles.footerSplit}>
          <div className={manageStyles.footerEnd}>
          {row.isMe ? null : (
            <Button
              variant="quiet"
              disabled={pending}
              onClick={() => {
                setError(null);
                run(() => archiveMember(slug, row.id, !row.archived), {
                  success: row.archived ? `Restored ${row.name}.` : `Archived ${row.name}.`,
                  onOk: onClose,
                  onError: setError,
                });
              }}
            >
              {row.archived ? "Restore person" : "Archive person"}
            </Button>
          )}
          {canRemove ? (
            <Button variant="dangerQuiet" disabled={pending} onClick={onRemove}>
              Remove person
            </Button>
          ) : null}
          </div>
          <div className={manageStyles.footerEnd}>
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="member-form" loading={pending}>
              Save
            </Button>
          </div>
        </div>
      }
    >
      <form
        id="member-form"
        className={manageStyles.form}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          run(() => updateMember(slug, row.id, { name, role: newRole, weeklyHours: hours, tracksTime: tracks }), {
            success: "Person saved.",
            onOk: onClose,
            onError: setError,
          });
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
        </Field>
        <div className={manageStyles.formRow}>
          <Field label="Role">
            <Select value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} options={roleOptions(role)} />
          </Field>
          <Field label="Hours a week">
            <Input value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" />
          </Field>
        </div>
        <div className={manageStyles.stack}>
          <Switch checked={tracks} onChange={setTracks} label="Tracks time" text="Tracks time" />
          <p className={manageStyles.note}>
            Off for someone who does not log time, such as an owner. They are left out of capacity, utilization and the weekdays with no time. Any time they log still counts.
          </p>
        </div>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}

function RatesDialog({ slug, row, rates, seesCost, onClose }: { slug: string; row: TeamRow; rates: TeamRate[]; seesCost: boolean; onClose: () => void }) {
  const { run, pending } = useRun();
  const [kind, setKind] = useState<"billable" | "cost">("billable");
  const [amount, setAmount] = useState("");
  const [from, setFrom] = useState(today());
  const [error, setError] = useState<string | null>(null);
  const now = today();

  const history = (k: "billable" | "cost") => {
    const list = rates.filter((r) => r.kind === k);
    const current = list.find((r) => r.effectiveFrom <= now);
    return (
      <div className={manageStyles.stack}>
        <h3 className={manageStyles.sectionTitle}>{k === "billable" ? "Billable rate" : "Cost rate"}</h3>
        {list.length ? (
          <ul className={manageStyles.list}>
            {list.map((r) => (
              <li key={r.id} className={manageStyles.listRow}>
                <span className={manageStyles.listMain}>
                  <span className={manageStyles.numeric}>{formatMoney(r.cents)}</span>
                  {current?.id === r.id ? <span className={manageStyles.tag}>Current</span> : null}
                  {r.effectiveFrom > now ? <span className={manageStyles.tag}>Upcoming</span> : null}
                </span>
                <span className={manageStyles.status}>From {formatDate(r.effectiveFrom)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={manageStyles.note}>No {k} rate.</p>
        )}
      </div>
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Rates for ${row.name}`}
      description="A new rate applies to entries on or after its date, except in closed months."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" type="submit" form="rate-form" loading={pending}>
            Add rate
          </Button>
        </>
      }
    >
      <div className={manageStyles.form}>
        {history("billable")}
        {seesCost ? history("cost") : null}
        <form
          id="rate-form"
          className={manageStyles.form}
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            const parsed = parseMoney(amount);
            if (!parsed.ok) {
              setError(parsed.error);
              return;
            }
            run(() => addMemberRate(slug, row.id, kind, parsed.value, from), {
              success: `${kind === "billable" ? "Billable" : "Cost"} rate added.`,
              onOk: () => setAmount(""),
              onError: setError,
            });
          }}
        >
          <h3 className={manageStyles.sectionTitle}>Add rate</h3>
          <div className={manageStyles.formRow}>
            {seesCost ? (
              <Field label="Rate type">
                <Select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as "billable" | "cost")}
                  options={[
                    { value: "billable", label: "Billable rate" },
                    { value: "cost", label: "Cost rate" },
                  ]}
                />
              </Field>
            ) : null}
            <Field label="Amount per hour">
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="$0.00" data-autofocus />
            </Field>
          </div>
          <Field label="Starts on">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <FormError error={error} />
        </form>
      </div>
    </Dialog>
  );
}
