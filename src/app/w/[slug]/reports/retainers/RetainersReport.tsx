"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { RetainerReportRow, RetainersReport as Report, RetainerStatus } from "@/server/reports/retainers";
import { retainerBreakdown, type BreakdownLine } from "@/server/reports/actions";
import type { ReportOptions } from "@/server/reports/options";
import { costVisibleTo } from "@/domain/reports/cost";
import { Button, buttonClass } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { IconButton } from "@/ui/IconButton";
import { IconChevronDown, IconNext, IconNoHours, IconOnTrack, IconOver, IconProjectedOver, IconRates, IconUnder } from "@/ui/icons";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { Logo } from "@/ui/Logo";
import { needsNoticeSoon, renewsWithin90, type RenewalRow } from "@/domain/reports/renewals";
import { ContractStatus } from "../../_contracts/ContractStatus";
import { formatDate } from "../../_manage/shared";
import { SplitBar, TrailingStrip, UseBar, type StripCell } from "../_parts/charts";
import { GroupFilters, MonthStepper, ReportQuery, useQueryNav } from "../_parts/controls";
import { entriesHref, hours, hoursShort, money, monthName } from "../_parts/format";
import styles from "../reports.module.css";
import { aiMoney, formatTokens, usageHref } from "../../_usage/format";

export type StatusFilter = RetainerStatus;
/** soon: notice due within 30 days or overdue; 90: a renewal decision within 90 days. */
export type ContractFilter = "soon" | "90";

const STATUS: Record<RetainerStatus, { word: string; icon: ReactNode; tone: string }> = {
  over: { word: "Over", icon: <IconOver size={16} />, tone: styles.toneOver },
  projected_over: { word: "Projected over", icon: <IconProjectedOver size={16} />, tone: styles.toneProjected },
  under: { word: "Under", icon: <IconUnder size={16} />, tone: styles.toneUnder },
  on_track: { word: "On track", icon: <IconOnTrack size={16} />, tone: styles.toneOk },
  no_hours: { word: "No hours set", icon: <IconNoHours size={16} />, tone: styles.toneUnder },
};

const ORDER: RetainerStatus[] = ["over", "projected_over", "under", "on_track", "no_hours"];

type Props = {
  slug: string;
  report: Report;
  options: ReportOptions;
  status: StatusFilter | null;
  /** Each retainer's current contract by project id, or null when contracts are not available. */
  contracts: Record<string, RenewalRow> | null;
  contractFilter: ContractFilter | null;
  sortByContract: boolean;
  /** The project group the report is narrowed to, or "". */
  projectGroup: string;
};

export function RetainersReport(props: Props) {
  return (
    <ReportQuery>
      <Retainers {...props} />
    </ReportQuery>
  );
}

/**
 * Columns: the client takes the free space (180px at least, with its logo); figures keep their
 * width. By the table card's width: the allotment bar gives way first (under 1360px), then the
 * monthly fee and the six-month strip (under 1180px), then fee per hour and margin (under
 * 1040px). A hidden figure moves into the row's expanded detail instead of squeezing the row.
 * With the Contract column, the project moves under the client name below 1360px.
 */
