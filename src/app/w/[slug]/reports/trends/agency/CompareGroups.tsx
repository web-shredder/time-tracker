"use client";

// "Compare groups" on Agency health: one row per project group and one small chart per measure
// (hours logged, billable share, fees), month by month. Every row of a measure shares one scale,
// so bars compare across groups. Each chart labels its last complete month directly; the figure
// above it is the total (or, for the share, the share) over the complete months. Hours bars open
// the group's entries for the month.

import Link from "next/link";
import type { CompareMonth, GroupSeries } from "@/domain/trends/compare";
import { ColorSquare } from "@/ui/GroupTag";
import { projectColorStyle } from "@/ui/projectColors";
import { entriesHref, hoursWhole, moneyShort, monthName, monthShort, percent } from "../../_parts/format";
import own from "../trends.module.css";

const H = 40;
const TOP = 14;
const pct = (n: number) => `${n}%`;

function lastComplete(months: CompareMonth[]): number {
  for (let i = months.length - 1; i >= 0; i--) if (!months[i].partial) return i;
  return -1;
}

function Bars({
  slug,
  months,
  value,
  max,
  format,
  label,
  link,
}: {
  slug: string;
  months: CompareMonth[];
  value: (m: CompareMonth) => number;
  max: number;
  format: (v: number) => string;
  label: string;
  link: boolean;
}) {
  const n = months.length;
  const last = lastComplete(months);
  const share = n <= 6 ? 0.4 : n <= 13 ? 0.6 : 0.7;
  return (
    <svg className={own.compareChart} height={TOP + H + 1} role="img" aria-label={label}>
      <line className={own.baseLine} x1="0%" x2="100%" y1={TOP + H + 0.5} y2={TOP + H + 0.5} />
      {months.map((m, i) => {
        const v = value(m);
        const h = max > 0 ? (Math.max(0, v) / max) * H : 0;
        const x = ((i + 0.5 - share / 2) / n) * 100;
        const rect = h > 0 ? <rect className={own.compareBar} x={pct(x)} y={TOP + H - h} width={pct((share / n) * 100)} height={Math.max(1, h)} rx={1.5} /> : null;
        const name = `${monthName(m.month)}${m.partial ? ", to date" : ""}: ${format(v)}`;
        return (
          <g key={m.month} className={m.partial ? own.partial : undefined}>
            {link ? (
              <Link href={entriesHref(slug, m.filter)} className={own.hitLink} aria-label={name}>
                <title>{name}</title>
                <rect className={own.hit} x={pct((i / n) * 100)} y={0} width={pct(100 / n)} height={TOP + H} />
                {rect}
              </Link>
            ) : (
              <>
                <title>{name}</title>
                {rect}
              </>
            )}
            {i === last ? (
              <text className={own.valueText} x={pct(((i + 0.5) / n) * 100)} y={TOP + H - h - 4} textAnchor={i > n * 0.8 ? "end" : "middle"}>
                {format(v)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function ShareLine({ months, label }: { months: CompareMonth[]; label: string }) {
  const n = months.length;
  const last = lastComplete(months);
  const x = (i: number) => pct(((i + 0.5) / n) * 100);
  const y = (v: number) => TOP + H - Math.min(1, v) * H;
  return (
    <svg className={own.compareChart} height={TOP + H + 1} role="img" aria-label={label}>
      <line className={own.gridLine} x1="0%" x2="100%" y1={TOP + 0.5} y2={TOP + 0.5} />
      <line className={own.baseLine} x1="0%" x2="100%" y1={TOP + H + 0.5} y2={TOP + H + 0.5} />
      {months.map((m, i) => {
        const next = months[i + 1];
        if (m.billableShare === null || !next || next.billableShare === null) return null;
        return (
          <line
            key={m.month}
            className={own.compareLine}
            x1={x(i)}
            x2={x(i + 1)}
            y1={y(m.billableShare)}
            y2={y(next.billableShare)}
            strokeDasharray={next.partial ? "3 3" : undefined}
          />
        );
      })}
      {months.map((m, i) =>
        m.billableShare === null ? null : (
          <circle key={m.month} className={`${own.compareDot} ${m.partial ? own.partial : ""}`} cx={x(i)} cy={y(m.billableShare)} r={2.5}>
            <title>{`${monthName(m.month)}${m.partial ? ", to date" : ""}: ${percent(m.billableShare)} billable`}</title>
          </circle>
        ),
      )}
      {last >= 0 && months[last].billableShare !== null ? (
        <text className={own.valueText} x={x(last)} y={y(months[last].billableShare!) - 6} textAnchor={last > n * 0.8 ? "end" : "middle"}>
          {percent(months[last].billableShare!)}
        </text>
      ) : null}
    </svg>
  );
}

export function CompareGroups({ slug, series, showFees }: { slug: string; series: GroupSeries[]; showFees: boolean }) {
  const months = series[0]?.months ?? [];
  const maxHours = Math.max(1, ...series.flatMap((s) => s.months.map((m) => m.loggedMinutes)));
  const maxFees = Math.max(1, ...series.flatMap((s) => s.months.map((m) => m.feeCents)));
  const first = months[0];
  const lastMonth = months.at(-1);
  return (
    <section className={`${own.panel} ${own.panelWide}`} aria-labelledby="compare-title">
      <div className={own.panelHead}>
        <h2 id="compare-title" className={own.panelTitle}>
          Project groups by month
        </h2>
        {first && lastMonth ? (
          <p className={own.panelFigure}>
            {monthName(first.month)} to {monthName(lastMonth.month)}, {monthShort(lastMonth.month)} to date. Figures are totals over complete months. A
            project in two groups counts in both.
          </p>
        ) : null}
      </div>
      <div className={own.compare} data-fees={showFees ? "" : undefined} role="table" aria-label="Project groups by month">
        <div className={own.compareHead} role="row">
          <span role="columnheader">Project group</span>
          <span role="columnheader">Hours logged</span>
          <span role="columnheader">Billable share</span>
          {showFees ? <span role="columnheader">Fees</span> : null}
        </div>
        {series.map((s) => (
          <div key={s.groupId} className={own.compareRow} role="row" style={projectColorStyle(s.color)}>
            <span className={own.compareName} role="rowheader">
              <ColorSquare color={s.color} size={12} />
              <span>{s.name}</span>
            </span>
            <span className={own.compareCell} role="cell">
              <span className={own.compareLabel}>Hours logged</span>
              <span className={own.compareFigure}>
                {hoursWhole(s.totals.loggedMinutes)}
                <span className={own.compareUnit}> hours</span>
              </span>
              <Bars
                slug={slug}
                months={s.months}
                value={(m) => m.loggedMinutes}
                max={maxHours}
                format={(v) => hoursWhole(v)}
                label={`${s.name}: hours logged by month`}
                link
              />
            </span>
            <span className={own.compareCell} role="cell">
              <span className={own.compareLabel}>Billable share</span>
              <span className={own.compareFigure}>{s.totals.billableShare === null ? "" : percent(s.totals.billableShare)}</span>
              <ShareLine months={s.months} label={`${s.name}: billable share by month`} />
            </span>
            {showFees ? (
              <span className={own.compareCell} role="cell">
                <span className={own.compareLabel}>Fees</span>
                <span className={own.compareFigure}>{s.totals.feeCents > 0 ? moneyShort(s.totals.feeCents) : ""}</span>
                <Bars
                  slug={slug}
                  months={s.months}
                  value={(m) => m.feeCents}
                  max={maxFees}
                  format={(v) => moneyShort(v)}
                  label={`${s.name}: fees by month`}
                  link={false}
                />
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}
