"use client";

import Link from "next/link";
import { useState } from "react";
import type { CapacityCell, CapacityFigures, CapacityPersonRow, CapacityReport as Report, SoldMonth } from "@/server/reports/capacity";
import type { ReportOptions } from "@/server/reports/options";
import { Avatar } from "@/ui/Avatar";
import { EmptyState } from "@/ui/EmptyState";
import { IconNext } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Tabs } from "@/ui/Tabs";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { SoldBar, TargetBar } from "../_parts/charts";
import { GroupFilters, RangeControl, ReportQuery, useQueryNav } from "../_parts/controls";
import { dayName, entriesHref, hours, hoursShort, monthName, percent, rangeName } from "../_parts/format";
import styles from "../reports.module.css";

type Props = {
  slug: string;
  report: Report;
  options: ReportOptions;
  targetPct: number;
  weekStartsOn: 0 | 1;
  /** The team the people rows are narrowed to, or "". */
  team: string;
};

export function CapacityReport(props: Props) {
  return (
    <ReportQuery>
      <Capacity {...props} />
    </ReportQuery>
  );
}

function utilizationOrder(a: CapacityPersonRow, b: CapacityPersonRow) {
  const ua = a.total.utilization;
  const ub = b.total.utilization;
  if (ua === null && ub === null) return a.name.localeCompare(b.name);
  if (ua === null) return 1;
  if (ub === null) return -1;
  return ua - ub || a.name.localeCompare(b.name);
}

function Capacity({ slug, report, options, targetPct, weekStartsOn, team }: Props) {
  const { go } = useQueryNav();
  const target = targetPct / 100;
  const people = [...report.people].sort(utilizationOrder);
  const below = people.filter((p) => p.total.utilization !== null && p.total.utilization < target);
  const counted = people.filter((p) => p.tracksTime);
  const avatars = new Map(options.people.map((p) => [p.id, p.avatarUrl]));
  const ownRowOnly = options.role === "member" || options.role === "manager";
  const sizing = useColumnSizing("reports.capacity", CAPACITY_COLUMNS);

  return (
    // On a very wide report the sold and deliverable months sit beside the people table.
    <section className={`${styles.report} ${styles.capacityLayout}`}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Capacity</h1>
          <p className={styles.meta}>
            {rangeName(report.from, report.to)}, billable target {targetPct}%
          </p>
        </div>
        <div className={styles.controls}>
          <Tabs
            size="sm"
            aria-label="Period"
            value={report.period}
            onChange={(v) => go({ period: v === "month" ? "month" : null })}
            items={[
              { value: "week", label: "Weeks" },
              { value: "month", label: "Months" },
            ]}
          />
          {ownRowOnly ? null : <GroupFilters teams={options.groups.teams} value={{ team }} />}
          <RangeControl from={report.from} to={report.to} today={report.today} weekStartsOn={weekStartsOn} />
        </div>
      </header>

      {people.length === 0 && team ? (
        <EmptyState title="No people on this team" description="No active person on this team has capacity in this range. Add people on the Team screen, or clear the filter." />
      ) : people.length === 0 ? (
        <EmptyState title="No people in this range" description="Capacity counts active people. Invite people on the Team screen, or choose another range." />
      ) : (
        <>
          <p className={styles.summary}>
            {below.length === 0 ? (
              <>
                {ownRowOnly ? "You are" : `All ${counted.length} people are`} at or above the {targetPct}% billable target.
              </>
            ) : ownRowOnly ? (
              <>
                <span className={styles.mark}>You are below the {targetPct}% billable target</span> in this range.
              </>
            ) : (
              <>
                <span className={styles.mark}>
                  {below.length} of {counted.length} people below the {targetPct}% billable target
                </span>
                {below.length < counted.length ? ", listed first." : "."}
              </>
            )}
          </p>

          <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption="Capacity by person">
            <thead>
              <tr>
                <HeadCell sizing={sizing} col="expand" label="Details">
                  <span className="visually-hidden">Details</span>
                </HeadCell>
                <HeadCell sizing={sizing} col="person" label="Person">
                  Person
                </HeadCell>
                <HeadCell sizing={sizing} col="available" label="Available hours" className={styles.num}>
                  Available hours
                </HeadCell>
                <HeadCell sizing={sizing} col="timeOff" label="Time off hours" className={styles.num}>
                  Time off hours
                </HeadCell>
                <HeadCell sizing={sizing} col="logged" label="Logged hours" className={styles.num}>
                  <span className={styles.hidePhone}>Logged hours</span>
                  <span className={styles.phoneOnly}>Logged</span>
                </HeadCell>
                <HeadCell sizing={sizing} col="billable" label="Billable hours" className={styles.num}>
                  Billable hours
                </HeadCell>
                <HeadCell sizing={sizing} col="bar" label="Utilization bar">
                  <span className="visually-hidden">Utilization against the target</span>
                </HeadCell>
                <HeadCell sizing={sizing} col="utilization" label="Utilization" className={styles.num}>
                  Utilization
                </HeadCell>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <PersonRow key={p.memberId} slug={slug} person={p} avatar={avatars.get(p.memberId) ?? null} target={target} report={report} sizing={sizing} />
              ))}
            </tbody>
            {people.length > 1 ? (
              <tfoot>
                <tr>
                  <td {...sizing.cell("expand")} />
                  <td {...sizing.cell("person")}>{team ? "Everyone on the team" : "All people"}</td>
                  <Figures slug={slug} f={report.totals.total} target={target} sizing={sizing} />
                </tr>
              </tfoot>
            ) : null}
          </SizedTable>
          <p className={styles.note}>
            Utilization is billable hours divided by available hours. Available hours are each person&apos;s weekly hours spread over Monday to
            Friday, minus company holidays and time off. The ink line on each bar is the {targetPct}% target.
          </p>
        </>
      )}

      {report.soldVsDeliverable ? (
        <SoldSection slug={slug} months={report.soldVsDeliverable} targetPct={targetPct} options={options} wholeWorkspace={Boolean(team)} />
      ) : null}
    </section>
  );
}

