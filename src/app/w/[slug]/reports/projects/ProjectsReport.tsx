"use client";

// Reports, Projects: each active fixed-fee and hourly project's hours to date against its hours
// budget, sorted so the projects that need a decision lead, as the Retainers report sorts
// retainers. The sentence above the table counts them and each part filters the table.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import type { ProjectReportRow, ProjectsReport as Report, ProjectStatus } from "@/server/reports/projects";
import { projectBudgetDetail, setProjectBudget, type DetailChange, type DetailLine, type DetailWeek } from "@/server/project-budgets";
import type { ReportOptions } from "@/server/reports/options";
import { costVisibleTo } from "@/domain/reports/cost";
import { estimateRateLabel } from "@/domain/projects/budget";
import { PROJECT_STATUS_ORDER } from "@/domain/reports/projects";
import { buttonClass } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { IconButton } from "@/ui/IconButton";
import { IconEdit, IconNext } from "@/ui/icons";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { Logo } from "@/ui/Logo";
import { Tooltip } from "@/ui/Tooltip";
import { useToast } from "@/ui/Toast";
import { TYPE_LABELS } from "../../_manage/shared";
import { BudgetDialog } from "../../_budget/BudgetDialog";
import { budgetValues } from "../../_budget/BudgetFields";
import { feeSourceWord, PROJECT_STATUS, ProjectStatusLabel } from "../../_budget/status";
import { UseBar } from "../_parts/charts";
import { GroupFilters, ReportQuery, useQueryNav } from "../_parts/controls";
import { dayName, entriesHref, hours, hoursShort, money, percent, rangeName } from "../_parts/format";
import { LineList } from "../retainers/RetainersReport";
import styles from "../reports.module.css";
import own from "./projects.module.css";

type Props = {
  slug: string;
  report: Report;
  options: ReportOptions;
  status: ProjectStatus | null;
  /** The project group the report is narrowed to, or "". */
  projectGroup: string;
};

export function ProjectsReport(props: Props) {
  return (
    <ReportQuery>
      <Projects {...props} />
    </ReportQuery>
  );
}

/**
 * Columns: the client takes the free space; figures keep their width. By the table card's width
 * the project and type move under the client name first (under 1360px), then the bar and dates
 * give way (under 1180px), then the fee and fee per hour (under 1040px) and margin (under 840px);
 * a hidden figure moves into the row's detail.
 */
