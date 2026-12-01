"use client";

// "Compare groups" on Agency health: which service line is growing and which is over-serviced.
// A sentence names each; then one row per project group and one small chart per measure (hours
// logged with their change, billable share, fee per hour worked, retainer hours over allotment,
// fees), month by month. Every row of a measure shares one scale, so bars compare across groups.
// Each chart labels its last complete month directly; the figure above it covers the complete
// months. Hours bars open the group's entries for the month.

import Link from "next/link";
import { compareHighlights, type CompareMonth, type GroupSeries } from "@/domain/trends/compare";
import { ColorSquare } from "@/ui/GroupTag";
import { projectColorStyle } from "@/ui/projectColors";
import { entriesHref, hoursWhole, money, moneyShort, monthName, monthShort, percent } from "../../_parts/format";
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
  tone,
}: {
  slug: string;
  months: CompareMonth[];
  value: (m: CompareMonth) => number;
  max: number;
  format: (v: number) => string;
  label: string;
  link: boolean;
  /** "over" draws the bars in the over-allotment color. */
  tone?: "over";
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
        const rect = h > 0 ? <rect className={tone === "over" ? own.compareOver : own.compareBar} x={pct(x)} y={TOP + H - h} width={pct((share / n) * 100)} height={Math.max(1, h)} rx={1.5} /> : null;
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
            {i === last && (v > 0 || tone !== "over") ? (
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

/** A line over the months: the billable share (0 to 1), or fee per hour against the groups' highest. */
function ValueLine({
  months,
  label,
  value,
  max = 1,
  format = percent,
  word = "billable",
}: {
  months: CompareMonth[];
  label: string;
  value: (m: CompareMonth) => number | null;
  max?: number;
  format?: (v: number) => string;
  word?: string;
}) {
  const n = months.length;
  const last = lastComplete(months);
  const x = (i: number) => pct(((i + 0.5) / n) * 100);
  const y = (v: number) => TOP + H - Math.min(1, max > 0 ? v / max : 0) * H;
  const points = months.map((m) => ({ ...m, v: value(m) }));
  const lastPoint = last >= 0 ? points[last] : null;
  return (
    <svg className={own.compareChart} height={TOP + H + 1} role="img" aria-label={label}>
      <line className={own.gridLine} x1="0%" x2="100%" y1={TOP + 0.5} y2={TOP + 0.5} />
      <line className={own.baseLine} x1="0%" x2="100%" y1={TOP + H + 0.5} y2={TOP + H + 0.5} />
      {points.map((m, i) => {
        const next = points[i + 1];
        if (m.v === null || !next || next.v === null) return null;
        return (
          <line
            key={m.month}
            className={own.compareLine}
            x1={x(i)}
            x2={x(i + 1)}
            y1={y(m.v)}
            y2={y(next.v)}
            strokeDasharray={next.partial ? "3 3" : undefined}
          />
        );
      })}
      {points.map((m, i) =>
        m.v === null ? null : (
          <circle key={m.month} className={`${own.compareDot} ${m.partial ? own.partial : ""}`} cx={x(i)} cy={y(m.v)} r={2.5}>
            <title>{`${monthName(m.month)}${m.partial ? ", to date" : ""}: ${format(m.v)} ${word}`}</title>
          </circle>
        ),
      )}
      {lastPoint && lastPoint.v !== null ? (
        <text className={own.valueText} x={x(last)} y={y(lastPoint.v) - 6} textAnchor={last > n * 0.8 ? "end" : "middle"}>
          {format(lastPoint.v)}
        </text>
      ) : null}
    </svg>
  );
}

/** "Up 18% on the 3 months before", or nothing without hours before. */
function growthText(growth: number | null, months: number): string {
  if (growth === null) return "";
  const span = months === 1 ? "the month before" : `the ${months} months before`;
  if (Math.round(growth * 100) === 0) return `Level with ${span}`;
  return `${growth > 0 ? "Up" : "Down"} ${percent(Math.abs(growth))} on ${span}`;
}

export function CompareGroups({ slug, series, showFees }: { slug: string; series: GroupSeries[]; showFees: boolean }) {
  const months = series[0]?.months ?? [];
  const maxHours = Math.max(1, ...series.flatMap((s) => s.months.map((m) => m.loggedMinutes)));
  const maxFees = Math.max(1, ...series.flatMap((s) => s.months.map((m) => m.feeCents)));
  const maxRate = Math.max(1, ...series.flatMap((s) => s.months.map((m) => m.feePerHourCents ?? 0)));
  const maxOver = Math.max(1, ...series.flatMap((s) => s.months.map((m) => m.overMinutes)));
  const first = months[0];
  const lastMonth = months.at(-1);
  const { growing, overServiced } = compareHighlights(series);
  return (
    <section className={`${own.panel} ${own.panelWide}`} aria-labelledby="compare-title">
      <div className={own.panelHead}>
        <h2 id="compare-title" className={own.panelTitle}>
          Project groups by month
        </h2>
        {first && lastMonth ? (
          <p className={own.panelFigure}>
            {monthName(first.month)} to {monthName(lastMonth.month)}, {monthShort(lastMonth.month)} to date. Figures cover complete months. A
            project in two groups counts in both.
          </p>
        ) : null}
      </div>
      {growing || overServiced ? (
        <p className={own.compareSummary}>
          {growing ? (
            <>
              Growing most: <strong>{growing.name}</strong>, hours {growthText(growing.growth, growing.months).toLowerCase()}.{" "}
            </>
          ) : null}
          {overServiced ? (
            <>
              Most hours over retainer allotments: <strong>{overServiced.name}</strong>, {hoursWhole(overServiced.overMinutes)} hours over
              {showFees && overServiced.feePerHourCents !== null ? `, with a fee per hour worked of ${money(overServiced.feePerHourCents)}` : ""}.
            </>
          ) : null}
        </p>
      ) : null}
      <div className={own.compare} data-fees={showFees ? "" : undefined} role="table" aria-label="Project groups by month">
        <div className={own.compareHead} role="row">
          <span role="columnheader">Project group</span>
          <span role="columnheader">Hours logged</span>
          <span role="columnheader">Billable share</span>
          {showFees ? <span role="columnheader">Fee per hour worked</span> : null}
          <span role="columnheader">Hours over retainer allotment</span>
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
              <span className={own.compareChange} data-down={s.totals.growth !== null && s.totals.growth < 0 ? "" : undefined}>
                {growthText(s.totals.growth, s.totals.growthMonths)}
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
              <span className={own.compareChange} />
              <ValueLine months={s.months} value={(m) => m.billableShare} label={`${s.name}: billable share by month`} />
            </span>
            {showFees ? (
              <span className={own.compareCell} role="cell">
                <span className={own.compareLabel}>Fee per hour worked</span>
                <span className={own.compareFigure}>{s.totals.feePerHourCents === null ? "" : money(s.totals.feePerHourCents)}</span>
                <span className={own.compareChange} />
                <ValueLine
                  months={s.months}
                  value={(m) => m.feePerHourCents}
                  max={maxRate}
                  format={(v) => money(v)}
                  word="an hour"
                  label={`${s.name}: fee per hour worked by month`}
                />
              </span>
            ) : null}
            <span className={own.compareCell} role="cell">
              <span className={own.compareLabel}>Hours over retainer allotment</span>
              <span className={own.compareFigure}>
                {s.totals.overMinutes > 0 ? (
                  <>
                    {hoursWhole(s.totals.overMinutes)}
                    <span className={own.compareUnit}> hours</span>
                  </>
                ) : null}
              </span>
              <span className={own.compareChange} />
              <Bars
                slug={slug}
                months={s.months}
                value={(m) => m.overMinutes}
                max={maxOver}
                format={(v) => hoursWhole(v)}
                label={`${s.name}: retainer hours over allotment by month`}
                link={false}
                tone="over"
              />
            </span>
            {showFees ? (
              <span className={own.compareCell} role="cell">
                <span className={own.compareLabel}>Fees</span>
                <span className={own.compareFigure}>{s.totals.feeCents > 0 ? moneyShort(s.totals.feeCents) : ""}</span>
                <span className={own.compareChange} />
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
