"use client";

// The Projects list: one row per project, the client's logo and name leading and the project name
// beside it, with this month's hours against the allotment, the monthly fee, the last entry and
// the people. Search, filters, sort and grouping live in the URL. The page head and the table
// header stay pinned while the rows scroll; Up and Down move between rows and Enter opens one.

import { useRouter } from "next/navigation";
import { useRef, useState, useSyncExternalStore } from "react";
import type { Role } from "@/lib/session";
import { formatHours } from "@/domain/money";
import { money } from "../reports/_parts/format";
import { matchWords } from "@/domain/search";
import type { ProjectListItem } from "@/server/lists";
import { archiveProject } from "@/server/projects";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { HelpTextLink } from "@/app/help/HelpLink";
import { IconAdd, IconArchive, IconChevronDown, IconEdit, IconOpenToAll, IconProjects, IconRestore, IconTime } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { Tabs } from "@/ui/Tabs";
import { useToast } from "@/ui/Toast";
import { Tooltip } from "@/ui/Tooltip";
import tableStyles from "@/ui/Table.module.css";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { useCreate } from "../_create/CreateProvider";
import { countText, LastEntry, onRowsKeyDown, PeopleStack, RowMenu, SearchField, SortHead, useStickyHead, useUrlState, type MenuItem, type SortDir } from "../_lists/parts";
import styles from "../_lists/lists.module.css";
import { TYPE_LABELS } from "../_manage/shared";
import { ProjectDialog } from "./ProjectDialog";
import { childClientName } from "@/domain/groups/rollup";
import { GroupTags } from "@/ui/GroupTag";
import { IconButton } from "@/ui/IconButton";
import { IconGroups } from "@/ui/icons";
import { ProjectGroupsDialog, type ProjectGroupRow } from "./ProjectGroupsDialog";

export type ProjectListRow = ProjectListItem & {
  clientName: string;
  clientLogoUrl: string | null;
  clientArchived: boolean;
  /** The parent client's name, for "Child, under Parent" where the list groups by client. */
  clientParentName: string | null;
  /** A fixed-fee or hourly project's hours to date against its hours budget (the Projects report's row); owner, admin and its managers. */
  budget?: { usedMinutes: number; budgetMinutes: number | null; estimated: boolean; statusWord: string } | null;
};

type ClientOption = { id: string; name: string; archived: boolean };

const STATUS = [
  { value: "active", label: "Active" },
  { value: "archived", label: "Archived" },
  { value: "all", label: "All" },
];

const byText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

function compare(sort: string): (a: ProjectListRow, b: ProjectListRow) => number | null {
  switch (sort) {
    case "type":
      return (a, b) => byText(TYPE_LABELS[a.type] ?? a.type, TYPE_LABELS[b.type] ?? b.type);
    case "month":
      return (a, b) => shownMinutes(a) - shownMinutes(b);
    case "fee":
      return (a, b) => (a.monthlyFeeCents === null || b.monthlyFeeCents === null ? null : a.monthlyFeeCents - b.monthlyFeeCents);
    case "last":
      return (a, b) => (a.lastEntryOn === null || b.lastEntryOn === null ? null : a.lastEntryOn.localeCompare(b.lastEntryOn));
    case "people":
      return (a, b) => a.peopleCount - b.peopleCount;
    case "groups":
      return (a, b) => a.groupIds.length - b.groupIds.length;
    default:
      return (a, b) => byText(a.clientName, b.clientName);
  }
}

/** Sorted by the column, blanks last in either direction, then by client and project name. */
export function sortRows(rows: ProjectListRow[], sort: string, dir: SortDir): ProjectListRow[] {
  const cmp = compare(sort);
  const blank = (r: ProjectListRow) =>
    (sort === "fee" && r.monthlyFeeCents === null) || (sort === "last" && r.lastEntryOn === null);
  return [...rows].sort((a, b) => {
    const ba = blank(a);
    const bb = blank(b);
    if (ba !== bb) return ba ? 1 : -1;
    const c = ba ? 0 : (cmp(a, b) ?? 0);
    if (c !== 0) return dir === "asc" ? c : -c;
    return byText(a.clientName, b.clientName) || byText(a.name, b.name);
  });
}

/** The hours the Hours column shows: to date for a project with an hours budget, else this month. */
function shownMinutes(r: ProjectListRow): number {
  return r.budget && r.budget.budgetMinutes !== null ? r.budget.usedMinutes : r.monthMinutes;
}

