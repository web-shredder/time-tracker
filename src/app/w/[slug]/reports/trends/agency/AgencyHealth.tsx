"use client";

import Link from "next/link";
import type { AgencyTrends } from "@/server/reports/trends/agency";
import type { AgencyMonth } from "@/domain/trends/agency";
import { quarterLabel } from "@/domain/trends/changes";
import { quarterEnd, TERMS_HISTORY_FROM } from "@/domain/trends/range";
import type { Role } from "@/lib/session";
import { EmptyState } from "@/ui/EmptyState";
import { IconProjectedOver, IconUnder } from "@/ui/icons";
import { entriesHref, groupsHref, hoursWhole, money, moneyShort, monthName, monthShort, percent } from "../../_parts/format";
import { GroupFilters, ReportQuery, useQueryNav } from "../../_parts/controls";
import { Tabs } from "@/ui/Tabs";
import { CompareGroups } from "./CompareGroups";
import { ColumnChart, FigureRow, Legend, LineChart, Sparkline, type Column } from "../_parts/TrendCharts";
import { TrendsHead } from "../_parts/TrendsHead";
import styles from "../../reports.module.css";
import own from "../trends.module.css";
import { monthEndOf } from "@/domain/reports/dates";
import { aiMoney, formatTokens, usageHref } from "../../../_usage/format";

export function AgencyHealth(props: { slug: string; role: Role; trends: AgencyTrends; view: "health" | "compare" }) {
  return (
    <ReportQuery>
      <Agency {...props} />
    </ReportQuery>
  );
}

const yearOf = (month: string, i: number) => (i === 0 || month.slice(5, 7) === "01" ? month.slice(0, 4) : undefined);

function monthColumn(slug: string, m: { month: string; partial: boolean }, i: number, href: string, aria: string, lines: string[]): Column {
  const title = `${monthName(m.month)}${m.partial ? ", to date" : ""}`;
  return { key: m.month, label: monthShort(m.month), year: yearOf(m.month, i), partial: m.partial, href, aria: `${title}: ${aria}`, tooltip: { title, lines } };
}

function Agency({ slug, role, trends, view }: { slug: string; role: Role; trends: AgencyTrends; view: "health" | "compare" }) {
  const { go } = useQueryNav();
  const activeGroups = trends.groups.filter((g) => !g.archived);
  const { health, range } = trends;
  const months = health.months;
  const first = months[0];
  const lastComplete = [...months].reverse().find((m) => !m.partial) ?? null;
  const current = months.at(-1)!;
  const imported = health.importedMonths.some((m) => m < TERMS_HISTORY_FROM);
  const hasData = months.some((m) => m.loggedMinutes > 0);

  const meta = `${monthName(first.month)} to ${monthName(current.month)} by month. ${monthName(current.month, true).split(" ")[0]} is to date.`;

  return (
    <section className={`${styles.report} ${styles.vizScope}`}>
      <TrendsHead
        slug={slug}
        screen="agency"
        role={role}
        title="Agency health"
        meta={meta}
        range={range}
        extra={
          activeGroups.length > 0 ? (
            <>
              <Tabs
                size="sm"
                aria-label="View"
                value={view}
                onChange={(v) => go({ view: v === "compare" ? "compare" : null, pgroup: null })}
                items={[
                  { value: "health", label: "Overview" },
                  { value: "compare", label: "Compare groups" },
                ]}
              />
              {view === "health" ? <GroupFilters projectGroups={trends.groups} value={{ pgroup: trends.projectGroup }} /> : null}
            </>
          ) : null
        }
      />
      {view === "compare" && trends.compare ? (
        trends.compare.length === 0 ? (
          <EmptyState title="No project groups" description="Create project groups on the Projects screen to compare them here." />
        ) : (
          <CompareGroups slug={slug} series={trends.compare} showFees />
        )
      ) : !hasData ? (
        <EmptyState title="No time in this range" description="Agency health shows hours, fees and retainers by month once time is logged. Choose a longer range." />
      ) : (
        <>
          <WhatChanged slug={slug} trends={trends} />
          <div className={own.grid}>
            <HoursPanel slug={slug} months={months} lastComplete={lastComplete} />
            <DeliveryPanel slug={slug} trends={trends} imported={imported} />
            <FeesPanel slug={slug} months={months} lastComplete={lastComplete} costVisible={health.costVisible} />
            {health.teamVisible ? <UtilizationPanel slug={slug} months={months} lastComplete={lastComplete} targetPct={health.targetPct} /> : null}
            <ConcentrationPanel slug={slug} trends={trends} />
            {months.some((m) => m.aiRequests > 0) ? <AiUsagePanel slug={slug} months={months} lastComplete={lastComplete} costVisible={health.costVisible} /> : null}
            <InternalPanel slug={slug} trends={trends} />
          </div>
        </>
      )}
    </section>
  );
}

