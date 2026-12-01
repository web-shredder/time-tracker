"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteEntry, pickerFor, saveEntry } from "@/server/entries";
import { entryForEdit, timeCsv } from "@/server/reports/actions";
import type { ReportOptions } from "@/server/reports/options";
import type { TimeEntryRow, TimeGroup, TimeGroupBy, TimeReport as Report, TimeSort, UsageGroup, UsageGroups } from "@/server/reports/time";
import { NO_ASANA_TASK } from "@/domain/reports/time";
import { AsanaMark } from "@/ui/AsanaMark";
import { Tooltip } from "@/ui/Tooltip";
import type { Entry, Labels, PickerProject } from "@/server/time-types";
import { zonedToUtc } from "@/domain/zoned";
import { Avatar } from "@/ui/Avatar";
import { EmptyState } from "@/ui/EmptyState";
import { IconButton } from "@/ui/IconButton";
import { IconChevronDown, IconEdit, IconExport, IconNext, IconPrevious } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Tabs } from "@/ui/Tabs";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { useToast } from "@/ui/Toast";
import { EntryDialog, type DialogState, type EntryValues } from "../../time/EntryDialog";
import { SplitBar } from "../_parts/charts";
import { GroupFilters, RangeControl, ReportQuery, useQueryNav } from "../_parts/controls";
import { rollUpToParents } from "@/domain/groups/rollup";
import { Switch } from "@/ui/Switch";
import { dayName, entriesHref, hours, money, percent, rangeName } from "../_parts/format";
import { aiMoney } from "../../_usage/format";
import styles from "../reports.module.css";

type Props = {
  slug: string;
  report: Report;
  /** "Include AI usage" is on. */
  withUsage: boolean;
  options: ReportOptions;
  today: string;
  timezone: string;
  weekStartsOn: 0 | 1;
  view: "groups" | "entries";
  page: number;
  pageSize: number;
  /** Grouped by client with parents' rows totalling their children. */
  rollup: boolean;
};

const GROUP_LABELS: Record<TimeGroupBy, string> = {
  client: "Client",
  project: "Project",
  task: "Task",
  task_group: "Task group",
  person: "Person",
  asana_task: "Asana task",
};

export function TimeReport(props: Props) {
  return (
    <ReportQuery>
      <Time {...props} />
    </ReportQuery>
  );
}