/** Hours against a limit with the list's short bar: a retainer this month, a project to date. */
function HoursOf({ used, of, tip, label }: { used: number; of: number; tip: string; label: string }) {
  const over = used > of;
  const share = Math.min(1, used / of);
  return (
    <Tooltip label={tip}>
      <span className={styles.month} tabIndex={0}>
        <span className={`${styles.monthFigure} ${over ? styles.monthOver : ""}`}>
          {formatHours(used)}
          <span className={styles.monthOf}> / {formatHours(of)}</span>
        </span>
        <span className={styles.bar} data-over={over ? "" : undefined} role="img" aria-label={label}>
          <span className={styles.barFill} style={{ width: `${share * 100}%` }} />
        </span>
      </span>
    </Tooltip>
  );
}

function MonthCell({ row, seesFees }: { row: ProjectListRow; seesFees: boolean }) {
  const allotted = seesFees && row.type === "retainer" ? row.allottedMinutes : null;
  const used = row.monthMinutes;
  if (allotted && allotted > 0) {
    return (
      <HoursOf
        used={used}
        of={allotted}
        tip={`This month, of ${formatHours(allotted)} a month`}
        label={`${Math.round((used / allotted) * 100)}% of the allotment this month`}
      />
    );
  }
  const b = row.budget;
  if (b && b.budgetMinutes !== null && b.budgetMinutes > 0) {
    return (
      <HoursOf
        used={b.usedMinutes}
        of={b.budgetMinutes}
        tip={`To date, of ${formatHours(b.budgetMinutes)}${b.estimated ? ", estimated from the fee" : ""}. ${b.statusWord}.`}
        label={`${Math.round((b.usedMinutes / b.budgetMinutes) * 100)}% of the hours budget to date`}
      />
    );
  }
  if (used <= 0) return null;
  return (
    <Tooltip label="This month">
      <span className={styles.monthFigure} tabIndex={0}>
        {formatHours(used)}
      </span>
    </Tooltip>
  );
}

