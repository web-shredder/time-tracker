"use client";

import Link from "next/link";
import type { EfficiencyClientRow, EfficiencyReport as Report } from "@/server/reports/efficiency";
import type { ReportOptions } from "@/server/reports/options";
import { costVisibleTo } from "@/domain/reports/cost";
import { EmptyState } from "@/ui/EmptyState";
import { Logo } from "@/ui/Logo";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { SplitBar, ZeroBar } from "../_parts/charts";
import { GroupFilters, MonthRangeControl, ReportQuery, useQueryNav } from "../_parts/controls";
import { rollUpEfficiencyClients } from "@/domain/reports/efficiency";
import { IconButton } from "@/ui/IconButton";
import { IconChevronDown, IconNext } from "@/ui/icons";
import { Switch } from "@/ui/Switch";
import { Tooltip } from "@/ui/Tooltip";
import { Fragment, useState } from "react";
import { entriesHref, hours, money, monthName, percent } from "../_parts/format";
import styles from "../reports.module.css";
import { aiMoney, usageHref } from "../../_usage/format";

type Props = {
  slug: string;
  report: Report;
  options: ReportOptions;
  fromMonth: string;
  toMonth: string;
  today: string;
  /** The project group the report is narrowed to, or "". */
  projectGroup: string;
  /** Parent clients' rows total their children's. */
  rollup: boolean;
};

export function EfficiencyReport(props: Props) {
  return (
    <ReportQuery>
      <Efficiency {...props} />
    </ReportQuery>
  );
}

function monthsName(from: string, to: string) {
  if (from.slice(0, 7) === to.slice(0, 7)) return monthName(from);
  return `${monthName(from)} to ${monthName(to)}`;
}

function Efficiency({ slug, report, options, fromMonth, toMonth, today, projectGroup, rollup }: Props) {
  const { go } = useQueryNav();
  const hasParents = Object.keys(options.groups.clientParents).length > 0;
  const seesCost = costVisibleTo(options.role);
  const { totals, clients, internal } = report;
  const period = monthsName(fromMonth, toMonth);
  const lowest = clients[0];
  const losing = clients.filter((c) => c.marginCents !== null && c.marginCents < 0);

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Efficiency</h1>
          <p className={styles.meta}>{period}</p>
        </div>
        <div className={styles.controls}>
          <GroupFilters projectGroups={options.groups.projectGroups} value={{ pgroup: projectGroup }} />
          {hasParents ? (
            <Switch checked={rollup} onChange={(on) => go({ rollup: on ? "1" : null })} label="Roll up to parent" text="Roll up to parent" />
          ) : null}
          <MonthRangeControl fromMonth={fromMonth} toMonth={toMonth} today={today} />
        </div>
      </header>

      {totals.loggedMinutes === 0 && clients.length === 0 ? (
        <EmptyState title={`No entries in ${period}`} description="Efficiency compares fees with the hours logged. Choose months with entries." />
      ) : (
        <>
          <p className={styles.summary}>
            {lowest && seesCost && lowest.marginPerHourCents !== null ? (
              <>
                <span className={styles.mark}>
                  {losing.length > 0
                    ? `${losing.length} ${losing.length === 1 ? "client" : "clients"} below zero margin`
                    : `Lowest margin per hour: ${lowest.clientName}, ${money(lowest.marginPerHourCents)}`}
                </span>
                .{" "}
              </>
            ) : null}
            <Link className={styles.figureLink} href={entriesHref(slug, totals.filters.billable)}>
              {hours(totals.billableMinutes)}
            </Link>{" "}
            of{" "}
            <Link className={styles.figureLink} href={entriesHref(slug, totals.filters.logged)}>
              {hours(totals.loggedMinutes)}
            </Link>{" "}
            hours logged were billable{totals.billableShare !== null ? `, ${percent(totals.billableShare)}` : ""}.
          </p>

          <section className={styles.section} aria-labelledby="clients-title">
            <div className={styles.sectionHead}>
              <h2 id="clients-title" className={styles.sectionTitle}>
                {seesCost ? "Clients by margin per hour, lowest first" : "Clients by fee per hour, lowest first"}
              </h2>
              <p className={styles.sectionNote}>
                Fees are billed amounts where a month has one, else retainers&apos; standing fees and hourly projects&apos; hours at rate and billable AI usage.{" "}
                {seesCost ? "People cost is hours at each person's cost rate; AI cost is tokens at the AI model prices. Margin subtracts both." : ""}
              </p>
            </div>
            <ClientsTable slug={slug} rows={clients} options={options} seesCost={seesCost} rollup={rollup && hasParents} />
          </section>

          <section className={styles.section} aria-labelledby="internal-title">
            <div className={styles.sectionHead}>
              <h2 id="internal-title" className={styles.sectionTitle}>
                Non-billable hours by internal project
              </h2>
            </div>
            {internal.length === 0 ? (
              <p className={styles.note}>No hours on internal projects in {period}.</p>
            ) : (
              <InternalTable slug={slug} rows={internal} />
            )}
          </section>
        </>
      )}
    </section>
  );
}

