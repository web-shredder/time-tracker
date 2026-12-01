"use client";

import Link from "next/link";
import { Fragment } from "react";
import type { TeamRow } from "@/domain/trends/team";
import type { Role } from "@/lib/session";
import type { TeamTrends } from "@/server/reports/trends/team";
import { Avatar } from "@/ui/Avatar";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { Truncate } from "@/ui/columns/Truncate";
import { useColumnSizing, type ColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { EmptyState } from "@/ui/EmptyState";
import { IconTime } from "@/ui/icons";
import { ReportQuery } from "../../_parts/controls";
import { dayName, entriesHref, hoursWhole, monthName, monthShort, percent, rangeName } from "../../_parts/format";
import { Sparkline } from "../_parts/TrendCharts";
import { TrendsHead } from "../_parts/TrendsHead";
import { GroupFilters } from "../../_parts/controls";
import styles from "../../reports.module.css";
import own from "../trends.module.css";

/**
 * Person first, the signals to discuss next, then the figures. People stay in name order: the
 * screen does not rank them, and no person or figure is drawn in an alarm color.
 */
const COLUMNS: ColumnSpec[] = [
  { key: "person", min: 180, sticky: true },
  { key: "signals", width: 264, min: 160, hide: "phone" },
  { key: "spark", width: 148, hide: "tablet" },
  { key: "util", width: 104, phoneWidth: 88 },
  { key: "over", width: 112, hide: "narrow" },
  { key: "under", width: 104, hide: "tablet" },
  { key: "timeOff", width: 96, hide: "tablet" },
  { key: "internal", width: 88, hide: "wide" },
  { key: "clients", width: 96, hide: "wide" },
  { key: "logging", width: 136, hide: "desktop" },
];

export function TeamHealth(props: { slug: string; role: Role; trends: TeamTrends }) {
  return (
    <ReportQuery>
      <Team {...props} />
    </ReportQuery>
  );
}

function Team({ slug, role, trends }: { slug: string; role: Role; trends: TeamTrends }) {
  const { health, range, bucket, from, today, avatars, ownRowOnly } = trends;
  const sizing = useColumnSizing("trends.team", COLUMNS);
  const rows = health.rows;
  const withSignals = rows.filter((r) => r.signals.length > 0);
  const meta =
    bucket === "week"
      ? `The last 13 weeks, ${rangeName(from, today)}, by week. This week is to date.`
      : `${monthName(from)} to ${monthName(today)} by month. Week counts use complete weeks.`;

  return (
    <section className={`${styles.report} ${styles.vizScope}`}>
      <TrendsHead
        slug={slug}
        screen="team"
        role={role}
        title={ownRowOnly ? "Your workload" : "Team health"}
        meta={meta}
        range={range}
        bucket={bucket}
        extra={ownRowOnly ? null : <GroupFilters teams={trends.teams} value={{ team: trends.team }} />}
      />
      {rows.length === 0 && trends.team ? (
        <EmptyState title="No people on this team" description="No person on this team has capacity in this range. Add people on the Team screen, or clear the filter." />
      ) : rows.length === 0 ? (
        <EmptyState title="No people in this range" description="Team health lists the people of the workspace with their capacity and logged time." />
      ) : (
        <>
          <p className={own.attention}>
            {withSignals.length === 0 ? (
              <>{ownRowOnly ? "No workload or logging signal in this range." : `No workload or logging signal for the ${rows.length} people in this range.`}</>
            ) : ownRowOnly ? (
              <>Signals to look at: {withSignals[0].signals.map((s) => s.text.charAt(0).toLowerCase() + s.text.slice(1)).join("; ")}.</>
            ) : (
              <>
                Signals to discuss with {withSignals.length === 1 ? "one person" : `${withSignals.length} people`}:{" "}
                {withSignals.map((r, i) => (
                  <Fragment key={r.memberId}>
                    {i > 0 ? (i === withSignals.length - 1 ? " and " : ", ") : null}
                    <span className={own.attentionName}>{r.name}</span> ({r.signals.map((s) => s.text.charAt(0).toLowerCase() + s.text.slice(1)).join("; ")})
                  </Fragment>
                ))}
                .
              </>
            )}
          </p>
          <SizedTable sizing={sizing} cardClassName={styles.card} className={styles.table} caption="Team health">
            <thead>
              <tr>
                <HeadCell sizing={sizing} col="person" label="Person">
                  Person
                </HeadCell>
                <HeadCell sizing={sizing} col="signals" label="Signals">
                  Signals to discuss
                </HeadCell>
                <HeadCell sizing={sizing} col="spark" label="Logged against capacity">
                  {bucket === "week" ? "Hours by week" : "Hours by month"}
                </HeadCell>
                <HeadCell sizing={sizing} col="util" label="Utilization" className={styles.num}>
                  Utilization
                </HeadCell>
                <HeadCell sizing={sizing} col="over" label="Weeks over capacity" className={styles.num}>
                  Weeks over
                </HeadCell>
                <HeadCell sizing={sizing} col="under" label="Weeks under half" className={styles.num}>
                  Under half
                </HeadCell>
                <HeadCell sizing={sizing} col="timeOff" label="Time off" className={styles.num}>
                  Time off
                </HeadCell>
                <HeadCell sizing={sizing} col="internal" label="Internal share" className={styles.num}>
                  Internal
                </HeadCell>
                <HeadCell sizing={sizing} col="clients" label="Clients a month" className={styles.num}>
                  Clients a month
                </HeadCell>
                <HeadCell sizing={sizing} col="logging" label="Logging delay" className={styles.num}>
                  Logging delay
                </HeadCell>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <PersonRow key={r.memberId} slug={slug} row={r} avatar={avatars[r.memberId] ?? null} sizing={sizing} bucket={bucket} target={health.targetPct} />
              ))}
            </tbody>
          </SizedTable>
          <p className={styles.note}>
            These are signals to talk through with each person, not scores. Utilization is billable hours over available hours (weekly hours spread over
            Monday to Friday, minus company holidays and time off), against the {health.targetPct}% target. Weeks over: complete weeks logged above 110% of available hours, with the
            longest run. Under half: complete weeks under 50%. Internal: the share of logged hours on internal projects. Logging delay: the median days from an
            entry&apos;s date to when it was written, and the share written more than 3 days late; imported entries are left out.
          </p>
        </>
      )}
    </section>
  );
}