export function ProjectsScreen({
  slug,
  rows,
  clients,
  role,
  canCreate,
  seesFees,
  today,
  projectGroups,
  teams,
}: {
  slug: string;
  rows: ProjectListRow[];
  clients: ClientOption[];
  projectGroups: ProjectGroupRow[];
  teams: { id: string; name: string; color: number; archived: boolean }[];
  role: Role;
  canCreate: boolean;
  seesFees: boolean;
  today: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const create = useCreate();
  const pageRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useStickyHead(pageRef, headRef);

  const [view, setView] = useUrlState({
    q: "",
    status: "active",
    type: "",
    client: "",
    mine: role === "owner" || role === "admin" ? "0" : "1",
    byclient: "0",
    pgroup: "",
    sort: "client",
    dir: "asc",
  }, { pgroup: "group" });
  const [archivedNow, setArchivedNow] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ row: ProjectListRow; key: number } | null>(null);
  const [managingGroups, setManagingGroups] = useState<number | null>(null);
  const canManageGroups = role === "owner" || role === "admin";
  const groupById = new Map(projectGroups.map((g) => [g.id, g]));
  const groupsOf = (r: ProjectListRow) => r.groupIds.map((id) => groupById.get(id)).filter((g): g is ProjectGroupRow => Boolean(g));

  const all = rows.map((r) => (r.id in archivedNow ? { ...r, archived: archivedNow[r.id] } : r));
  const base = all.filter(
    (r) =>
      (!view.type || r.type === view.type) &&
      (!view.client || r.clientId === view.client) &&
      (view.mine !== "1" || r.assigned) &&
      (!view.pgroup || r.groupIds.includes(view.pgroup)) &&
      matchWords(view.q, r.clientName, r.name),
  );
  const counts = { active: base.filter((r) => !r.archived).length, archived: base.filter((r) => r.archived).length, all: base.length };
  const shown = sortRows(
    base.filter((r) => (view.status === "all" ? true : view.status === "archived" ? r.archived : !r.archived)),
    view.sort,
    view.dir as SortDir,
  );
  // Grouping needs the table's full width, so phones show the plain list.
  const isPhone = useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia("(max-width: 767px)");
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
  const grouped = view.byclient === "1" && !isPhone;
  const groups = (() => {
    if (!grouped) return [];
    const map = new Map<string, { id: string; name: string; logo: string | null; rows: ProjectListRow[] }>();
    for (const r of shown) {
      const g = map.get(r.clientId) ?? { id: r.clientId, name: childClientName(r.clientName, r.clientParentName), logo: r.clientLogoUrl, rows: [] };
      g.rows.push(r);
      map.set(r.clientId, g);
    }
    return [...map.values()].sort((a, b) => byText(a.name, b.name));
  })();

  const specs: ColumnSpec[] = [
    { key: "name", min: 200, sticky: true },
    { key: "type", width: 88, hide: "narrow" },
    { key: "month", width: 160, phoneWidth: 84 },
    ...(seesFees ? [{ key: "fee", width: 100, hide: "phone" as const }] : []),
    { key: "last", width: 108, hide: "narrow" },
    ...(projectGroups.length ? [{ key: "groups", width: 180, hide: "tablet" as const }] : []),
    { key: "people", width: 104, hide: "desktop" },
    { key: "menu", width: 44, resizable: false, hide: "phone" },
  ];
  const sizing = useColumnSizing(`${seesFees ? "projects.list" : "projects.list.basic"}${projectGroups.length ? ".groups" : ""}`, specs);
  const sort = (col: string, dir: SortDir) => setView({ sort: col, dir });
  const open = (id: string) => router.push(`/w/${slug}/projects/${id}`);

  function setArchived(row: ProjectListRow, archived: boolean) {
    setArchivedNow((m) => ({ ...m, [row.id]: archived }));
    void archiveProject(slug, row.id, archived).then((r) => {
      if (!r.ok) {
        setArchivedNow((m) => ({ ...m, [row.id]: !archived }));
        toast.show({ message: r.error, tone: "error" });
        return;
      }
      toast.show({
        message: `${row.clientName} / ${row.name} ${archived ? "archived" : "restored"}.`,
        action: { label: "Undo", onClick: () => setArchived({ ...row, archived }, !archived) },
      });
      router.refresh();
    });
  }

  function menuFor(r: ProjectListRow): MenuItem[] {
    const items: MenuItem[] = [{ kind: "link", label: "Open", href: `/w/${slug}/projects/${r.id}`, icon: <IconProjects size={16} /> }];
    if (canCreate) items.push({ kind: "button", label: "Edit", icon: <IconEdit size={16} />, onSelect: () => setEditing({ row: r, key: Date.now() }) });
    if (!r.archived && (r.assigned || r.openToAll)) {
      items.push({ kind: "link", label: "Add time", href: `/w/${slug}/time?new=1&project=${r.id}`, icon: <IconTime size={16} /> });
    }
    if (canCreate) {
      items.push(
        r.archived
          ? { kind: "button", label: "Restore", icon: <IconRestore size={16} />, onSelect: () => setArchived(r, false) }
          : { kind: "button", label: "Archive", icon: <IconArchive size={16} />, onSelect: () => setArchived(r, true) },
      );
    }
    return items;
  }

  const monthTitle =
    role === "member"
      ? "Your hours on the project this month."
      : role === "manager"
        ? "Hours logged this month; on a retainer, against its monthly hours; on a fixed-fee or hourly project you manage with an hours budget, to date against the budget. On projects you do not manage, only your own hours this month."
        : "Hours logged this month; on a retainer, against its monthly hours; on a fixed-fee or hourly project with an hours budget, to date against the budget.";

  const renderRow = (r: ProjectListRow, first: boolean, inGroup = false) => (
      <tr
        key={r.id}
        className={`${styles.row} ${inGroup ? styles.groupedRow : ""}`}
        data-list-row=""
        data-muted={r.archived ? "" : undefined}
        tabIndex={first ? 0 : -1}
        onClick={() => open(r.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target === e.currentTarget) open(r.id);
        }}
      >
        <td {...sizing.cell("name")}>
          <span className={styles.nameCell}>
            {inGroup ? null : (
              <span className={styles.rowLogo}>
                <Logo name={r.clientName} src={r.clientLogoUrl} size={20} />
              </span>
            )}
            <Tooltip label={inGroup ? r.name : `${r.clientName} / ${r.name}`} ifTruncated>
              <span className={styles.names} data-truncate="">
                {inGroup ? null : <span className={styles.primary}>{r.clientName}</span>}
                <span className={inGroup ? styles.primary : styles.secondary}>{r.name}</span>
              </span>
            </Tooltip>
            {r.openToAll ? (
              <Tooltip label="Open to the whole workspace">
                <span className={styles.flag} role="img" aria-label="Open to the whole workspace">
                  <IconOpenToAll />
                </span>
              </Tooltip>
            ) : null}
          </span>
        </td>
        <td {...sizing.cell("type")}>
          <span className={styles.muted}>{TYPE_LABELS[r.type] ?? r.type}</span>
        </td>
        <td {...sizing.cell("month", tableStyles.numeric)}>
          <MonthCell row={r} seesFees={seesFees} />
        </td>
        {seesFees ? (
          <td {...sizing.cell("fee", tableStyles.numeric)}>
            {r.type === "retainer" && r.monthlyFeeCents !== null && r.monthlyFeeCents > 0 ? money(r.monthlyFeeCents) : null}
          </td>
        ) : null}
        <td {...sizing.cell("last")}>
          <LastEntry date={r.lastEntryOn} today={today} />
        </td>
        {projectGroups.length ? (
          <td {...sizing.cell("groups")}>
            <GroupTags groups={groupsOf(r)} max={2} />
          </td>
        ) : null}
        <td {...sizing.cell("people")}>
          <PeopleStack people={r.people} count={r.peopleCount} />
        </td>
        <td {...sizing.cell("menu")}>
          <RowMenu label={`Actions for ${r.clientName} / ${r.name}`} items={menuFor(r)} />
        </td>
      </tr>
  );

  const columnCount = specs.length;
  const activeClients = clients.filter((c) => !c.archived);

  return (
    <div className={styles.page} ref={pageRef}>
      <div className={styles.stickyHead} ref={headRef}>
        <div className={styles.headRow}>
          <h1 className={styles.title}>Projects</h1>
          {canCreate ? (
            <div className={styles.headActions}>
              <Button variant="primary" icon={<IconAdd />} onClick={() => create?.openProject({ clientId: view.client || undefined })} onPointerEnter={() => create?.preload()}>
                New project
              </Button>
            </div>
          ) : null}
        </div>
        <div className={styles.toolbar} role="search" aria-label="Find projects">
          <SearchField value={view.q} onChange={(q) => setView({ q })} label="Search projects by client or project name" placeholder="Search clients and projects" />
          <Tabs
            aria-label="Project status"
            size="sm"
            value={view.status}
            onChange={(status) => setView({ status })}
            items={STATUS.map((s) => ({ ...s, count: counts[s.value as keyof typeof counts] }))}
          />
          <div className={styles.toolbarGroup}>
            <Select
              size="sm"
              aria-label="Type"
              className={styles.filter}
              value={view.type}
              onChange={(e) => setView({ type: e.target.value })}
              options={[{ value: "", label: "All types" }, ...Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }))]}
            />
            <Select
              size="sm"
              aria-label="Client"
              className={styles.filterWide}
              value={view.client}
              onChange={(e) => setView({ client: e.target.value })}
              options={[
                { value: "", label: "All clients" },
                ...activeClients.map((c) => ({ value: c.id, label: c.name })),
                ...clients.filter((c) => c.archived && c.id === view.client).map((c) => ({ value: c.id, label: `${c.name} (inactive)` })),
              ]}
            />
            {projectGroups.length ? (
              <Select
                size="sm"
                aria-label="Project group"
                className={styles.filter}
                value={view.pgroup}
                onChange={(e) => setView({ pgroup: e.target.value })}
                options={[
                  { value: "", label: "All groups" },
                  ...projectGroups.filter((g) => !g.archived || g.id === view.pgroup).map((g) => ({ value: g.id, label: g.name })),
                ]}
              />
            ) : null}
            <Switch checked={view.mine === "1"} text="My projects" label="Only projects I am on" onChange={(v) => setView({ mine: v ? "1" : "0" })} />
            <span className={styles.hideOnPhone}>
              <Switch checked={grouped} text="Group by client" label="Group by client" onChange={(v) => setView({ byclient: v ? "1" : "0" })} />
            </span>
          </div>
          <div className={styles.toolbarEnd}>
            <span className={styles.count} aria-live="polite">
              {countText(shown.length, "project", "projects")}
            </span>
            {canManageGroups ? (
              <IconButton size="sm" variant="secondary" label="Project groups" icon={<IconGroups size={16} />} onClick={() => setManagingGroups(Date.now())} />
            ) : null}
          </div>
        </div>
      </div>

      {shown.length > 0 ? (
        <SizedTable sizing={sizing} cardClassName={tableStyles.scroller} className={`${tableStyles.table} ${tableStyles.clickable} ${styles.table}`} caption="Projects">
          <thead>
            <tr>
              <SortHead sizing={sizing} col="client" label="Client and project" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <SortHead sizing={sizing} col="type" label="Type" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <SortHead sizing={sizing} col="month" label="Hours" title={monthTitle} numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              {seesFees ? <SortHead sizing={sizing} col="fee" label="Monthly fee" numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} /> : null}
              <SortHead sizing={sizing} col="last" label="Last entry" firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              {projectGroups.length ? <SortHead sizing={sizing} col="groups" label="Groups" sort={view.sort} dir={view.dir as SortDir} onSort={sort} /> : null}
              <SortHead sizing={sizing} col="people" label="People" firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <HeadCell sizing={sizing} col="menu" label="Actions">
                <span className="visually-hidden">Actions</span>
              </HeadCell>
            </tr>
          </thead>
          {grouped ? (
            groups.map((g) => {
              const isCollapsed = collapsed.has(g.id);
              return (
                <tbody key={g.id} onKeyDown={onRowsKeyDown}>
                  <tr className={styles.groupRow}>
                    <th scope="rowgroup" colSpan={columnCount}>
                      <button
                        type="button"
                        className={styles.groupToggle}
                        aria-expanded={!isCollapsed}
                        onClick={() =>
                          setCollapsed((s) => {
                            const next = new Set(s);
                            if (next.has(g.id)) next.delete(g.id);
                            else next.add(g.id);
                            return next;
                          })
                        }
                      >
                        <IconChevronDown size={14} className={styles.groupChevron} />
                        <Logo name={g.name} src={g.logo} size={20} />
                        <span className={styles.groupName}>{g.name}</span>
                        <span className={styles.groupCount}>{g.rows.length}</span>
                      </button>
                    </th>
                  </tr>
                  {isCollapsed ? null : g.rows.map((r) => renderRow(r, r.id === shown[0]?.id, true))}
                </tbody>
              );
            })
          ) : (
            <tbody onKeyDown={onRowsKeyDown}>
              {shown.map((r, i) => renderRow(r, i === 0))}
            </tbody>
          )}
        </SizedTable>
      ) : rows.length === 0 ? (
        <EmptyState
          title="No projects"
          description={canCreate ? "Create a project for a client so people can log time to it." : "Projects appear here once a manager adds you to one."}
          action={
            canCreate ? (
              <Button variant="primary" size="sm" onClick={() => create?.openProject()}>
                New project
              </Button>
            ) : undefined
          }
          footnote={canCreate ? <HelpTextLink topic="setUp" /> : undefined}
        />
      ) : (
        <EmptyState
          title="No matching projects"
          description={
            view.q
              ? `No ${view.status === "all" ? "" : `${view.status} `}project matches "${view.q}"${view.mine === "1" ? " among your projects" : ""}.`
              : "No project matches these filters."
          }
          action={
            <Button variant="secondary" size="sm" onClick={() => setView({ q: "", type: "", client: "", pgroup: "", mine: "0", status: "all" })}>
              Clear filters
            </Button>
          }
        />
      )}

      {editing ? (
        <ProjectDialog
          key={editing.key}
          slug={slug}
          open
          onClose={() => setEditing(null)}
          clients={clients}
          project={{
            id: editing.row.id,
            clientId: editing.row.clientId,
            name: editing.row.name,
            type: editing.row.type as never,
            openToAll: editing.row.openToAll,
            budgetMinutes: editing.row.budgetMinutes,
            budgetCents: editing.row.budgetCents,
            startsOn: editing.row.startsOn,
            endsOn: editing.row.endsOn,
          }}
          canChangeType={role === "owner" || role === "admin"}
          groups={{ all: projectGroups, ids: editing.row.groupIds }}
          teams={{ all: teams, ids: editing.row.teamIds }}
        />
      ) : null}
      {managingGroups !== null ? (
        <ProjectGroupsDialog
          key={managingGroups}
          slug={slug}
          groups={projectGroups}
          projects={rows.filter((r) => !r.archived)}
          onClose={() => setManagingGroups(null)}
          onShow={(id) => {
            setManagingGroups(null);
            setView({ pgroup: id });
          }}
        />
      ) : null}
    </div>
  );
}