/**
 * Client first (180px at least, with its logo); the sort figure keeps its place; cost, margin and
 * the over-allotment figures give way under 1280px.
 */
function clientColumns(seesCost: boolean): ColumnSpec[] {
  const cost = (spec: ColumnSpec): ColumnSpec[] => (seesCost ? [spec] : []);
  return [
    { key: "client", min: 180, sticky: true },
    { key: "hours", width: 96, phoneWidth: 76 },
    { key: "fees", width: 104, hide: "phone" },
    ...cost({ key: "cost", width: 104, hide: "tablet" }),
    ...cost({ key: "aiCost", width: 96, hide: "tablet" }),
    ...cost({ key: "margin", width: 104, hide: "tablet" }),
    ...cost({ key: "bar", width: 112, hide: "narrow" }),
    ...cost({ key: "marginHour", width: 128, phoneWidth: 104 }),
    { key: "rate", width: 104, hide: "phone" },
    { key: "over", width: 152, hide: "wide" },
    ...cost({ key: "overCost", width: 152, hide: "wide" }),
  ];
}

function ClientsTable({
  slug,
  rows: clientRows,
  options,
  seesCost,
  rollup,
}: {
  slug: string;
  rows: EfficiencyClientRow[];
  options: ReportOptions;
  seesCost: boolean;
  rollup: boolean;
}) {
  const logos = new Map(options.clients.map((c) => [c.id, c.logoUrl]));
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const rolled = rollup
    ? rollUpEfficiencyClients(
        clientRows,
        new Map(Object.entries(options.groups.clientParents)),
        new Map(options.clients.map((c) => [c.id, c.name])),
        seesCost,
      )
    : clientRows.map((row) => ({ row, children: [] as EfficiencyClientRow[] }));
  const rows = rolled.map((r) => r.row);
  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const perHour = rows.map((r) => r.marginPerHourCents ?? 0);
  const lo = Math.min(0, ...perHour);
  const hi = Math.max(0, ...perHour);
  const sizing = useColumnSizing(seesCost ? "reports.efficiency.clients.cost" : "reports.efficiency.clients", clientColumns(seesCost));
  const td = sizing.cell;
  const line = (r: EfficiencyClientRow, child: boolean, hasKids: boolean, own: boolean) => (
          <tr key={`${child ? "c" : "p"}-${r.clientId}`} className={child ? styles.childRow : undefined}>
            <td {...td("client")}>
              <span className={styles.nameCell}>
                {hasKids ? (
                  <IconButton
                    size="sm"
                    label={open.has(r.clientId) ? `Hide the clients under ${r.clientName}` : `Show the clients under ${r.clientName}`}
                    aria-expanded={open.has(r.clientId)}
                    icon={open.has(r.clientId) ? <IconChevronDown /> : <IconNext size={14} />}
                    onClick={() => toggle(r.clientId)}
                  />
                ) : null}
                <Logo name={r.clientName} src={logos.get(r.clientId)} colorKey={r.clientId} size={20} />
                <Truncate text={r.clientName} />
                {own ? <span className={styles.ownNote}>own projects</span> : null}
              </span>
            </td>
            <td {...td("hours", styles.num)}>
              <Link className={styles.figureLink} href={entriesHref(slug, r.filters.minutes)}>
                {hours(r.minutes)}
              </Link>
            </td>
            <td {...td("fees", styles.num)}>
              <Tooltip label={feeSourceText(r)} wrap>
                {r.filters.hourly ? (
                  <Link className={styles.figureLink} href={entriesHref(slug, { ...r.filters.minutes, billable: true })}>
                    {money(r.feeCents)}
                  </Link>
                ) : (
                  <span tabIndex={0}>{money(r.feeCents)}</span>
                )}
              </Tooltip>
            </td>
            {seesCost ? (
              <>
                <td {...td("cost", styles.num)}>{r.peopleCostCents !== null ? money(r.peopleCostCents) : null}</td>
                <td {...td("aiCost", styles.num)}>
                  {r.aiRequests > 0 && r.aiCostCents !== null ? (
                    <Link
                      className={styles.figureLink}
                      href={usageHref(slug, { from: r.filters.minutes.from, to: r.filters.minutes.to, client: rollup ? null : r.clientId })}
                    >
                      {aiMoney(r.aiCostCents)}
                    </Link>
                  ) : null}
                </td>
                <td {...td("margin", styles.num)}>
                  {r.marginCents !== null ? <span className={r.marginCents < 0 ? styles.negative : undefined}>{money(r.marginCents)}</span> : null}
                </td>
                <td {...td("bar")}>
                  <ZeroBar
                    value={r.marginPerHourCents}
                    min={lo}
                    max={hi}
                    width={88}
                    label={r.marginPerHourCents === null ? "No hours" : `${money(r.marginPerHourCents)} margin per hour`}
                  />
                </td>
                <td {...td("marginHour", styles.num)}>
                  {r.marginPerHourCents !== null ? (
                    <span className={r.marginPerHourCents < 0 ? styles.negative : undefined}>{money(r.marginPerHourCents)}</span>
                  ) : null}
                </td>
              </>
            ) : null}
            <td {...td("rate", styles.num)}>{r.effectiveHourlyRateCents !== null ? money(r.effectiveHourlyRateCents) : null}</td>
            <td {...td("over", styles.num)}>{r.overAllotmentMinutes > 0 ? hours(r.overAllotmentMinutes) : null}</td>
            {seesCost ? (
              <td {...td("overCost", styles.num)}>
                {r.overAllotmentCostCents !== null && r.overAllotmentCostCents > 0 ? money(r.overAllotmentCostCents) : null}
              </td>
            ) : null}
          </tr>
  );
  return (
    <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption="Clients">
      <thead>
        <tr>
          <HeadCell sizing={sizing} col="client" label="Client">
            Client
          </HeadCell>
          <HeadCell sizing={sizing} col="hours" label="Hours" className={styles.num}>
            Hours
          </HeadCell>
          <HeadCell sizing={sizing} col="fees" label="Fees" className={styles.num}>
            Fees
          </HeadCell>
          {seesCost ? (
            <>
              <HeadCell sizing={sizing} col="cost" label="People cost" className={styles.num}>
                People cost
              </HeadCell>
              <HeadCell sizing={sizing} col="aiCost" label="AI cost" className={styles.num}>
                AI cost
              </HeadCell>
              <HeadCell sizing={sizing} col="margin" label="Margin" className={styles.num}>
                Margin
              </HeadCell>
              <HeadCell sizing={sizing} col="bar" label="Margin per hour bar">
                <span className="visually-hidden">Margin per hour against zero</span>
              </HeadCell>
              <HeadCell sizing={sizing} col="marginHour" label="Margin per hour" className={styles.num} aria-sort="ascending">
                Margin per hour
              </HeadCell>
            </>
          ) : null}
          {/* Without cost the rows sort by fee per hour, lowest first. */}
          <HeadCell sizing={sizing} col="rate" label="Fee per hour" className={styles.num} aria-sort={seesCost ? undefined : "ascending"}>
            Fee per hour
          </HeadCell>
          <HeadCell sizing={sizing} col="over" label="Hours over allotment" className={styles.num}>
            Hours over allotment
          </HeadCell>
          {seesCost ? (
            <HeadCell sizing={sizing} col="overCost" label="Over-allotment cost" className={styles.num}>
              Over-allotment cost
            </HeadCell>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {rolled.map((g) => (
          <Fragment key={g.row.clientId}>
            {line(g.row, false, g.children.length > 0, false)}
            {g.children.length > 0 && open.has(g.row.clientId) ? g.children.map((c) => line(c, true, false, c.clientId === g.row.clientId)) : null}
          </Fragment>
        ))}
      </tbody>
    </SizedTable>
  );
}

const INTERNAL_COLUMNS: ColumnSpec[] = [
  { key: "project", min: 180, sticky: true },
  { key: "client", width: 200, hide: "narrow" },
  { key: "bar", width: 184, hide: "tablet" },
  { key: "hours", width: 160 },
];

function InternalTable({ slug, rows }: { slug: string; rows: Report["internal"] }) {
  const max = Math.max(1, ...rows.map((r) => r.nonBillableMinutes));
  const sizing = useColumnSizing("reports.efficiency.internal", INTERNAL_COLUMNS);
  const td = sizing.cell;
  return (
    <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption="Internal projects">
      <thead>
        <tr>
          <HeadCell sizing={sizing} col="project" label="Project">
            Project
          </HeadCell>
          <HeadCell sizing={sizing} col="client" label="Client">
            Client
          </HeadCell>
          <HeadCell sizing={sizing} col="bar" label="Hours bar">
            <span className="visually-hidden">Non-billable hours against the largest project</span>
          </HeadCell>
          <HeadCell sizing={sizing} col="hours" label="Non-billable hours" className={styles.num}>
            Non-billable hours
          </HeadCell>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.projectId}>
            <td {...td("project")}>
              <Truncate text={r.projectName} />
            </td>
            <td {...td("client")}>
              <Truncate text={r.clientName} />
            </td>
            <td {...td("bar")}>
              <SplitBar total={r.nonBillableMinutes} part={r.nonBillableMinutes} max={max} width={160} label={`${hours(r.nonBillableMinutes)} hours`} />
            </td>
            <td {...td("hours", styles.num)}>
              <Link className={styles.figureLink} href={entriesHref(slug, r.filter)}>
                {hours(r.nonBillableMinutes)}
              </Link>
            </td>
          </tr>
        ))}
      </tbody>
    </SizedTable>
  );
}

/** Where a client's fees came from, for the fees tooltip: "Billed $3,600, standing fees $9,000". */
function feeSourceText(r: EfficiencyClientRow): string {
  const parts = [
    r.feeSources.billed ? `billed ${money(r.feeSources.billed)}` : null,
    r.feeSources.standing ? `standing fees ${money(r.feeSources.standing)}` : null,
    r.feeSources.rate ? `hours at rate ${money(r.feeSources.rate)}` : null,
  ].filter(Boolean);
  if (parts.length === 0) return "No fees in these months";
  const text = parts.join(", ");
  return text[0].toUpperCase() + text.slice(1);
}