/** Person first (180px at least, with the photo); figures at their width; the bar gives way under 1280px. */
const CAPACITY_COLUMNS: ColumnSpec[] = [
  { key: "expand", width: 36, sticky: true, resizable: false },
  { key: "person", min: 180, sticky: true },
  { key: "available", width: 120, hide: "phone" },
  { key: "timeOff", width: 112, hide: "narrow" },
  { key: "logged", width: 112, phoneWidth: 76 },
  { key: "billable", width: 112, hide: "narrow" },
  { key: "bar", width: 176, hide: "tablet" },
  { key: "utilization", width: 96, phoneWidth: 76 },
];

function Figures({ slug, f, target, bar = true, sizing }: { slug: string; f: CapacityFigures; target: number; bar?: boolean; sizing: ColumnSizing }) {
  const td = sizing.cell;
  return (
    <>
      <td {...td("available", styles.num)}>{hours(f.availableMinutes)}</td>
      <td {...td("timeOff", styles.num)}>
        {f.timeOffMinutes > 0 ? (
          <Link className={styles.figureLink} href={entriesHref(slug, f.filters.timeOff)}>
            {hours(f.timeOffMinutes)}
          </Link>
        ) : null}
      </td>
      <td {...td("logged", styles.num)}>
        <Link className={styles.figureLink} href={entriesHref(slug, f.filters.logged)}>
          {hours(f.loggedMinutes)}
        </Link>
      </td>
      <td {...td("billable", styles.num)}>
        <Link className={styles.figureLink} href={entriesHref(slug, f.filters.billable)}>
          {hours(f.billableMinutes)}
        </Link>
      </td>
      <td {...td("bar")}>
        {bar ? (
          <TargetBar
            share={f.utilization}
            target={target}
            width={152}
            label={f.utilization === null ? "No available hours" : `${percent(f.utilization)} utilization against a ${percent(target)} target`}
          />
        ) : null}
      </td>
      <td {...td("utilization", `${styles.num} ${f.utilization !== null && f.utilization < target ? styles.short : ""}`)}>
        {f.utilization !== null ? percent(f.utilization) : null}
      </td>
    </>
  );
}

function periodLabel(cell: CapacityCell, period: "week" | "month") {
  if (period === "month") return monthName(cell.start, true);
  return `Week of ${dayName(cell.start)}`;
}

function PersonRow({
  slug,
  person,
  avatar,
  target,
  report,
  sizing,
}: {
  slug: string;
  person: CapacityPersonRow;
  avatar: string | null;
  target: number;
  report: Report;
  sizing: ColumnSizing;
}) {
  const td = sizing.cell;
  const [open, setOpen] = useState(false);
  const cells = person.cells.filter((c): c is CapacityCell => c !== null);
  const id = `capacity-${person.memberId}`;
  return (
    <>
      <tr className={open ? styles.openRow : undefined}>
        <td {...td("expand")}>
          {cells.length > 1 ? (
            <button
              type="button"
              className={styles.expand}
              aria-expanded={open}
              aria-controls={id}
              aria-label={`${person.name} by ${report.period}`}
              onClick={() => setOpen((o) => !o)}
            >
              <IconNext size={16} />
            </button>
          ) : null}
        </td>
        <td {...td("person")}>
          <span className={styles.nameCell}>
            <Avatar name={person.name} src={avatar} size={20} />
            <span className={styles.nameStack}>
              <Truncate text={`${person.name}, ${person.tracksTime ? `${hoursShort(person.weeklyCapacityMinutes)} h a week` : "does not track time"}`}>
                {person.name}{" "}
                <span className={`${styles.faint} ${styles.hidePhone}`}>
                  {person.tracksTime ? `${hoursShort(person.weeklyCapacityMinutes)} h a week` : "Does not track time"}
                </span>
              </Truncate>
              <span className={styles.phoneOnly}>
                <TargetBar
                  share={person.total.utilization}
                  target={target}
                  width={120}
                  label={person.total.utilization === null ? "No available hours" : `${percent(person.total.utilization)} utilization against a ${percent(target)} target`}
                />
              </span>
            </span>
          </span>
        </td>
        <Figures slug={slug} f={person.total} target={target} sizing={sizing} />
      </tr>
      {open
        ? cells.map((c, i) => (
            <tr key={c.start} id={i === 0 ? id : undefined} className={styles.childRow}>
              <td {...td("expand")} />
              <td {...td("person")}>{periodLabel(c, report.period)}</td>
              <Figures slug={slug} f={c} target={target} sizing={sizing} />
            </tr>
          ))
        : null}
    </>
  );
}