function PersonRow({ slug, row, avatar, sizing, bucket, target }: { slug: string; row: TeamRow; avatar: string | null; sizing: ColumnSizing; bucket: "month" | "week"; target: number }) {
  const td = sizing.cell;
  // Someone who logged nothing (an owner who does not track time) has no figures to read.
  const none = row.loggedMinutes === 0 && row.timeOffMinutes === 0;
  const label = (p: TeamRow["points"][number]) => (bucket === "week" ? `week of ${dayName(p.start)}` : monthShort(p.start));
  return (
    <tr>
      <td {...td("person")}>
        <span className={styles.nameCell}>
          <Avatar name={row.name} src={avatar} size={20} />
          <span className={styles.nameStack}>
            <Truncate text={row.name} />
            {row.signals[0] ? <span className={styles.phoneOnly}>{row.signals[0].text}</span> : null}
          </span>
        </span>
      </td>
      <td {...td("signals")}>
        {row.signals.length > 0 ? (
          <span className={own.signals}>
            {row.signals.map((s) => (
              <span key={s.kind} className={own.flag}>
                <IconTime size={16} />
                <span>{s.text}</span>
              </span>
            ))}
          </span>
        ) : none ? (
          <span className={styles.faint}>No time logged in this range</span>
        ) : null}
      </td>
      <td {...td("spark")}>
        <Sparkline
          values={row.points.map((p) => p.loggedMinutes)}
          reference={row.points.map((p) => p.availableMinutes)}
          partialLast={row.points.at(-1)?.partial}
          width={128}
          label={`${row.name}, hours logged against available hours: ${row.points
            .map((p) => `${label(p)} ${hoursWhole(p.loggedMinutes)} of ${hoursWhole(p.availableMinutes)}`)
            .join(", ")}`}
        />
      </td>
      <td {...td("util", styles.num)}>
        {row.utilization !== null && !none ? (
          <Link className={styles.figureLink} href={entriesHref(slug, { ...row.filters.logged, billable: true })} title={`Target ${target}%`}>
            {percent(row.utilization)}
          </Link>
        ) : null}
      </td>
      <td {...td("over", styles.num)}>
        {row.weeksOver > 0 ? (
          <span className={own.twoLine}>
            <span>
              {row.weeksOver} of {row.completeWeeks}
            </span>
            <span>longest run {row.longestOverRun}</span>
          </span>
        ) : null}
      </td>
      <td {...td("under", styles.num)}>{row.weeksUnderHalf > 0 && !none ? `${row.weeksUnderHalf} of ${row.completeWeeks}` : null}</td>
      <td {...td("timeOff", styles.num)}>
        {row.timeOffMinutes > 0 ? (
          <Link className={styles.figureLink} href={entriesHref(slug, row.filters.timeOff)}>
            {hoursWhole(row.timeOffMinutes)} h
          </Link>
        ) : null}
      </td>
      <td {...td("internal", styles.num)}>
        {row.internalShare !== null && row.internalShare > 0 ? (
          <Link className={styles.figureLink} href={entriesHref(slug, row.filters.internal)}>
            {percent(row.internalShare)}
          </Link>
        ) : null}
      </td>
      <td {...td("clients", styles.num)}>{row.clientsPerMonth !== null ? row.clientsPerMonth.toFixed(1) : null}</td>
      <td {...td("logging", styles.num)}>
        {row.medianDelayDays !== null ? (
          <span className={own.twoLine}>
            <span>
              median {Math.round(row.medianDelayDays)} {Math.round(row.medianDelayDays) === 1 ? "day" : "days"}
            </span>
            <span>{row.lateShare !== null ? `${percent(row.lateShare)} over 3 days` : ""}</span>
          </span>
        ) : null}
      </td>
    </tr>
  );
}