function retainerColumns(withContracts: boolean, seesCost: boolean): ColumnSpec[] {
  return [
    { key: "expand", width: 36, sticky: true, resizable: false },
    { key: "client", min: 180, sticky: true },
    { key: "project", min: 160, hide: withContracts ? "wide" : "phone" },
    { key: "status", width: 132, hide: "phone" },
    ...(withContracts ? ([{ key: "contract", width: 120, hide: "phone" }] satisfies ColumnSpec[]) : []),
    { key: "hours", width: 144, phoneWidth: 136, min: 96 },
    { key: "bar", width: 144, hide: "wide" },
    { key: "fee", width: 96, hide: "desktop" },
    { key: "rate", width: 96, hide: "tablet" },
    ...(seesCost ? ([{ key: "margin", width: 96, hide: "tablet" }] satisfies ColumnSpec[]) : []),
    { key: "strip", width: 104, hide: "desktop" },
    { key: "action", width: 40, resizable: false },
  ];
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function Retainers({ slug, report, options, status, contracts, contractFilter, sortByContract, projectGroup }: Props) {
  const { go } = useQueryNav();
  const contractOf = (projectId: string) => contracts?.[projectId] ?? null;
  const soonCount = report.rows.filter((r) => {
    const c = contractOf(r.projectId);
    return c !== null && needsNoticeSoon(c);
  }).length;
  const seesCost = costVisibleTo(options.role);
  const sizing = useColumnSizing(`reports.retainers${contracts ? "" : ".basic"}${seesCost ? ".cost" : ""}`, retainerColumns(Boolean(contracts), seesCost));
  const logos = new Map(options.clients.map((c) => [c.id, c.logoUrl]));
  const counts = Object.fromEntries(ORDER.map((s) => [s, report.rows.filter((r) => r.status === s).length])) as Record<RetainerStatus, number>;
  let rows = status ? report.rows.filter((r) => r.status === status) : report.rows;
  if (contractFilter) {
    const keep = contractFilter === "soon" ? needsNoticeSoon : renewsWithin90;
    rows = rows.filter((r) => {
      const c = contractOf(r.projectId);
      return c !== null && keep(c);
    });
  }
  if (sortByContract) {
    // By the next decision date; retainers without a contract or without an end date last.
    const key = (projectId: string) => contractOf(projectId)?.nextDecision ?? "9999-12-31";
    rows = [...rows].sort((a, b) => key(a.projectId).localeCompare(key(b.projectId)));
  }
  const { progress } = report;
  const missing = options.retainersWithoutTerms;
  const clientName = (id: string) => options.clients.find((c) => c.id === id)?.name ?? "";

  const progressText =
    progress.phase === "past"
      ? `${progress.workingDays} working days, month ended`
      : progress.phase === "future"
        ? `${progress.workingDays} working days, month not started`
        : `${progress.elapsedWorkingDays} of ${progress.workingDays} working days elapsed`;

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Retainers</h1>
          <p className={styles.meta}>{progressText}</p>
        </div>
        <div className={styles.controls}>
          {contracts ? (
            <Button
              size="sm"
              variant={contractFilter === "90" ? "primary" : "secondary"}
              aria-pressed={contractFilter === "90"}
              onClick={() => go({ contracts: contractFilter === "90" ? null : "90" })}
            >
              Renewals in the next 90 days
            </Button>
          ) : null}
          <GroupFilters projectGroups={options.groups.projectGroups} value={{ pgroup: projectGroup }} />
          <MonthStepper month={report.month} today={report.today} />
          <Link href={`/w/${slug}/reports/retainers/terms`} className={buttonClass("secondary", "sm")}>
            Retainer terms
          </Link>
        </div>
      </header>

      {report.rows.length === 0 && projectGroup ? (
        <EmptyState
          title="No retainers in this project group"
          description="No retainer in this project group has terms for this month. Choose another group or clear the filter."
        />
      ) : report.rows.length === 0 ? (
        <EmptyMonth slug={slug} month={report.month} missing={missing} clientName={clientName} canEnter={options.role !== "member"} />
      ) : (
        <>
          {/* Under 1880px of report width: summary, table, key. Wider: the table on the left, and the
              summary, the month's totals and the key beside it. */}
          <div className={styles.withAside}>
            <div className={styles.asideSummary}>
          <Summary counts={counts} month={report.month} status={status} total={report.rows.length} onFilter={(s) => go({ status: s })} />
          {soonCount > 0 || contractFilter ? (
            <p className={styles.summary}>
              {soonCount > 0 ? (
                <button
                  type="button"
                  className={styles.summaryLink}
                  aria-pressed={contractFilter === "soon"}
                  onClick={() => go({ contracts: contractFilter === "soon" ? null : "soon" })}
                >
                  {plural(soonCount, "contract needs", "contracts need")} notice within 30 days
                </button>
              ) : (
                "No contract needs notice within 30 days"
              )}
              .{" "}
              {contractFilter ? (
                <button type="button" className={styles.textButton} onClick={() => go({ contracts: null })}>
                  Show all {report.rows.length}
                </button>
              ) : null}
            </p>
          ) : null}

            </div>
            <div className={styles.asideMain}>
          <SizedTable
            sizing={sizing}
            cardClassName={styles.card}
            className={`${styles.table} ${styles.retainers}`}
            caption={`Retainers in ${monthName(report.month)}`}
            data-cost={seesCost ? "" : undefined}
          >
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
                <HeadCell sizing={sizing} col="status" label="Status">
                  Status
                </HeadCell>
                {contracts ? (
                  <HeadCell sizing={sizing} col="contract" label="Contract" aria-sort={sortByContract ? "ascending" : "none"}>
                    <button
                      type="button"
                      className={styles.sortButton}
                      data-active={sortByContract ? "" : undefined}
                      onClick={() => go({ sort: sortByContract ? null : "contract" })}
                    >
                      Contract
                      {sortByContract ? <IconChevronDown size={14} /> : null}
                    </button>
                  </HeadCell>
                ) : null}
                <HeadCell sizing={sizing} col="hours" label="Hours used" className={styles.num}>
                  Hours used / allotted
                </HeadCell>
                <HeadCell sizing={sizing} col="bar" label="Hours bar">
                  <span className="visually-hidden">Hours used against allotment and projection</span>
                </HeadCell>
                <HeadCell sizing={sizing} col="fee" label="Monthly fee" className={styles.num}>
                  Monthly fee
                </HeadCell>
                <HeadCell sizing={sizing} col="rate" label="Fee per hour" className={styles.num}>
                  Fee per hour
                </HeadCell>
                {seesCost ? (
                  <HeadCell sizing={sizing} col="margin" label="Margin" className={styles.num}>
                    Margin
                  </HeadCell>
                ) : null}
                <HeadCell sizing={sizing} col="strip" label="Last 6 months">
                  Last 6 months
                </HeadCell>
                <HeadCell sizing={sizing} col="action" label="Actions">
                  <span className="visually-hidden">Actions</span>
                </HeadCell>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <RetainerRow
                  key={row.projectId}
                  slug={slug}
                  row={row}
                  month={report.month}
                  logo={logos.get(row.clientId) ?? null}
                  seesCost={seesCost}
                  canEnterFee={options.role === "owner" || options.role === "admin"}
                  contract={contracts ? contractOf(row.projectId) : undefined}
                  sizing={sizing}
                />
              ))}
            </tbody>
          </SizedTable>

            </div>
            <MonthTotals rows={rows} month={report.month} seesCost={seesCost} />
            <div className={styles.asideKey}>
          {/* The key explains the bar (from 1600px) and the six-month strip (from 1280px). */}
          <div className={styles.hideTablet}>
            <Key />
          </div>

            </div>
            <div className={styles.asideNote}>
          {missing.length > 0 ? (
            <p className={styles.note}>
              {plural(missing.length, "retainer has", "retainers have")} no terms and {missing.length === 1 ? "is" : "are"} not in this report:{" "}
              {missing.map((p, i) => (
                <Fragment key={p.id}>
                  {i > 0 ? ", " : null}
                  <Link className={styles.inlineLink} href={`/w/${slug}/projects/${p.id}`}>
                    {clientName(p.clientId)}, {p.name}
                  </Link>
                </Fragment>
              ))}
              .
            </p>
          ) : null}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * The month's totals over the rows shown, beside the table on very wide screens: hours used
 * against allotted (retainers with hours), monthly fees, fee per hour over the retainers with a
 * fee, and margin for an owner.
 */
function MonthTotals({ rows, month, seesCost }: { rows: RetainerReportRow[]; month: string; seesCost: boolean }) {
  const withHours = rows.filter((r) => r.status !== "no_hours");
  const used = withHours.reduce((n, r) => n + r.usedMinutes, 0);
  const allotted = withHours.reduce((n, r) => n + r.allottedMinutes, 0);
  const withFee = rows.filter((r) => r.monthlyFeeCents !== null);
  const fees = withFee.reduce((n, r) => n + (r.monthlyFeeCents ?? 0), 0);
  const feeMinutes = withFee.reduce((n, r) => n + r.usedMinutes, 0);
  const margins = rows.filter((r) => r.marginCents !== null);
  const margin = margins.reduce((n, r) => n + (r.marginCents ?? 0), 0);
  return (
    <section className={styles.asideTotals} aria-label={`Totals for ${monthName(month)}`}>
      <h2 className={styles.sectionLabel}>{monthName(month)}, {plural(rows.length, "retainer", "retainers")}</h2>
      {allotted > 0 ? (
        <div className={styles.totalsBar}>
          <span className={styles.totalsFigure}>
            {hours(used)}
            <span className={styles.faint}> / {hours(allotted)} hours</span>
          </span>
          <UseBar used={used} allotted={allotted} projected={null} width={300} label={`${hours(used)} of ${hours(allotted)} hours used`} />
        </div>
      ) : null}
      <dl className={styles.detailFigures}>
        <div>
          <dt>Monthly fees</dt>
          <dd>{withFee.length ? money(fees) : "None entered"}</dd>
        </div>
        <div>
          <dt>Fee per hour</dt>
          <dd>{feeMinutes > 0 ? money(Math.round((fees * 60) / feeMinutes)) : "None"}</dd>
        </div>
        {seesCost ? (
          <div>
            <dt>Margin</dt>
            <dd className={margin < 0 ? styles.negative : undefined}>{margins.length ? money(margin) : "None"}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

/** The sentence above the table: the counts that need action, each one a filter. */
function Summary({
  counts,
  month,
  status,
  total,
  onFilter,
}: {
  counts: Record<RetainerStatus, number>;
  month: string;
  status: StatusFilter | null;
  total: number;
  onFilter: (s: StatusFilter | null) => void;
}) {
  const parts: { status: RetainerStatus; text: string }[] = [];
  if (counts.over) parts.push({ status: "over", text: `${plural(counts.over, "retainer", "retainers")} over ${counts.over === 1 ? "its" : "their"} hours` });
  if (counts.projected_over) parts.push({ status: "projected_over", text: `${counts.projected_over} projected over` });
  if (counts.under) parts.push({ status: "under", text: `${counts.under} under half ${counts.under === 1 ? "its" : "their"} hours` });
  // Retainers with no hour allotment are never over or under; they are counted on their own.
  const withHours = total - counts.no_hours;
  const filterButton = (s: RetainerStatus, text: string, first: boolean) => (
    <button
      type="button"
      className={`${styles.summaryLink} ${first ? styles.mark : ""}`}
      aria-pressed={status === s}
      onClick={() => onFilter(status === s ? null : s)}
    >
      {text}
    </button>
  );
  return (
    <p className={styles.summary}>
      {parts.length === 0 ? (
        withHours > 0 ? (
          <>
            All {plural(withHours, "retainer with hours is", "retainers with hours are")} on track in {monthName(month)}.
          </>
        ) : null
      ) : (
        <>
          {parts.map((p, i) => (
            <Fragment key={p.status}>
              {i > 0 ? (i === parts.length - 1 ? " and " : ", ") : null}
              {filterButton(p.status, p.text, i === 0)}
            </Fragment>
          ))}{" "}
          in {monthName(month)}.{" "}
          {counts.on_track ? filterButton("on_track", `${counts.on_track} on track.`, false) : null}
        </>
      )}
      {counts.no_hours ? (
        <>
          {parts.length > 0 || withHours > 0 ? " " : null}
          {filterButton("no_hours", `${plural(counts.no_hours, "retainer has", "retainers have")} no hours set.`, false)}
        </>
      ) : null}
      {status ? " " : null}
      {status ? (
        <button type="button" className={styles.textButton} onClick={() => onFilter(null)}>
          Show all {total}
        </button>
      ) : null}
    </p>
  );
}

function RetainerRow({
  slug,
  row,
  month,
  logo,
  seesCost,
  canEnterFee,
  contract,
  sizing,
}: {
  slug: string;
  row: RetainerReportRow;
  month: string;
  logo: string | null;
  seesCost: boolean;
  canEnterFee: boolean;
  /** undefined when the column is not shown; null when the retainer has no contract. */
  contract?: RenewalRow | null;
  sizing: ColumnSizing;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const s = STATUS[row.status];
  const noHours = row.status === "no_hours";
  const detailsId = `retainer-${row.projectId}`;
  const td = sizing.cell;
  const barLabel =
    `${hours(row.usedMinutes)} of ${hours(row.allottedMinutes)} hours used` +
    (row.projectedMinutes !== null && row.projectedMinutes > row.usedMinutes ? `, ${hours(row.projectedMinutes)} projected at month end` : "");
  const cells = row.trailing.map((t) => {
    const diff = t.differenceMinutes;
    const word = diff > 0 ? `${hoursShort(diff)} hours over` : diff < 0 ? `${hoursShort(-diff)} hours under` : "even";
    return {
      key: t.month,
      difference: diff,
      base: t.allottedMinutes,
      label: `${monthName(t.month)}: ${word}, ${hours(t.usedMinutes)} of ${hours(t.allottedMinutes)} hours`,
      href: entriesHref(slug, t.filter),
    };
  });

  return (
    <>
      <tr className={open ? styles.openRow : undefined}>
        <td {...td("expand")}>
          <button
            type="button"
            className={styles.expand}
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={`Hours by task and person for ${row.clientName}, ${row.projectName}`}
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
              {contract !== undefined ? <span className={styles.wideStack}>{row.projectName}</span> : null}
            </span>
          </span>
        </td>
        <td {...td("project")}>
          <Truncate text={row.projectName} />
        </td>
        <td {...td("status")}>
          <span className={`${styles.status} ${s.tone}`}>
            {s.icon}
            <span>{s.word}</span>
          </span>
        </td>
        {contract !== undefined ? (
          <td {...td("contract")}>
            {contract ? (
              <Link className={styles.contractCell} href={`/w/${slug}/projects/${row.projectId}?tab=contract`}>
                <span className={styles.contractDate}>{contract.endsOn ? formatDate(contract.endsOn) : "No end"}</span>
                <ContractStatus status={contract.status} compact />
              </Link>
            ) : (
              <span className={styles.faint}>None</span>
            )}
          </td>
        ) : null}
        <td {...td("hours", styles.num)}>
          <span className={styles.phoneOnly}>
            <span className={`${styles.statusIcon} ${s.tone}`} title={s.word}>
              {s.icon}
            </span>
          </span>
          <Link className={styles.figureLink} href={entriesHref(slug, row.filters.used)}>
            {hours(row.usedMinutes)}
          </Link>
          {noHours ? null : (
            <>
              <span className={styles.faint}> / {hours(row.allottedMinutes)}</span>
              <span className={`${styles.phoneOnly} ${styles.phoneBar}`}>
                <UseBar used={row.usedMinutes} allotted={row.allottedMinutes} projected={row.projectedMinutes} width={112} label={barLabel} />
              </span>
            </>
          )}
        </td>
        <td {...td("bar")}>
          {noHours ? null : <UseBar used={row.usedMinutes} allotted={row.allottedMinutes} projected={row.projectedMinutes} width={128} label={barLabel} />}
        </td>
        <td {...td("fee", styles.num)}>{row.monthlyFeeCents !== null ? money(row.monthlyFeeCents) : null}</td>
        <td {...td("rate", styles.num)}>
          {row.effectiveHourlyRateCents !== null ? (
            <span className={noHours ? styles.strongFigure : undefined}>{money(row.effectiveHourlyRateCents)}</span>
          ) : null}
        </td>
        {seesCost ? (
          <td {...td("margin", styles.num)}>
            {row.marginCents !== null ? <span className={row.marginCents < 0 ? styles.negative : undefined}>{money(row.marginCents)}</span> : null}
          </td>
        ) : null}
        <td {...td("strip")}>{cells.length > 0 ? <TrailingStrip cells={cells} /> : null}</td>
        <td {...td("action", styles.actionCell)}>
          {row.monthlyFeeCents === null && canEnterFee ? (
            <IconButton
              size="sm"
              label={`Enter the monthly fee for ${row.projectName}`}
              icon={<IconRates size={16} />}
              onClick={() => router.push(`/w/${slug}/projects/${row.projectId}`)}
            />
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className={styles.detailsRow}>
          <td colSpan={sizing.visibleColumns} id={detailsId}>
            <Breakdown slug={slug} row={row} month={month} seesCost={seesCost} cells={cells} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** The expanded row: the allotment in words, then hours by task and by person, each linked to its entries. */
function Breakdown({
  slug,
  row,
  month,
  seesCost,
  cells,
}: {
  slug: string;
  row: RetainerReportRow;
  month: string;
  seesCost: boolean;
  cells: StripCell[];
}) {
  const [data, setData] = useState<{ byTask: BreakdownLine[]; byPerson: BreakdownLine[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void retainerBreakdown(slug, row.projectId, month).then((res) => {
      if (!live) return;
      if (res.ok) setData({ byTask: res.byTask, byPerson: res.byPerson });
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [slug, row.projectId, month]);

  const allotment =
    row.status === "no_hours"
      ? "No monthly hours are set in this retainer's terms."
      : row.carriedInMinutes > 0
      ? `${hours(row.allottedMinutes)} hours allotted: ${hours(row.baseMinutes)} monthly and ${hours(row.carriedInMinutes)} carried in.`
      : `${hours(row.allottedMinutes)} hours allotted.`;
  const projection =
    row.projectedMinutes !== null && row.projectedMinutes !== row.usedMinutes
      ? ` ${hours(row.projectedMinutes)} hours projected at month end.`
      : "";

  const standingNote =
    row.feeSource === "billed" && row.standingFeeCents !== null && row.standingFeeCents !== row.monthlyFeeCents ? `, standing fee ${money(row.standingFeeCents)}` : "";

  return (
    <div className={styles.details}>
      {row.monthlyFeeCents !== null ? (
        <p className={styles.detailsLead}>
          Monthly fee {money(row.monthlyFeeCents)} <span className={styles.feeSource}>{row.feeSource === "billed" ? "Billed" : "Standing fee"}</span>
          {standingNote}
        </p>
      ) : null}
      <p className={styles.detailsLead}>
        {allotment}
        {projection}{" "}
        <Link className={styles.figureLink} href={entriesHref(slug, row.filters.billable)}>
          {hours(row.billableMinutes)}
        </Link>{" "}
        of the {hours(row.usedMinutes)} hours used are billable.{" "}
        <Link className={styles.inlineLink} href={entriesHref(slug, row.filters.used)}>
          Entries for {row.projectName} in {monthName(month)}
        </Link>
      </p>
      {row.ai.requests > 0 ? (
        <p className={styles.detailsLead}>
          AI usage:{" "}
          <Link className={styles.figureLink} href={usageHref(slug, { from: month, to: row.filters.used.to, project: row.projectId })}>
            {row.ai.requests.toLocaleString("en-US")} {row.ai.requests === 1 ? "request" : "requests"}
          </Link>
          , {formatTokens(row.ai.tokensIn)} tokens in and {formatTokens(row.ai.tokensOut)} out
          {seesCost && row.ai.costCents !== null ? `, ${aiMoney(row.ai.costCents)} cost, included in the margin` : ""}.
        </p>
      ) : null}
      {/* The row's figures whose columns the card is too narrow to show (columns.module.css tiers). */}
      <dl className={`${styles.detailFigures} ${styles.narrowFigures}`}>
        <div className={styles.belowDesktop}>
          <dt>Monthly fee</dt>
          <dd>{row.monthlyFeeCents !== null ? money(row.monthlyFeeCents) : "None entered"}</dd>
        </div>
        <div className={styles.belowTablet}>
          <dt>Fee per hour</dt>
          <dd>{row.effectiveHourlyRateCents !== null ? money(row.effectiveHourlyRateCents) : "None"}</dd>
        </div>
        {seesCost ? (
          <div className={styles.belowTablet}>
            <dt>Margin</dt>
            <dd className={row.marginCents !== null && row.marginCents < 0 ? styles.negative : undefined}>{row.marginCents !== null ? money(row.marginCents) : "None"}</dd>
          </div>
        ) : null}
        {cells.length > 0 ? (
          <div className={styles.belowDesktop}>
            <dt>Last 6 months</dt>
            <dd>
              <TrailingStrip cells={cells} />
            </dd>
          </div>
        ) : null}
      </dl>
      {error ? <p className={styles.error}>{error}</p> : null}
      <div className={styles.detailsGrid}>
        <LineList slug={slug} title="Hours by task" lines={data?.byTask ?? null} />
        <LineList slug={slug} title="Hours by person" lines={data?.byPerson ?? null} />
      </div>
    </div>
  );
}

export function LineList({ slug, title, lines }: { slug: string; title: string; lines: BreakdownLine[] | null }) {
  const max = Math.max(1, ...(lines ?? []).map((l) => l.minutes));
  return (
    <div className={styles.lineList}>
      <h3 className={styles.sectionLabel}>{title}</h3>
      {lines === null ? (
        <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
      ) : lines.length === 0 ? (
        <p className={styles.faint}>No entries.</p>
      ) : (
        <ul className={styles.lines}>
          {lines.map((l) => (
            <li key={l.key} className={styles.line}>
              <span className={styles.nameText}>{l.label}</span>
              <SplitBar total={l.minutes} part={l.minutes} max={max} width={96} label={`${hours(l.minutes)} hours`} />
              <Link className={`${styles.figureLink} ${styles.lineFigure}`} href={entriesHref(slug, l.filter)}>
                {hours(l.minutes)}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** How to read the row graphics, once, under the table. */
function Key() {
  return (
    <p className={styles.key}>
      <span className={styles.keyItem}>
        <svg width="28" height="12" aria-hidden="true">
          <rect className={styles.vizFill} x="0" y="3" width="16" height="6" rx="3" />
          <rect className={styles.vizOver} x="16" y="3" width="10" height="6" rx="3" />
        </svg>
        Hours used, coral past the allotment
      </span>
      <span className={styles.keyItem}>
        <svg width="6" height="14" aria-hidden="true">
          <rect className={styles.vizTick} x="2" y="0" width="2" height="14" rx="1" />
        </svg>
        Allotment
      </span>
      <span className={styles.keyItem}>
        <svg width="22" height="12" aria-hidden="true">
          <line className={styles.vizProjection} x1="0" x2="18" y1="6" y2="6" />
          <line className={styles.vizProjectionEnd} x1="19" x2="19" y1="2" y2="10" />
        </svg>
        Projected at month end
      </span>
      <span className={styles.keyItem}>
        <svg width="20" height="14" aria-hidden="true">
          <line className={styles.vizBase} x1="0" x2="20" y1="7" y2="7" />
          <rect className={styles.vizOver} x="2" y="1" width="6" height="6" rx="1.5" />
          <rect className={styles.vizUnder} x="12" y="7" width="6" height="5" rx="1.5" />
        </svg>
        Last 6 months: over up, under down
      </span>
    </p>
  );
}

function EmptyMonth({
  slug,
  month,
  missing,
  clientName,
  canEnter,
}: {
  slug: string;
  month: string;
  missing: ReportOptions["retainersWithoutTerms"];
  clientName: (id: string) => string;
  canEnter: boolean;
}) {
  const router = useRouter();
  if (missing.length > 0) {
    const first = missing[0];
    return (
      <EmptyState
        title={`No retainer has terms for ${monthName(month)}`}
        description={`A retainer is in this report from the month its terms start. ${plural(missing.length, "retainer has", "retainers have")} no terms yet; enter the monthly hours and fee on each one's Terms tab.`}
        action={
          canEnter ? (
            <Button variant="primary" icon={<IconRates size={16} />} onClick={() => router.push(`/w/${slug}/projects/${first.id}`)}>
              Enter terms for {clientName(first.clientId)}, {first.name}
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <EmptyState
      title={`No retainers in ${monthName(month)}`}
      description="A retainer is in this report from the month its terms start. Create a project of type Retainer, then enter its monthly hours and fee."
      action={
        <Button variant="primary" onClick={() => router.push(`/w/${slug}/projects`)}>
          Open projects
        </Button>
      }
    />
  );
}