function differenceWords(m: SoldMonth): string {
  const whole = Math.round(Math.abs(m.differenceMinutes) / 60);
  if (m.differenceMinutes >= 0) return `${whole.toLocaleString("en-US")} ${whole === 1 ? "hour" : "hours"} left to sell`;
  return `${whole.toLocaleString("en-US")} ${whole === 1 ? "hour" : "hours"} oversold`;
}

function SoldSection({
  slug,
  months,
  targetPct,
  options,
  wholeWorkspace,
}: {
  slug: string;
  months: SoldMonth[];
  targetPct: number;
  options: ReportOptions;
  /** A team filter is on: say that these figures are not narrowed to it. */
  wholeWorkspace: boolean;
}) {
  const max = Math.max(1, ...months.map((m) => Math.max(m.soldMinutes, m.deliverableMinutes))) * 1.04;
  const logos = new Map(options.clients.map((c) => [c.id, c.logoUrl]));
  return (
    <section className={`${styles.section} ${styles.soldAside}`} aria-labelledby="sold-title">
      <div className={styles.sectionHead}>
        <h2 id="sold-title" className={styles.sectionTitle}>
          Sold and deliverable hours
        </h2>
        <p className={styles.sectionNote}>
          Deliverable is available hours at the {targetPct}% billable target. Sold is retainer hours plus the remaining budget of dated projects spread
          over their months.{wholeWorkspace ? " These figures are for the whole workspace, not the team." : ""}
        </p>
      </div>
      <div className={styles.card}>
        <div className={styles.soldList}>
          {months.map((m) => (
            <div key={m.month} className={styles.soldRow}>
              <span className={styles.soldMonth}>{monthName(m.month)}</span>
              <SoldBar
                sold={m.soldMinutes}
                deliverable={m.deliverableMinutes}
                max={max}
                width={600}
                label={`${hours(m.soldMinutes)} hours sold of ${hours(m.deliverableMinutes)} deliverable`}
              />
              <span className={styles.soldFigures}>
                <span className={`${styles.soldWords} ${m.differenceMinutes < 0 ? styles.negative : ""}`}>{differenceWords(m)}</span>
                <span className={styles.soldDetail}>
                  {hours(m.soldMinutes)} sold of {hours(m.deliverableMinutes)} deliverable
                </span>
              </span>
              <details className={styles.soldLines}>
                <summary className={styles.textButton}>
                  <IconNext size={14} className={styles.summaryChevron} />
                  {m.lines.length} sold {m.lines.length === 1 ? "project" : "projects"}: {hours(m.retainerMinutes)} retainer and {hours(m.budgetMinutes)} budget hours
                </summary>
                <ul className={styles.lines}>
                  {[...m.lines]
                    .sort((a, b) => b.minutes - a.minutes)
                    .map((l) => (
                      <li key={l.projectId} className={styles.line}>
                        <span className={styles.nameCell}>
                          <Logo name={l.clientName} src={logos.get(l.clientId)} colorKey={l.clientId} size={16} />
                          <span className={styles.nameText}>
                            {l.clientName}, {l.projectName}
                          </span>
                        </span>
                        <span className={styles.soldDetail}>
                          {l.kind === "retainer" ? "Retainer" : `${hours(l.remainingMinutes ?? 0)} of ${hours(l.budgetMinutes ?? 0)} budget left`}
                        </span>
                        {l.kind === "budget" && l.loggedFilter ? (
                          <Link className={`${styles.figureLink} ${styles.lineFigure}`} href={entriesHref(slug, l.loggedFilter)}>
                            {hours(l.minutes)}
                          </Link>
                        ) : (
                          <span className={`${styles.lineFigure} tabular`}>{hours(l.minutes)}</span>
                        )}
                      </li>
                    ))}
                </ul>
              </details>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