function projectColumns(seesCost: boolean): ColumnSpec[] {
  return [
    { key: "expand", width: 36, sticky: true, resizable: false },
    { key: "client", min: 180, sticky: true },
    { key: "project", min: 150, hide: "wide" },
    { key: "type", width: 84, hide: "wide" },
    { key: "status", width: 144, hide: "phone" },
    { key: "hours", width: 144, phoneWidth: 136, min: 96 },
    { key: "bar", width: 140, hide: "desktop" },
    { key: "dates", width: 116, hide: "desktop" },
    { key: "fee", width: 104, hide: "tablet" },
    { key: "rate", width: 92, hide: "tablet" },
    ...(seesCost ? ([{ key: "margin", width: 92, hide: "narrow" }] satisfies ColumnSpec[]) : []),
    { key: "action", width: 40, resizable: false },
  ];
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Oct 1 to Dec 31, 2026", "Ends Dec 31, 2026", "From Oct 1, 2026", or null. */
export function datesText(startsOn: string | null, endsOn: string | null): string | null {
  if (startsOn && endsOn) return rangeName(startsOn, endsOn);
  if (endsOn) return `Ends ${dayName(endsOn)}, ${endsOn.slice(0, 4)}`;
  if (startsOn) return `From ${dayName(startsOn)}, ${startsOn.slice(0, 4)}`;
  return null;
}

/** The end date, the decision date, with the start under it in small text. */
function Dates({ startsOn, endsOn }: { startsOn: string | null; endsOn: string | null }) {
  if (!startsOn && !endsOn) return null;
  const long = (d: string) => `${dayName(d)}, ${d.slice(0, 4)}`;
  return (
    <span className={own.feeStack} data-align="start">
      <span>{endsOn ? long(endsOn) : "No end date"}</span>
      <span className={own.feeWord}>{startsOn ? `from ${long(startsOn)}` : "No start date"}</span>
    </span>
  );
}

/** The bar's accessible name: hours against the budget, the schedule and the projection. */
export function budgetBarLabel(row: Pick<ProjectReportRow, "usedMinutes" | "budgetMinutes" | "scheduleShare" | "projection">): string {
  if (row.budgetMinutes === null) return `${hours(row.usedMinutes)} hours used`;
  let text = `${hours(row.usedMinutes)} of ${hours(row.budgetMinutes)} hours used`;
  if (row.scheduleShare !== null) text += `, ${percent(row.scheduleShare)} of the schedule elapsed`;
  if (row.projection && row.projection.minutes > row.usedMinutes) text += `, ${hours(row.projection.minutes)} projected at the end date`;
  return text;
}

function Projects({ slug, report, options, status, projectGroup }: Props) {
  const { go } = useQueryNav();
  const seesCost = costVisibleTo(options.role);
  const sizing = useColumnSizing(`reports.projects${seesCost ? ".cost" : ""}`, projectColumns(seesCost));
  const logos = new Map(options.clients.map((c) => [c.id, c.logoUrl]));
  const counts = Object.fromEntries(PROJECT_STATUS_ORDER.map((s) => [s, report.rows.filter((r) => r.status === s).length])) as Record<ProjectStatus, number>;
  const rows = status ? report.rows.filter((r) => r.status === status) : report.rows;
  const [editing, setEditing] = useState<ProjectReportRow | null>(null);

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Projects</h1>
          <p className={styles.meta}>Fixed-fee and hourly projects, hours to date against each hours budget</p>
        </div>
        <div className={styles.controls}>
          <GroupFilters projectGroups={options.groups.projectGroups} value={{ pgroup: projectGroup }} />
          <Link href={`/w/${slug}/reports/projects/budgets`} className={buttonClass("secondary", "sm")}>
            Set budgets
          </Link>
        </div>
      </header>

      {report.rows.length === 0 ? (
        <EmptyState
          title={projectGroup ? "No projects in this project group" : "No active fixed-fee or hourly projects"}
          description={
            projectGroup
              ? "No active fixed-fee or hourly project is in this project group. Choose another group or clear the filter."
              : "A project of type Fixed fee or Hourly appears here with its hours against its hours budget."
          }
        />
      ) : (
        <div className={styles.withAside}>
          <div className={styles.asideSummary}>
            <Summary counts={counts} status={status} total={report.rows.length} onFilter={(s) => go({ status: s })} />
          </div>
          <div className={styles.asideMain}>
            <SizedTable sizing={sizing} cardClassName={styles.card} className={`${styles.table} ${styles.retainers}`} caption="Fixed-fee and hourly projects" data-cost={seesCost ? "" : undefined}>
              <thead>
                <tr>
                  <HeadCell sizing={sizing} col="expand" label="Details">
                    <span className="visually-hidden">Details</span>
                  </HeadCell>
                  <HeadCell sizing={sizing} col="client" label="Client">
                    Client
                  </HeadCell>
                  <HeadCell sizing={sizing} col="project" label="Project">
                    Project
                  </HeadCell>
                  <HeadCell sizing={sizing} col="type" label="Type">
                    Type
                  </HeadCell>
                  <HeadCell sizing={sizing} col="status" label="Status">
                    Status
                  </HeadCell>
                  <HeadCell sizing={sizing} col="hours" label="Hours used" className={styles.num}>
                    Hours used / budget
                  </HeadCell>
                  <HeadCell sizing={sizing} col="bar" label="Hours bar">
                    <span className="visually-hidden">Hours used against the budget, the schedule and the projection</span>
                  </HeadCell>
                  <HeadCell sizing={sizing} col="dates" label="Dates">
                    Dates
                  </HeadCell>
                  <HeadCell sizing={sizing} col="fee" label="Fee" className={styles.num}>
                    Fee
                  </HeadCell>
                  <HeadCell sizing={sizing} col="rate" label="Fee per hour" className={styles.num}>
                    Fee per hour
                  </HeadCell>
                  {seesCost ? (
                    <HeadCell sizing={sizing} col="margin" label="Margin" className={styles.num}>
                      Margin
                    </HeadCell>
                  ) : null}
                  <HeadCell sizing={sizing} col="action" label="Actions">
                    <span className="visually-hidden">Actions</span>
                  </HeadCell>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <ProjectRow
                    key={row.projectId}
                    slug={slug}
                    row={row}
                    logo={logos.get(row.clientId) ?? null}
                    seesCost={seesCost}
                    sizing={sizing}
                    onEdit={() => setEditing(row)}
                  />
                ))}
              </tbody>
            </SizedTable>
          </div>
          <div className={styles.asideKey}>
            <div className={styles.hideTablet}>
              <Key />
            </div>
          </div>
        </div>
      )}
      {editing ? (
        <BudgetDialog
          slug={slug}
          open
          onClose={() => setEditing(null)}
          project={{ id: editing.projectId, name: editing.projectName, clientName: editing.clientName, type: editing.type }}
          initial={budgetValues({ ...editing, budgetCents: editing.feeCents })}
        />
      ) : null}
    </section>
  );
}