function WhatChanged({ slug, trends }: { slug: string; trends: AgencyTrends }) {
  const { changes } = trends;
  return (
    <section className={own.changes} aria-labelledby="what-changed">
      <h2 id="what-changed" className={own.changesTitle}>
        What changed
      </h2>
      {changes.length === 0 ? (
        <p className={own.change}>No measure moved by 10% or 3 points between the last two complete months.</p>
      ) : (
        <ul className={own.changeList}>
          {changes.map((c) => (
            <li key={c.measure} className={own.change}>
              {c.direction === "up" ? <IconProjectedOver size={16} aria-label="Rose" /> : <IconUnder size={16} aria-label="Fell" />}
              {c.filter ? (
                <Link className={own.changeLink} href={entriesHref(slug, c.filter)}>
                  {c.text}
                </Link>
              ) : (
                <span>{c.text}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Panel({ title, figure, children, wide }: { title: string; figure?: React.ReactNode; children: React.ReactNode; wide?: boolean }) {
  return (
    <section className={`${own.panel} ${wide ? own.panelWide : ""}`} aria-label={title}>
      <div className={own.panelHead}>
        <h2 className={own.panelTitle}>{title}</h2>
        {figure ? <p className={own.panelFigure}>{figure}</p> : null}
      </div>
      {children}
    </section>
  );
}

function HoursPanel({ slug, months, lastComplete }: { slug: string; months: AgencyMonth[]; lastComplete: AgencyMonth | null }) {
  const columns = months.map((m, i) =>
    monthColumn(
      slug,
      m,
      i,
      entriesHref(slug, m.filters.logged),
      `${hoursWhole(m.loggedMinutes)} hours logged, ${m.billableShare === null ? "none" : percent(m.billableShare)} billable`,
      [`${hoursWhole(m.loggedMinutes)} hours logged`, `${hoursWhole(m.billableMinutes)} billable, ${m.billableShare === null ? "0%" : percent(m.billableShare)}`, `${hoursWhole(m.nonBillableMinutes)} non-billable`],
    ),
  );
  return (
    <Panel
      title="Hours logged"
      figure={
        lastComplete ? (
          <>
            {monthName(lastComplete.month)}: <strong>{hoursWhole(lastComplete.loggedMinutes)} hours</strong>,{" "}
            <strong>{lastComplete.billableShare === null ? "0%" : percent(lastComplete.billableShare)}</strong> billable. Time off is left out.
          </>
        ) : null
      }
    >
      <ColumnChart
        label="Hours logged by month, billable and non-billable, with the billable share above each month"
        columns={columns}
        stacks={months.map((m) => [
          { value: m.billableMinutes, tone: "billable" },
          { value: m.nonBillableMinutes, tone: "other" },
        ])}
        tops={months.map((m) => (m.billableShare === null ? null : percent(m.billableShare)))}
      />
      <Legend
        items={[
          { label: "Billable hours", swatch: "billable" },
          { label: "Non-billable hours", swatch: "other" },
        ]}
      />
      <p className={own.caveat}>The percent above each month is its billable share. Open a month for its entries.</p>
    </Panel>
  );
}

function UtilizationPanel({ slug, months, lastComplete, targetPct }: { slug: string; months: AgencyMonth[]; lastComplete: AgencyMonth | null; targetPct: number }) {
  const columns = months.map((m, i) =>
    monthColumn(
      slug,
      m,
      i,
      `/w/${slug}/reports/capacity?period=month&from=${m.month}&to=${m.filters.logged.to}`,
      `${m.utilization === null ? "no available hours" : `${percent(m.utilization)} utilization`}`,
      [
        `${m.utilization === null ? "No available hours" : `${percent(m.utilization)} of available hours billable`}`,
        `${hoursWhole(m.availableMinutes ?? 0)} hours available${m.partial ? " to date" : ""}`,
        `Target ${targetPct}%`,
      ],
    ),
  );
  // The axis reaches past the target and the highest month, so the target line is always drawn.
  const max = Math.max(targetPct / 100, ...months.map((m) => m.utilization ?? 0));
  return (
    <Panel
      title="Team utilization"
      figure={
        lastComplete && lastComplete.utilization !== null ? (
          <>
            {monthName(lastComplete.month)}: <strong>{percent(lastComplete.utilization)}</strong> of available hours were billable, against a {targetPct}% target.
          </>
        ) : null
      }
    >
      <LineChart
        label={`Team utilization by month against the ${targetPct}% target`}
        columns={columns}
        series={[{ key: "u", values: months.map((m) => m.utilization) }]}
        yMax={Math.ceil(max * 10 + 0.5) / 10}
        format={(v) => percent(v)}
        reference={{ value: targetPct / 100, label: `Target ${targetPct}%` }}
      />
      <p className={own.caveat}>Billable hours over available hours: weekly hours spread over Monday to Friday, minus company holidays and time off. Open a month for the Capacity report.</p>
    </Panel>
  );
}

function FeesPanel({ slug, months, lastComplete, costVisible }: { slug: string; months: AgencyMonth[]; lastComplete: AgencyMonth | null; costVisible: boolean }) {
  const columns = months.map((m, i) =>
    monthColumn(
      slug,
      m,
      i,
      `/w/${slug}/reports/efficiency?from=${m.month.slice(0, 7)}&to=${m.month.slice(0, 7)}`,
      `${money(m.feeCents)} in fees${m.feePerHourCents !== null ? `, ${money(m.feePerHourCents)} per hour worked` : ""}`,
      [
        `${money(m.feeCents)} in fees`,
        `${money(m.retainerFeeCents)} retainer fees, ${money(m.hourlyFeeCents)} hourly`,
        m.feePerHourCents !== null ? `${money(m.feePerHourCents)} per hour worked` : "Fee per hour after the month ends",
        ...(costVisible && m.costCents !== null ? [`${money(m.costCents)} cost${m.marginCents !== null ? `, ${money(m.marginCents)} margin` : ""}`] : []),
      ],
    ),
  );
  return (
    <Panel
      title="Fees and fee per hour worked"
      figure={
        lastComplete ? (
          <>
            {monthName(lastComplete.month)}: <strong>{money(lastComplete.feeCents)}</strong> in fees,{" "}
            <strong>{lastComplete.feePerHourCents !== null ? money(lastComplete.feePerHourCents) : "no hours"}</strong> per hour on client work
            {costVisible && lastComplete.marginCents !== null ? (
              <>
                , <strong>{money(lastComplete.marginCents)}</strong> margin
              </>
            ) : null}
            .
          </>
        ) : null
      }
    >
      <ColumnChart
        label="Fees by month: retainer fees and hourly billable amounts"
        columns={columns}
        stacks={months.map((m) => [
          { value: m.retainerFeeCents, tone: "billable" },
          { value: m.hourlyFeeCents, tone: "other" },
        ])}
        tops={months.map((m) => (m.feeCents > 0 ? moneyShort(m.feeCents) : null))}
        height={120}
      />
      <FigureRow label="Fee per hour worked" values={months.map((m) => (m.feePerHourCents === null ? null : moneyShort(m.feePerHourCents)))} />
      {costVisible ? (
        <>
          <FigureRow label="Cost" values={months.map((m) => (m.costCents === null || m.partial ? null : moneyShort(m.costCents)))} muted={months.map(() => true)} />
          <FigureRow label="Margin" values={months.map((m) => (m.marginCents === null ? null : moneyShort(m.marginCents)))} />
        </>
      ) : null}
      <Legend
        items={[
          { label: "Retainer fees", swatch: "billable" },
          { label: "Hourly billable amount", swatch: "other" },
        ]}
      />
    </Panel>
  );
}

/** AI usage by month beside the hours: cost and its share of cost for an owner; requests and tokens for others. */
function AiUsagePanel({ slug, months, lastComplete, costVisible }: { slug: string; months: AgencyMonth[]; lastComplete: AgencyMonth | null; costVisible: boolean }) {
  const href = (m: AgencyMonth) => usageHref(slug, { from: m.month, to: monthEndOf(m.month) });
  const value = (m: AgencyMonth) => (costVisible ? (m.aiCostCents ?? 0) : m.aiRequests);
  const text = (m: AgencyMonth) => (costVisible ? aiMoney(m.aiCostCents ?? 0) : `${m.aiRequests.toLocaleString("en-US")} requests`);
  const columns = months.map((m, i) =>
    monthColumn(slug, m, i, href(m), `${text(m)} of AI usage`, [
      costVisible ? `${aiMoney(m.aiCostCents ?? 0)} AI cost` : `${m.aiRequests.toLocaleString("en-US")} requests`,
      ...(costVisible && m.aiCostShare !== null ? [`${percent(m.aiCostShare)} of cost on client work`] : []),
      `${formatTokens(m.aiTokensIn)} tokens in, ${formatTokens(m.aiTokensOut)} out`,
    ]),
  );
  return (
    <Panel
      title={costVisible ? "AI cost by month" : "AI requests by month"}
      figure={
        lastComplete ? (
          <>
            {monthName(lastComplete.month)}:{" "}
            <Link className={styles.figureLink} href={href(lastComplete)}>
              <strong>{text(lastComplete)}</strong>
            </Link>
            {costVisible && lastComplete.aiCostShare !== null ? (
              <>
                , <strong>{percent(lastComplete.aiCostShare)}</strong> of the cost of client work
              </>
            ) : null}
            .
          </>
        ) : null
      }
    >
      <ColumnChart
        label={costVisible ? "AI cost by month" : "AI requests by month"}
        columns={columns}
        stacks={months.map((m) => [{ value: value(m), tone: "other" }])}
        tops={months.map((m) => (value(m) > 0 ? (costVisible ? moneyShort(m.aiCostCents ?? 0) : m.aiRequests.toLocaleString("en-US")) : null))}
        height={96}
      />
      {costVisible ? (
        <FigureRow label="Share of cost" values={months.map((m) => (m.aiCostShare === null || m.aiRequests === 0 ? null : percent(m.aiCostShare)))} />
      ) : (
        <FigureRow label="Tokens in" values={months.map((m) => (m.aiTokensIn > 0 ? formatTokens(m.aiTokensIn) : null))} />
      )}
    </Panel>
  );
}

function DeliveryPanel({ slug, trends, imported }: { slug: string; trends: AgencyTrends; imported: boolean }) {
  const d = trends.health.delivery;
  if (d.length === 0) return null;
  const last = d.at(-1)!;
  const names = new Map(trends.health.retainerNames.map((r) => [r.projectId, r.clientName]));
  const overNames = [...new Set(last.overProjectIds.map((id) => names.get(id)).filter((n): n is string => Boolean(n)))];
  const columns: Column[] = d.map((m, i) => {
    const title = monthName(m.month);
    return {
      key: m.month,
      label: monthShort(m.month),
      year: yearOf(m.month, i),
      href: `/w/${slug}/reports/retainers?month=${m.month.slice(0, 7)}${m.over ? "&status=over" : ""}`,
      aria: `${title}: ${m.over} over, ${m.onTrack} on track, ${m.under} under, ${hoursWhole(m.overMinutes)} hours over allotment`,
      tooltip: {
        title,
        lines: [`${m.over} over, ${m.onTrack} on track, ${m.under} under`, `${hoursWhole(m.overMinutes)} hours over allotment`, ...(m.noHours ? [`${m.noHours} with no hours set`] : [])],
      },
    };
  });
  return (
    <Panel
      title="Retainer delivery"
      figure={
        <>
          {monthName(last.month)}: <strong>{last.over}</strong> of {last.over + last.onTrack + last.under} retainers over their hours by{" "}
          <strong>{hoursWhole(last.overMinutes)} hours</strong>
          {overNames.length ? <>: {overNames.join(", ")}</> : null}.
        </>
      }
    >
      <ColumnChart
        label="Retainers over, on track and under their hours by complete month"
        columns={columns}
        stacks={d.map((m) => [
          { value: m.over, tone: "over" },
          { value: m.onTrack, tone: "billable" },
          { value: m.under, tone: "under" },
        ])}
        height={120}
      />
      <FigureRow label="Hours over allotment" values={d.map((m) => (m.overMinutes > 0 ? `+${hoursWhole(m.overMinutes)}` : null))} />
      <Legend
        items={[
          { label: "Over", swatch: "over" },
          { label: "On track", swatch: "billable" },
          { label: "Under half", swatch: "under" },
        ]}
      />
      {imported ? (
        <p className={own.caveat}>
          Months before {monthName(TERMS_HISTORY_FROM)} use each retainer&apos;s current allotment: the previous system kept no history of terms.
        </p>
      ) : null}
    </Panel>
  );
}

function ConcentrationPanel({ slug, trends }: { slug: string; trends: AgencyTrends }) {
  const q = trends.health.quarters;
  if (q.length === 0) return null;
  const lastFull = [...q].reverse().find((x) => !x.partial) ?? q.at(-1)!;
  const columns: Column[] = q.map((x, i) => {
    const title = `${quarterLabel(x.quarter)}${x.partial ? ", to date" : ""}`;
    const to = quarterEnd(x.quarter) < trends.today ? quarterEnd(x.quarter) : trends.today;
    return {
      key: x.quarter,
      label: quarterLabel(x.quarter).split(" ")[0],
      year: i === 0 || x.quarter.slice(5, 7) === "01" ? x.quarter.slice(0, 4) : undefined,
      partial: x.partial,
      href: groupsHref(slug, { from: x.quarter < trends.health.months[0].month ? trends.health.months[0].month : x.quarter, to, billable: true, projectTypes: ["retainer", "fixed_fee", "hourly"] }, "client"),
      aria: `${title}: largest client ${x.topShare === null ? "none" : percent(x.topShare)}, largest five ${x.topFiveShare === null ? "none" : percent(x.topFiveShare)} of billable hours`,
      tooltip: {
        title,
        lines: [
          x.topClient ? `Largest: ${x.topClient.clientName}, ${percent(x.topShare ?? 0)}` : "No billable hours",
          `Largest five: ${x.topFiveShare === null ? "none" : percent(x.topFiveShare)}`,
          `${x.clientCount} clients with billable hours`,
          ...(x.topFeeShare !== null ? [`Fees: largest ${percent(x.topFeeShare)}, five ${percent(x.topFiveFeeShare ?? 0)}`] : []),
        ],
      },
    };
  });
  return (
    <Panel
      title="Client concentration"
      figure={
        lastFull.topClient && lastFull.topShare !== null ? (
          <>
            {quarterLabel(lastFull.quarter)}: <strong>{lastFull.topClient.clientName}</strong> held <strong>{percent(lastFull.topShare)}</strong> of billable hours; the
            largest five held <strong>{percent(lastFull.topFiveShare ?? 0)}</strong>.
          </>
        ) : null
      }
    >
      <LineChart
        label="Share of billable hours held by the largest client and the largest five, by quarter"
        columns={columns}
        series={[
          { key: "five", ink: true, values: q.map((x) => x.topFiveShare), label: "Five" },
          { key: "top", values: q.map((x) => x.topShare), label: "Largest" },
        ]}
        yMax={1}
        format={(v) => percent(v)}
      />
      {q.some((x) => x.topFeeShare !== null) ? (
        <FigureRow label="Share of fees, largest client" values={q.map((x) => (x.topFeeShare === null ? null : percent(x.topFeeShare)))} />
      ) : null}
      <Legend
        items={[
          { label: "Largest client", swatch: "line" },
          { label: "Largest five clients", swatch: "ink" },
        ]}
      />
    </Panel>
  );
}

function InternalPanel({ slug, trends }: { slug: string; trends: AgencyTrends }) {
  const rows = trends.health.internal;
  const months = trends.health.months;
  const total = rows.reduce((s, r) => s + r.totalMinutes, 0);
  return (
    <Panel
      title="Non-billable time by internal project"
      figure={
        <>
          <strong>{hoursWhole(total)} hours</strong> from {monthName(months[0].month)} to {monthName(months.at(-1)!.month)}, largest first.
        </>
      }
    >
      {rows.length === 0 ? (
        <p className={own.caveat}>No non-billable time on internal projects in this range.</p>
      ) : (
        <ul className={own.rankList}>
          {rows.slice(0, 8).map((r) => (
            <li key={r.projectId} className={own.rankRow}>
              <span className={own.rankName}>
                <span className={styles.nameText}>{r.projectName}</span>
                <span className={own.rankSub}>{r.clientName}</span>
              </span>
              <Sparkline values={r.months} partialLast tone="other" width={128} label={`${r.projectName} non-billable hours by month: ${r.months.map((m) => hoursWhole(m)).join(", ")}`} />
              <Link className={`${styles.figureLink} ${own.rankFigure}`} href={entriesHref(slug, r.filter)}>
                {hoursWhole(r.totalMinutes)}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