function Time({ slug, report, options, today, timezone, weekStartsOn, view, page, pageSize, rollup, withUsage }: Props) {
  const { go } = useQueryNav();
  const toast = useToast();
  const [exporting, startExport] = useTransition();
  const { filter, groups, entries, moneyVisible } = report;
  const totals = groups.totals;
  const canFilterPeople = options.role !== "member";

  function exportCsv() {
    startExport(async () => {
      const res = await timeCsv(slug, filter, { sort: entries.sort, desc: entries.desc });
      if (!res.ok) {
        toast.show({ message: res.error, tone: "error" });
        return;
      }
      const url = URL.createObjectURL(new Blob([res.csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  const one = (ids?: string[]) => (ids && ids.length === 1 ? ids[0] : "");
  const hasParents = Object.keys(options.groups.clientParents).length > 0;
  const clientId = one(filter.clientIds);
  const projects = options.projects.filter((p) => !clientId || p.clientId === clientId);

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Time</h1>
          <p className={styles.meta}>{rangeName(filter.from, filter.to)}</p>
        </div>
        <div className={styles.controls}>
          <RangeControl from={filter.from} to={filter.to} today={today} weekStartsOn={weekStartsOn} />
          <IconButton
            size="sm"
            variant="secondary"
            label="Export these entries as CSV"
            icon={<IconExport size={16} />}
            loading={exporting}
            onClick={exportCsv}
          />
        </div>
      </header>

      <div className={styles.filters} role="group" aria-label="Filters">
        <Select
          size="sm"
          aria-label="Client"
          className={styles.filter}
          value={clientId}
          options={[{ value: "", label: "All clients" }, ...options.clients.map((c) => ({ value: c.id, label: c.inactive ? `${c.name} (inactive)` : c.name }))]}
          onChange={(e) => go({ client: e.target.value || null, project: null })}
        />
        <Select
          size="sm"
          aria-label="Project"
          className={styles.filter}
          value={one(filter.projectIds)}
          options={[{ value: "", label: "All projects" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(e) => go({ project: e.target.value || null })}
        />
        <Select
          size="sm"
          aria-label="Task"
          className={styles.filterNarrow}
          value={one(filter.taskIds)}
          options={[{ value: "", label: "All tasks" }, ...options.tasks.map((t) => ({ value: t.id, label: t.name }))]}
          onChange={(e) => go({ task: e.target.value || null })}
        />
        {canFilterPeople ? (
          <Select
            size="sm"
            aria-label="Person"
            className={styles.filter}
            value={one(filter.memberIds)}
            options={[{ value: "", label: "All people" }, ...options.people.map((p) => ({ value: p.id, label: p.name }))]}
            onChange={(e) => go({ person: e.target.value || null })}
          />
        ) : null}
        <Select
          size="sm"
          aria-label="Billable"
          className={styles.filterNarrow}
          value={filter.billable === undefined ? "" : filter.billable ? "yes" : "no"}
          options={[
            { value: "", label: "All entries" },
            { value: "yes", label: "Billable" },
            { value: "no", label: "Non-billable" },
          ]}
          onChange={(e) => go({ billable: e.target.value || null })}
        />
        <Select
          size="sm"
          aria-label="Asana task"
          className={styles.filterNarrow}
          value={filter.asana ?? ""}
          options={[
            { value: "", label: "Any Asana task" },
            { value: "with", label: "With an Asana task" },
            { value: "without", label: "Without an Asana task" },
          ]}
          onChange={(e) => go({ asana: e.target.value || null, asanatask: null })}
        />
        <GroupFilters
          teams={canFilterPeople ? options.groups.teams : undefined}
          projectGroups={options.groups.projectGroups}
          taskGroups={options.groups.taskGroups}
          value={{ team: one(filter.teamIds), pgroup: one(filter.projectGroupIds), taskgroup: one(filter.taskGroupIds) }}
        />
        {filter.projectTypes ? (
          <button type="button" className={styles.textButton} onClick={() => go({ type: null })}>
            Clear project type filter
          </button>
        ) : null}
      </div>

      <div className={styles.totals}>
        <span className={styles.total}>
          <Link className={`${styles.totalValue} ${styles.figureLink}`} href={entriesHref(slug, totals.filter)}>
            {hours(totals.minutes)}
          </Link>
          <span className={styles.totalLabel}>hours logged</span>
        </span>
        <span className={styles.total}>
          <Link className={`${styles.totalValue} ${styles.figureLink}`} href={entriesHref(slug, totals.billableFilter)}>
            {hours(totals.billableMinutes)}
          </Link>
          <span className={styles.totalLabel}>
            billable hours{totals.minutes > 0 ? `, ${percent(totals.billableMinutes / totals.minutes)} of logged` : ""}
          </span>
        </span>
        {moneyVisible && totals.billableAmountCents !== null ? (
          <span className={styles.total}>
            <Link className={`${styles.totalValue} ${styles.figureLink}`} href={entriesHref(slug, totals.billableFilter)}>
              {money(totals.billableAmountCents)}
            </Link>
            <span className={styles.totalLabel}>billable amount</span>
          </span>
        ) : null}
      </div>

      <div className={styles.head}>
        <Tabs
          size="sm"
          aria-label="Time report view"
          value={view}
          onChange={(v) => go({ view: v === "entries" ? "entries" : null })}
          items={[
            { value: "groups", label: "Groups" },
            { value: "entries", label: "Entries", count: entries.total },
          ]}
        />
        {view === "groups" ? (
          <div className={styles.groupControls}>
            <span className={styles.filterLabel}>Group by</span>
            <Select
              size="sm"
              aria-label="Group by"
              className={styles.filterNarrow}
              value={groups.groupBy}
              options={Object.entries(GROUP_LABELS).map(([value, label]) => ({ value, label }))}
              onChange={(e) => go({ group: e.target.value, then: groups.thenBy === e.target.value ? null : groups.thenBy })}
            />
            {rollup ? null : <span className={styles.filterLabel}>then by</span>}
            {rollup ? null : <Select
              size="sm"
              aria-label="Then by"
              className={styles.filterNarrow}
              value={groups.thenBy ?? ""}
              options={[
                { value: "", label: "Nothing" },
                ...Object.entries(GROUP_LABELS)
                  .filter(([value]) => value !== groups.groupBy)
                  .map(([value, label]) => ({ value, label })),
              ]}
              onChange={(e) => go({ then: e.target.value || null })}
            />}
            <Switch
              checked={withUsage}
              onChange={(on) => go({ usage: on ? "1" : null })}
              label="Include AI usage"
              text="Include AI usage"
            />
            {groups.groupBy === "client" && hasParents ? (
              <Switch
                checked={rollup}
                onChange={(on) => go({ rollup: on ? "1" : null, then: null })}
                label="Roll up to parent"
                text="Roll up to parent"
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {totals.minutes === 0 ? (
        <EmptyState
          title={`No entries from ${rangeName(filter.from, filter.to)}`}
          description="No entries match this range and these filters. Choose a longer range or clear a filter."
        />
      ) : view === "groups" ? (
        <GroupsTable slug={slug} report={report} options={options} rollup={rollup && groups.groupBy === "client"} />
      ) : (
        <EntriesTable slug={slug} report={report} options={options} page={page} pageSize={pageSize} timezone={timezone} />
      )}
      {view === "groups" && withUsage && report.usage ? (
        <UsageSection slug={slug} usage={report.usage} groupBy={groups.groupBy} costVisible={report.costVisible} options={options} />
      ) : null}
    </section>
  );
}

function GroupMark({ group, options }: { group: TimeGroup; options: ReportOptions }) {
  if (group.by === "client") {
    const c = options.clients.find((x) => x.id === group.key);
    return <Logo name={group.label} src={c?.logoUrl} colorKey={group.key} size={20} />;
  }
  if (group.by === "project") {
    const p = options.projects.find((x) => x.id === group.key);
    const c = options.clients.find((x) => x.id === p?.clientId);
    return <Logo name={c?.name ?? group.label} src={c?.logoUrl} colorKey={c?.id} size={20} />;
  }
  if (group.by === "person") {
    const p = options.people.find((x) => x.id === group.key);
    return <Avatar name={group.label} src={p?.avatarUrl} size={20} />;
  }
  if (group.by === "asana_task" && group.key !== NO_ASANA_TASK) return <AsanaMark size={14} />;
  return null;
}

/** The AI usage list behind a usage figure. */
function usageHref(slug: string, link: Record<string, string>): string {
  return `/w/${slug}/time/usage?${new URLSearchParams(link).toString()}`;
}

function tokens(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * AI usage beside the hours: the usage entries that pass the same filters, grouped the same way,
 * with requests and tokens instead of hours, never added to the hour totals. Cost for the owner.
 */
function UsageSection({ slug, usage, groupBy, costVisible, options }: { slug: string; usage: UsageGroups; groupBy: TimeGroupBy; costVisible: boolean; options: ReportOptions }) {
  const sizing = useColumnSizing(costVisible ? "reports.time.usage.cost" : "reports.time.usage", [
    { key: "name", min: 180, sticky: true },
    { key: "requests", width: 104, phoneWidth: 84 },
    { key: "input", width: 136, phoneWidth: 112 },
    { key: "output", width: 136, phoneWidth: 112, hide: "phone" },
    { key: "cached", width: 136, hide: "tablet" },
    ...(costVisible ? ([{ key: "cost", width: 112, hide: "phone" }] satisfies ColumnSpec[]) : []),
  ]);
  const td = sizing.cell;
  const fig = (n: number, link: Record<string, string>) => (
    <Link className={styles.figureLink} href={usageHref(slug, link)}>
      {tokens(n)}
    </Link>
  );
  const row = (g: UsageGroup, child: boolean) => (
    <tr key={`${child ? "c" : "g"}-${JSON.stringify(g.link)}`} className={`${styles.groupRow} ${child ? styles.childRow : ""}`}>
      <td {...td("name")}>
        <span className={styles.nameCell}>
          <GroupMark group={{ by: g.by, key: g.key, label: g.label } as TimeGroup} options={options} />
          <Truncate text={g.label} />
        </span>
      </td>
      <td {...td("requests", styles.num)}>{fig(g.requests, g.link)}</td>
      <td {...td("input", styles.num)}>{fig(g.inputTokens, g.link)}</td>
      <td {...td("output", styles.num)}>{fig(g.outputTokens, g.link)}</td>
      <td {...td("cached", styles.num)}>{g.cachedInputTokens > 0 ? fig(g.cachedInputTokens, g.link) : null}</td>
      {costVisible ? <td {...td("cost", styles.num)}>{g.costCents !== null ? aiMoney(g.costCents) : null}</td> : null}
    </tr>
  );
  return (
    <section className={styles.section} aria-labelledby="time-usage">
      <div className={styles.sectionHead}>
        <h2 id="time-usage" className={styles.sectionTitle}>
          AI usage by {lowerLabel(GROUP_LABELS[groupBy])}
        </h2>
        <p className={styles.sectionNote}>Usage entries with the same filters. Tokens are not added to the hours above.</p>
      </div>
      {usage.groups.length === 0 ? (
        <EmptyState title="No AI usage" description="No usage entries match this range and these filters." />
      ) : (
        <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption={`AI usage by ${lowerLabel(GROUP_LABELS[groupBy])}`}>
          <thead>
            <tr>
              <HeadCell sizing={sizing} col="name" label={GROUP_LABELS[groupBy]}>
                {GROUP_LABELS[groupBy]}
              </HeadCell>
              <HeadCell sizing={sizing} col="requests" label="Requests" className={styles.num}>
                Requests
              </HeadCell>
              <HeadCell sizing={sizing} col="input" label="Tokens in" className={styles.num}>
                Tokens in
              </HeadCell>
              <HeadCell sizing={sizing} col="output" label="Tokens out" className={styles.num}>
                Tokens out
              </HeadCell>
              <HeadCell sizing={sizing} col="cached" label="Cached tokens in" className={styles.num}>
                Cached in
              </HeadCell>
              {costVisible ? (
                <HeadCell sizing={sizing} col="cost" label="Cost" className={styles.num}>
                  Cost
                </HeadCell>
              ) : null}
            </tr>
          </thead>
          <tbody>{usage.groups.flatMap((g) => [row(g, false), ...g.children.map((c) => row(c, true))])}</tbody>
          <tfoot>
            <tr>
              <td {...td("name")}>Total</td>
              <td {...td("requests", styles.num)}>{fig(usage.totals.requests, usage.totals.link)}</td>
              <td {...td("input", styles.num)}>{fig(usage.totals.inputTokens, usage.totals.link)}</td>
              <td {...td("output", styles.num)}>{fig(usage.totals.outputTokens, usage.totals.link)}</td>
              <td {...td("cached", styles.num)}>{usage.totals.cachedInputTokens > 0 ? tokens(usage.totals.cachedInputTokens) : null}</td>
              {costVisible ? <td {...td("cost", styles.num)}>{usage.totals.costCents !== null ? aiMoney(usage.totals.costCents) : null}</td> : null}
            </tr>
          </tfoot>
        </SizedTable>
      )}
    </section>
  );
}

/**
 * Client rows rolled up to their parents: a parent's row totals its own row and its children's,
 * and holds them as its children, the parent's own row first. Amounts add the rounded client
 * amounts.
 */
function rolledGroups(report: Report, options: ReportOptions): (TimeGroup & { own?: boolean })[] {
  const parentOf = new Map(Object.entries(options.groups.clientParents));
  const names = new Map(options.clients.map((c) => [c.id, c.name]));
  const byKey = new Map(report.groups.groups.map((g) => [g.key, g]));
  const rolled = rollUpToParents(
    report.groups.groups.map((g) => ({
      key: g.key,
      label: g.label,
      figures: { minutes: g.minutes, billableMinutes: g.billableMinutes, billableAmountCents: g.billableAmountCents },
    })),
    parentOf,
    names,
  );
  return rolled.map((r) => {
    if (r.children.length === 0) return byKey.get(r.key)!;
    const clientIds = r.children.map((c) => c.key);
    const filter = { ...report.filter, clientIds };
    return {
      by: "client" as const,
      key: r.key,
      label: r.label,
      minutes: r.figures.minutes ?? 0,
      billableMinutes: r.figures.billableMinutes ?? 0,
      billableAmountCents: r.figures.billableAmountCents,
      filter,
      billableFilter: { ...filter, billable: true },
      children: r.children.map((c) => ({ ...byKey.get(c.key)!, children: [], own: c.key === r.key })),
    };
  });
}

function GroupsTable({ slug, report, options, rollup }: { slug: string; report: Report; options: ReportOptions; rollup: boolean }) {
  const router = useRouter();
  const { groups, moneyVisible } = report;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const top: (TimeGroup & { own?: boolean })[] = rollup ? rolledGroups(report, options) : groups.groups;
  const max = Math.max(1, ...top.map((g) => g.minutes));
  const sizing = useColumnSizing(moneyVisible ? "reports.time.groups.money" : "reports.time.groups", [
    { key: "name", min: 180, sticky: true },
    { key: "hours", width: 112, phoneWidth: 76 },
    { key: "billable", width: 120, phoneWidth: 104 },
    { key: "bar", width: 184, hide: "tablet" },
    { key: "share", width: 104, hide: "narrow" },
    ...(moneyVisible ? ([{ key: "amount", width: 136, hide: "phone" }] satisfies ColumnSpec[]) : []),
  ]);
  const td = sizing.cell;
  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const row = (g: TimeGroup & { own?: boolean }, child: boolean) => (
    <tr
      key={`${child ? "c" : "g"}-${g.key}-${g.filter.clientIds?.join()}-${g.filter.projectIds?.join()}-${g.filter.taskIds?.join()}-${g.filter.memberIds?.join()}`}
      className={`${styles.groupRow} ${child ? styles.childRow : ""}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a")) return;
        router.push(entriesHref(slug, g.filter));
      }}
    >
      <td {...td("name")}>
        <span className={styles.nameCell}>
          {rollup && !child && g.children.length > 0 ? (
            <IconButton
              size="sm"
              label={open.has(g.key) ? `Hide the clients under ${g.label}` : `Show the clients under ${g.label}`}
              aria-expanded={open.has(g.key)}
              icon={open.has(g.key) ? <IconChevronDown /> : <IconNext size={14} />}
              onClick={(e) => {
                // Expanding stays on the report; the row itself opens the entries.
                e.stopPropagation();
                toggle(g.key);
              }}
            />
          ) : null}
          <GroupMark group={g} options={options} />
          <Truncate text={g.label} />
          {g.own ? <span className={styles.ownNote}>own projects</span> : null}
        </span>
      </td>
      <td {...td("hours", styles.num)}>
        <Link className={styles.figureLink} href={entriesHref(slug, g.filter)}>
          {hours(g.minutes)}
        </Link>
      </td>
      <td {...td("billable", styles.num)}>
        <Link className={styles.figureLink} href={entriesHref(slug, g.billableFilter)}>
          {hours(g.billableMinutes)}
        </Link>
      </td>
      <td {...td("bar")}>
        {child ? null : (
          <SplitBar
            total={g.minutes}
            part={g.billableMinutes}
            max={max}
            width={160}
            label={`${hours(g.minutes)} hours, ${hours(g.billableMinutes)} billable`}
          />
        )}
      </td>
      <td {...td("share", styles.num)}>{g.minutes > 0 ? percent(g.billableMinutes / g.minutes) : null}</td>
      {moneyVisible ? <td {...td("amount", styles.num)}>{g.billableAmountCents !== null ? money(g.billableAmountCents) : null}</td> : null}
    </tr>
  );
  return (
    <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption={`Hours by ${lowerLabel(GROUP_LABELS[groups.groupBy])}`}>
      <thead>
        <tr>
          <HeadCell sizing={sizing} col="name" label={GROUP_LABELS[groups.groupBy]}>
            {GROUP_LABELS[groups.groupBy]}
          </HeadCell>
          <HeadCell sizing={sizing} col="hours" label="Hours" className={styles.num}>
            Hours
          </HeadCell>
          <HeadCell sizing={sizing} col="billable" label="Billable hours" className={styles.num}>
            Billable hours
          </HeadCell>
          <HeadCell sizing={sizing} col="bar" label="Hours bar">
            <span className="visually-hidden">Hours, billable part darker</span>
          </HeadCell>
          <HeadCell sizing={sizing} col="share" label="Billable share" className={styles.num}>
            Billable share
          </HeadCell>
          {moneyVisible ? (
            <HeadCell sizing={sizing} col="amount" label="Billable amount" className={styles.num}>
              Billable amount
            </HeadCell>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {top.flatMap((g) => [row(g, false), ...(rollup && !open.has(g.key) ? [] : g.children.map((c) => row(c, true)))])}
      </tbody>
      <tfoot>
        <tr>
          <td {...td("name")}>Total</td>
          <td {...td("hours", styles.num)}>{hours(groups.totals.minutes)}</td>
          <td {...td("billable", styles.num)}>{hours(groups.totals.billableMinutes)}</td>
          <td {...td("bar")} />
          <td {...td("share", styles.num)}>{groups.totals.minutes > 0 ? percent(groups.totals.billableMinutes / groups.totals.minutes) : null}</td>
          {moneyVisible ? (
            <td {...td("amount", styles.num)}>{groups.totals.billableAmountCents !== null ? money(groups.totals.billableAmountCents) : null}</td>
          ) : null}
        </tr>
      </tfoot>
    </SizedTable>
  );
}

/**
 * The entry list's columns. The client and the note share the free space; the note, the task
 * and the amount give way under 1280px. Date and person hold their place while the list
 * scrolls sideways.
 */
const SORT_LABELS: { col: string; key: TimeSort | null; label: string; num?: boolean; spec: Omit<ColumnSpec, "key"> }[] = [
  { col: "date", key: "date", label: "Date", spec: { width: 76, sticky: true } },
  { col: "person", key: "person", label: "Person", spec: { width: 160, min: 120, sticky: true, hide: "phone" } },
  { col: "client", key: "client", label: "Client", spec: { min: 150 } },
  { col: "project", key: "project", label: "Project", spec: { width: 160, min: 120, hide: "phone" } },
  { col: "task", key: "task", label: "Task", spec: { width: 112, min: 96, hide: "tablet" } },
  { col: "note", key: null, label: "Note", spec: { min: 150, hide: "tablet" } },
  { col: "minutes", key: "minutes", label: "Hours", num: true, spec: { width: 72 } },
];

function canEdit(row: TimeEntryRow, options: ReportOptions): boolean {
  if (options.role === "owner" || options.role === "admin") return true;
  if (row.memberId === options.memberId) return true;
  return options.role === "manager" && options.managedProjectIds.includes(row.projectId);
}

function EntriesTable({
  slug,
  report,
  options,
  page,
  pageSize,
  timezone,
}: {
  slug: string;
  report: Report;
  options: ReportOptions;
  page: number;
  pageSize: number;
  timezone: string;
}) {
  const { go } = useQueryNav();
  const router = useRouter();
  const toast = useToast();
  const { entries, moneyVisible } = report;
  const [dialog, setDialog] = useState<{ state: DialogState; entry: Entry; projects: PickerProject[]; labels: Labels; notesRequired: boolean } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const logos = new Map(options.clients.map((c) => [c.id, c.logoUrl]));
  const avatars = new Map(options.people.map((p) => [p.id, p.avatarUrl]));
  const first = entries.total === 0 ? 0 : entries.offset + 1;
  const last = entries.offset + entries.rows.length;
  const pages = Math.max(1, Math.ceil(entries.total / pageSize));

  async function open(row: TimeEntryRow) {
    setOpening(row.id);
    const [res, picker] = await Promise.all([entryForEdit(slug, row.id), pickerFor(slug, row.memberId)]);
    setOpening(null);
    if (!res.ok) return void toast.show({ message: res.error, tone: "error" });
    if (!picker.ok) return void toast.show({ message: picker.error, tone: "error" });
    const e = res.entry;
    setDialog({
      entry: e,
      projects: picker.projects,
      labels: picker.labels,
      notesRequired: res.notesRequired,
      state: { entry: e, projectId: e.projectId, taskId: e.taskId, date: e.entryDate, minutes: e.minutes, start: e.start, note: e.note },
    });
  }

  async function write(values: EntryValues, id: string | undefined, memberId: string) {
    const res = await saveEntry(slug, {
      id,
      memberId,
      projectId: values.projectId,
      taskId: values.taskId,
      entryDate: values.entryDate,
      minutes: values.minutes,
      note: values.note,
      ...(values.start !== null && values.end !== null
        ? {
            startsAt: zonedToUtc(values.entryDate, values.start, timezone),
            endsAt: zonedToUtc(values.entryDate, values.end, timezone),
          }
        : {}),
    });
    if (!res.ok) {
      toast.show({ message: res.error, tone: "error" });
      return false;
    }
    router.refresh();
    return true;
  }

  const sizing = useColumnSizing(moneyVisible ? "reports.time.entries.money" : "reports.time.entries", [
    ...SORT_LABELS.map((s) => ({ key: s.col, ...s.spec })),
    ...(moneyVisible ? ([{ key: "amount", width: 96, hide: "tablet" }] satisfies ColumnSpec[]) : []),
    { key: "edit", width: 44, resizable: false },
  ]);
  const td = sizing.cell;

  const sortHeader = (s: (typeof SORT_LABELS)[number]) => {
    if (!s.key) return s.label;
    const active = entries.sort === s.key;
    return (
      <button
        type="button"
        className={styles.sortButton}
        data-active={active ? "" : undefined}
        aria-label={`Sort by ${s.label.toLowerCase()}${active ? (entries.desc ? ", descending" : ", ascending") : ""}`}
        onClick={() => go({ sort: s.key === "date" ? null : s.key, dir: active && entries.desc ? "asc" : null })}
      >
        {s.label}
        {active ? <span aria-hidden="true">{entries.desc ? "↓" : "↑"}</span> : null}
      </button>
    );
  };

  return (
    <SizedTable
      sizing={sizing}
      cardClassName={styles.card}
      className={styles.table}
      caption="Entries"
      after={
        <>
          <Pager first={first} last={last} total={entries.total} totalMinutes={entries.totalMinutes} page={page} pages={pages} />
          <EntryDialog
            state={dialog?.state ?? null}
            projects={dialog?.projects ?? []}
            projectLabel={(id) => dialog?.labels.projects[id] ?? null}
            notesRequired={dialog?.notesRequired ?? true}
            onClose={() => setDialog(null)}
            onSave={(values, entry) => {
              if (!dialog) return;
              const memberId = dialog.entry.memberId;
              setDialog(null);
              void write(values, entry?.id, memberId).then((ok) => ok && toast.show({ message: "Entry saved." }));
            }}
            onDuplicate={(values) => {
              if (!dialog) return;
              const memberId = dialog.entry.memberId;
              setDialog(null);
              void write(values, undefined, memberId).then((ok) => ok && toast.show({ message: "Entry duplicated." }));
            }}
            onDelete={(entry) => {
              setDialog(null);
              void deleteEntry(slug, entry.id).then((res) => {
                if (!res.ok) toast.show({ message: res.error, tone: "error" });
                else {
                  toast.show({ message: "Entry deleted." });
                  router.refresh();
                }
              });
            }}
          />
        </>
      }
    >
        <thead>
          <tr>
            {SORT_LABELS.map((s) => (
              <HeadCell
                key={s.col}
                sizing={sizing}
                col={s.col}
                label={s.label}
                className={s.num ? styles.num : undefined}
                aria-sort={s.key && entries.sort === s.key ? (entries.desc ? "descending" : "ascending") : undefined}
              >
                {sortHeader(s)}
              </HeadCell>
            ))}
            {moneyVisible ? (
              <HeadCell sizing={sizing} col="amount" label="Amount" className={styles.num}>
                Amount
              </HeadCell>
            ) : null}
            <HeadCell sizing={sizing} col="edit" label="Edit">
              <span className="visually-hidden">Edit</span>
            </HeadCell>
          </tr>
        </thead>
        <tbody>
          {entries.rows.map((r) => (
            <tr key={r.id}>
              <td {...td("date", "tabular")}>{dayName(r.date)}</td>
              <td {...td("person")}>
                <span className={styles.nameCell}>
                  <Avatar name={r.memberName} src={avatars.get(r.memberId)} size={20} />
                  <Truncate text={r.memberName} />
                </span>
              </td>
              <td {...td("client")}>
                <span className={styles.nameCell}>
                  <Logo name={r.clientName} src={logos.get(r.clientId)} colorKey={r.clientId} size={20} />
                  <Truncate text={r.clientName} />
                </span>
              </td>
              <td {...td("project")}>
                <Truncate text={r.projectName} />
              </td>
              <td {...td("task")}>
                <Truncate text={r.taskName} />
              </td>
              <td {...td("note", styles.noteCell)}>
                {r.asanaTaskGid ? (
                  <span className={styles.nameCell}>
                    <Tooltip label={`Open the Asana task ${r.asanaTaskName ?? ""}`.trim()}>
                      <a
                        href={`https://app.asana.com/0/0/${r.asanaTaskGid}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open the Asana task ${r.asanaTaskName ?? ""}`.trim()}
                        style={{ display: "inline-flex", flex: "none" }}
                      >
                        <AsanaMark size={14} />
                      </a>
                    </Tooltip>
                    {r.note ? <Truncate text={r.note} /> : null}
                  </span>
                ) : r.note ? (
                  <Truncate text={r.note} />
                ) : null}
              </td>
              <td {...td("minutes", styles.num)}>{hours(r.minutes)}</td>
              {moneyVisible ? (
                <td {...td("amount", styles.num)}>{r.billable && r.billableAmountCents !== null ? money(r.billableAmountCents) : null}</td>
              ) : null}
              <td {...td("edit", styles.actionCell)}>
                {canEdit(r, options) ? (
                  <span className={styles.rowEdit}>
                    <IconButton
                      size="sm"
                      label={`Edit entry from ${dayName(r.date)}`}
                      icon={<IconEdit size={16} />}
                      loading={opening === r.id}
                      onClick={() => void open(r)}
                    />
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
    </SizedTable>
  );
}

/** Under the entry list: the range shown and the page buttons. */
function Pager({ first, last, total, totalMinutes, page, pages }: { first: number; last: number; total: number; totalMinutes: number; page: number; pages: number }) {
  const { go } = useQueryNav();
  return (
      <div className={styles.pager}>
        <span className="tabular">
          {first} to {last} of {total} {total === 1 ? "entry" : "entries"}, {hours(totalMinutes)} hours
        </span>
        {pages > 1 ? (
          <span className={styles.pagerButtons}>
            <IconButton
              size="sm"
              variant="secondary"
              label="Previous page"
              icon={<IconPrevious size={16} />}
              disabled={page <= 1}
              onClick={() => go({ page: page - 1 > 1 ? String(page - 1) : null }, { keep: true })}
            />
            <IconButton
              size="sm"
              variant="secondary"
              label="Next page"
              icon={<IconNext size={16} />}
              disabled={page >= pages}
              onClick={() => go({ page: String(page + 1) }, { keep: true })}
            />
          </span>
        ) : null}
      </div>
  );
}

/** A group label for the middle of a heading: lower case, except a product name such as Asana. */
function lowerLabel(label: string): string {
  return label.toLowerCase().replace(/\basana\b/g, "Asana");
}