/** The sentence above the table: the counts that need a decision, each one a filter. */
function Summary({
  counts,
  status,
  total,
  onFilter,
}: {
  counts: Record<ProjectStatus, number>;
  status: ProjectStatus | null;
  total: number;
  onFilter: (s: ProjectStatus | null) => void;
}) {
  const parts: { status: ProjectStatus; text: string }[] = [];
  if (counts.over) parts.push({ status: "over", text: `${plural(counts.over, "project", "projects")} over budget` });
  if (counts.projected_over) parts.push({ status: "projected_over", text: `${counts.projected_over} projected over` });
  if (counts.past_end) parts.push({ status: "past_end", text: `${counts.past_end} past ${counts.past_end === 1 ? "its" : "their"} end date` });
  if (counts.no_budget) parts.push({ status: "no_budget", text: `${counts.no_budget} with no hours budget` });
  const button = (s: ProjectStatus, text: string, first: boolean) => (
    <button type="button" className={`${styles.summaryLink} ${first ? styles.mark : ""}`} aria-pressed={status === s} onClick={() => onFilter(status === s ? null : s)}>
      {text}
    </button>
  );
  const rest: { status: ProjectStatus; text: string }[] = [];
  if (counts.on_track) rest.push({ status: "on_track", text: `${counts.on_track} on track.` });
  if (counts.not_started) rest.push({ status: "not_started", text: `${counts.not_started} not started.` });
  return (
    <p className={styles.summary}>
      {parts.length === 0 ? (
        <>All {plural(total, "project is", "projects are")} on track or not started. </>
      ) : (
        <>
          {parts.map((p, i) => (
            <Fragment key={p.status}>
              {i > 0 ? (i === parts.length - 1 ? " and " : ", ") : null}
              {button(p.status, p.text, i === 0)}
            </Fragment>
          ))}
          .{" "}
        </>
      )}
      {rest.map((p, i) => (
        <Fragment key={p.status}>
          {i > 0 ? " " : null}
          {button(p.status, p.text, false)}
        </Fragment>
      ))}
      {status ? " " : null}
      {status ? (
        <button type="button" className={styles.textButton} onClick={() => onFilter(null)}>
          Show all {total}
        </button>
      ) : null}
    </p>
  );
}

/** "42.50 / 110.00", with "Estimated" beside an estimated budget. */
function HoursFigure({ slug, row }: { slug: string; row: ProjectReportRow }) {
  return (
    <>
      <Link className={styles.figureLink} href={entriesHref(slug, row.filter)}>
        {hours(row.usedMinutes)}
      </Link>
      {row.budgetMinutes !== null ? (
        <span className={styles.faint}>
          {" "}
          / {hours(row.budgetMinutes)}
          {row.budgetSource === "estimated" ? (
            <Tooltip label="Estimated from the fee. Edit the budget to confirm it.">
              <span className={own.est} tabIndex={0} aria-label="Estimated from the fee">
                est.
              </span>
            </Tooltip>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function ProjectRow({
  slug,
  row,
  logo,
  seesCost,
  sizing,
  onEdit,
}: {
  slug: string;
  row: ProjectReportRow;
  logo: string | null;
  seesCost: boolean;
  sizing: ColumnSizing;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const s = PROJECT_STATUS[row.status];
  const td = sizing.cell;
  const detailsId = `project-${row.projectId}`;
  const expected = row.budgetMinutes !== null && row.scheduleShare !== null ? Math.round(row.budgetMinutes * row.scheduleShare) : null;
  const bar =
    row.budgetMinutes !== null && row.budgetMinutes > 0 ? (
      <UseBar used={row.usedMinutes} allotted={row.budgetMinutes} projected={row.projection?.minutes ?? null} expected={expected} width={128} label={budgetBarLabel(row)} />
    ) : null;
  return (
    <>
      <tr className={open ? styles.openRow : undefined}>
        <td {...td("expand")}>
          <button
            type="button"
            className={styles.expand}
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={`Details for ${row.clientName}, ${row.projectName}`}
            onClick={() => setOpen((o) => !o)}
          >
            <IconNext size={16} />
          </button>
        </td>
        <td {...td("client")}>
          <span className={styles.nameCell}>
            <Logo name={row.clientName} src={logo} colorKey={row.clientId} size={20} />
            <span className={styles.nameStack}>
              <Truncate text={row.clientName} />
              <span className={styles.phoneOnly}>{row.projectName}</span>
              <span className={styles.wideStack}>
                {row.projectName}
                <span className={own.typeWord}> {TYPE_LABELS[row.type]}</span>
              </span>
            </span>
          </span>
        </td>
        <td {...td("project")}>
          <Link className={own.projectLink} href={`/w/${slug}/projects/${row.projectId}`}>
            <Truncate text={row.projectName} />
          </Link>
        </td>
        <td {...td("type")}>
          <span className={styles.faint}>{TYPE_LABELS[row.type]}</span>
        </td>
        <td {...td("status")}>
          <ProjectStatusLabel status={row.status} />
        </td>
        <td {...td("hours", styles.num)}>
          <span className={styles.phoneOnly}>
            <span className={`${styles.statusIcon} ${s.tone}`} title={s.word}>
              {s.icon}
            </span>
          </span>
          <HoursFigure slug={slug} row={row} />
          {bar ? <span className={`${styles.phoneOnly} ${styles.phoneBar}`}>{bar}</span> : null}
        </td>
        <td {...td("bar")}>
          {bar ??
            (row.estimate ? (
              <Tooltip label={`Estimate: ${money(row.feeCents ?? 0)} at ${money(row.estimate.rate.rateCents)} an hour (${estimateRateLabel(row.estimate.rate)}). Open the row to use it.`}>
                <span className={own.estimateCell} tabIndex={0}>
                  About {hoursShort(row.estimate.minutes)} hours
                </span>
              </Tooltip>
            ) : null)}
        </td>
        <td {...td("dates")}>
          <Dates startsOn={row.startsOn} endsOn={row.endsOn} />
        </td>
        <td {...td("fee", styles.num)}>
          {row.feeToDateCents !== null ? (
            <span className={own.feeStack}>
              <span>{money(row.feeToDateCents)}</span>
              <span className={own.feeWord}>{feeSourceWord(row.feeSource)}</span>
            </span>
          ) : null}
        </td>
        <td {...td("rate", styles.num)}>
          {row.feePerHourCents !== null ? <span className={row.budgetMinutes === null ? styles.strongFigure : undefined}>{money(row.feePerHourCents)}</span> : null}
        </td>
        {seesCost ? (
          <td {...td("margin", styles.num)}>
            {row.marginCents !== null ? <span className={row.marginCents < 0 ? styles.negative : undefined}>{money(row.marginCents)}</span> : null}
          </td>
        ) : null}
        <td {...td("action", styles.actionCell)}>
          <IconButton size="sm" label={`Edit budget for ${row.projectName}`} icon={<IconEdit size={16} />} onClick={onEdit} />
        </td>
      </tr>
      {open ? (
        <tr className={styles.detailsRow}>
          <td colSpan={sizing.visibleColumns} id={detailsId}>
            <Detail slug={slug} row={row} seesCost={seesCost} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** The project's budget, schedule and projection in sentences. */
export function budgetSentence(row: ProjectReportRow): string {
  if (row.budgetMinutes === null) return `${hoursShort(row.usedMinutes)} hours used to date. No hours budget is set.`;
  const parts: string[] = [];
  const left = row.remainingMinutes ?? 0;
  parts.push(
    `${hoursShort(row.usedMinutes)} of ${hoursShort(row.budgetMinutes)} hours used${row.budgetSource === "estimated" ? " (the budget is estimated from the fee)" : ""}, ${
      left >= 0 ? `${hoursShort(left)} left` : `${hoursShort(-left)} over`
    }.`,
  );
  if (row.scheduleShare !== null && row.budgetShare !== null) {
    parts.push(`${percent(row.budgetShare)} of the budget is used and ${percent(row.scheduleShare)} of the schedule has passed.`);
  }
  if (row.projection) {
    if (row.projection.method === "ended") parts.push("The end date has passed.");
    else
      parts.push(
        `${hoursShort(row.projection.minutes)} hours projected at the end date, from ${
          row.projection.method === "pace" ? "the pace of the last four weeks" : "the hours per working day so far"
        }.`,
      );
  }
  return parts.join(" ");
}

function Detail({ slug, row, seesCost }: { slug: string; row: ProjectReportRow; seesCost: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<{ byTask: DetailLine[]; byPerson: DetailLine[]; weeks: DetailWeek[]; history: DetailChange[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [using, setUsing] = useState(false);
  useEffect(() => {
    let live = true;
    void projectBudgetDetail(slug, row.projectId, { from: row.filter.from, to: row.filter.to }).then((res) => {
      if (!live) return;
      if (res.ok) setData({ byTask: res.byTask, byPerson: res.byPerson, weeks: res.weeks, history: res.history });
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [slug, row.projectId, row.filter.from, row.filter.to]);

  async function useEstimate() {
    if (!row.estimate) return;
    setUsing(true);
    const r = await setProjectBudget(slug, row.projectId, {
      fee: row.feeCents === null ? "" : String(row.feeCents / 100),
      hours: String(row.estimate.minutes / 60),
      source: "estimated",
      startsOn: row.startsOn ?? "",
      endsOn: row.endsOn ?? "",
      note: "Estimate from the fee accepted",
    }).catch(() => ({ ok: false as const, error: "Could not reach the server. Try again." }));
    setUsing(false);
    if (!r.ok) toast.show({ message: r.error, tone: "error" });
    else {
      toast.show({ message: `Hours budget set to ${hoursShort(row.estimate.minutes)} for ${row.projectName}.` });
      router.refresh();
    }
  }

  const feeLine =
    row.feePerHourCents !== null && row.feeToDateCents !== null
      ? `${money(row.feePerHourCents)} fee per hour worked, from ${
          row.feeSource === "total_fee" ? `the total fee of ${money(row.feeToDateCents)}` : row.feeSource === "rate" ? `${money(row.feeToDateCents)} at rate to date` : `${money(row.feeToDateCents)} billed to date`
        }.`
      : null;

  return (
    <div className={styles.details}>
      <p className={styles.detailsLead}>
        {budgetSentence(row)}{" "}
        <Link className={styles.figureLink} href={entriesHref(slug, { ...row.filter, billable: true })}>
          {hours(row.billableMinutes)}
        </Link>{" "}
        of the hours are billable.{" "}
        <Link className={styles.inlineLink} href={entriesHref(slug, row.filter)}>
          Entries for {row.projectName} to date
        </Link>
      </p>
      {row.budgetMinutes === null && row.estimate ? (
        <p className={own.estimateLine}>
          About {hoursShort(row.estimate.minutes)} hours at {money(row.estimate.rate.rateCents)} an hour ({estimateRateLabel(row.estimate.rate)}).{" "}
          <button type="button" className={own.useButton} onClick={useEstimate} disabled={using}>
            Use {hoursShort(row.estimate.minutes)} hours
          </button>
        </p>
      ) : null}
      {feeLine || (seesCost && row.costCents !== null) ? (
        <p className={styles.detailsLead}>
          {feeLine}
          {seesCost && row.costCents !== null ? ` Cost ${money(row.costCents)}${row.marginCents !== null ? `, margin ${money(row.marginCents)}` : ""}.` : ""}
          {seesCost && row.overCostCents ? ` The ${hoursShort(row.usedMinutes - (row.budgetMinutes ?? 0))} hours over the budget cost ${money(row.overCostCents)}.` : ""}
        </p>
      ) : null}
      <dl className={`${styles.detailFigures} ${styles.narrowFigures}`}>
        <div className={styles.belowDesktop}>
          <dt>Dates</dt>
          <dd>{datesText(row.startsOn, row.endsOn) ?? "None"}</dd>
        </div>
        <div className={styles.belowDesktop}>
          <dt>Fee</dt>
          <dd>{row.feeToDateCents !== null ? `${money(row.feeToDateCents)} ${feeSourceWord(row.feeSource).toLowerCase()}` : "None entered"}</dd>
        </div>
        <div className={styles.belowTablet}>
          <dt>Fee per hour</dt>
          <dd>{row.feePerHourCents !== null ? money(row.feePerHourCents) : "None"}</dd>
        </div>
        {seesCost ? (
          <div className={styles.belowTablet}>
            <dt>Margin</dt>
            <dd className={row.marginCents !== null && row.marginCents < 0 ? styles.negative : undefined}>{row.marginCents !== null ? money(row.marginCents) : "None"}</dd>
          </div>
        ) : null}
      </dl>
      {error ? <p className={styles.error}>{error}</p> : null}
      <WeekBars slug={slug} weeks={data?.weeks ?? null} />
      <div className={styles.detailsGrid}>
        <LineList slug={slug} title="Hours by task" lines={data?.byTask ?? null} />
        <LineList slug={slug} title="Hours by person" lines={data?.byPerson ?? null} />
      </div>
      <History history={data?.history ?? null} />
    </div>
  );
}

/**
 * The last eight weeks of hours as bars, each labeled with its hours above it and its week under
 * it, each linking to that week's entries. One series, so no legend: the heading names it.
 */
function WeekBars({ slug, weeks }: { slug: string; weeks: DetailWeek[] | null }) {
  const W = 40;
  const H = 56;
  const max = Math.max(1, ...(weeks ?? []).map((w) => w.minutes));
  return (
    <div className={own.weeks}>
      <h3 className={styles.sectionLabel}>Hours by week, last 8 weeks</h3>
      {weeks === null ? (
        <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
      ) : (
        <div className={own.weekRow}>
          {weeks.map((w) => {
            const h = w.minutes > 0 ? Math.max(2, Math.round((w.minutes / max) * H)) : 0;
            const label = `Week of ${dayName(w.weekStart)}: ${hoursShort(w.minutes)} hours`;
            return (
              <Link key={w.weekStart} href={entriesHref(slug, w.filter)} className={own.week} aria-label={label} title={label}>
                <span className={own.weekValue}>{w.minutes > 0 ? hoursShort(w.minutes) : ""}</span>
                <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" className={styles.viz}>
                  <line className={styles.vizBase} x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} />
                  {h > 0 ? <path className={styles.vizFill} d={`M 6 ${H} V ${H - h + 4} a 4 4 0 0 1 4 -4 h ${W - 20} a 4 4 0 0 1 4 4 V ${H} z`} /> : null}
                </svg>
                <span className={own.weekName}>{dayName(w.weekStart)}</span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

function History({ history }: { history: DetailChange[] | null }) {
  return (
    <div>
      <h3 className={styles.sectionLabel}>Budget history</h3>
      {history === null ? (
        <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
      ) : history.length === 0 ? (
        <p className={styles.faint}>No budget changes yet.</p>
      ) : (
        <ol className={own.history}>
          {history.map((h, i) => (
            <li key={`${h.changedAt}-${i}`} className={own.change}>
              <span className={own.changeDate}>{new Date(h.changedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
              <span>
                {h.sentences.join(" ")}
                {h.note ? <span className={own.changeNote}> {h.note}</span> : null}
                {h.by ? <span className={styles.faint}> {h.by}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** How to read the row bar, once, under the table. */
function Key() {
  return (
    <p className={styles.key}>
      <span className={styles.keyItem}>
        <svg width="28" height="12" aria-hidden="true">
          <rect className={styles.vizFill} x="0" y="3" width="16" height="6" rx="3" />
          <rect className={styles.vizOver} x="16" y="3" width="10" height="6" rx="3" />
        </svg>
        Hours used, coral past the budget
      </span>
      <span className={styles.keyItem}>
        <svg width="6" height="14" aria-hidden="true">
          <rect className={styles.vizTick} x="2" y="0" width="2" height="14" rx="1" />
        </svg>
        Hours budget
      </span>
      <span className={styles.keyItem}>
        <svg width="10" height="10" aria-hidden="true">
          <path className={styles.vizSchedule} d="M 5 2 l 3.5 5 h -7 z" />
        </svg>
        Hours on schedule today
      </span>
      <span className={styles.keyItem}>
        <svg width="22" height="12" aria-hidden="true">
          <line className={styles.vizProjection} x1="0" x2="18" y1="6" y2="6" />
          <line className={styles.vizProjectionEnd} x1="19" x2="19" y1="2" y2="10" />
        </svg>
        Projected at the end date
      </span>
    </p>
  );
}
