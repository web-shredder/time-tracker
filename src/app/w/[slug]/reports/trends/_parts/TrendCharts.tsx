"use client";

// Hand-built SVG charts for the Trends screens. x positions are percentages of the plot's width,
// so a chart fills its card at any width without measuring it; y positions are pixels. Each
// column (a month, a week or a quarter) is one link with its own tooltip on hover and keyboard
// focus, and opens the entries or the report behind it. Text is 11px in ink tokens; color
// carries the series only, and each chart names its series in words.

import Link from "next/link";
import { useState, type ReactNode } from "react";
import styles from "../trends.module.css";

export type Tone = "billable" | "other" | "over" | "under" | "neutral";

const FILL: Record<Tone, string> = {
  billable: styles.fillBillable,
  other: styles.fillOther,
  over: styles.fillOver,
  under: styles.fillUnder,
  neutral: styles.fillNeutral,
};

export type Column = {
  key: string;
  /** "Nov" */
  label: string;
  /** Shown under the label at January and at the first column, such as "2026". */
  year?: string;
  partial?: boolean;
  href: string;
  /** The link's accessible name: the period and its figures in words. */
  aria: string;
  tooltip: { title: string; lines: string[] };
};

const pct = (n: number) => `${n}%`;

/** Which columns carry a text label: all up to 13, otherwise every third and the last. */
export function labeled(i: number, n: number): boolean {
  if (n <= 13) return true;
  return (n - 1 - i) % 3 === 0;
}

/** Under 768px wide, only every third label shows (and the last), so 12 or more do not collide. */
function phone(i: number, n: number): string | undefined {
  return n <= 6 || (n - 1 - i) % 3 === 0 ? undefined : styles.phoneHide;
}

function Tooltip({ index, n, tooltip }: { index: number; n: number; tooltip: Column["tooltip"] }) {
  const left = ((index + 0.5) / n) * 100;
  // Keep the box inside the chart at both ends.
  const shift = left < 18 ? "0%" : left > 82 ? "-100%" : "-50%";
  return (
    <div className={styles.tooltip} style={{ left: pct(left), translate: `${shift} 0` }} role="presentation">
      <span className={styles.tooltipTitle}>{tooltip.title}</span>
      {tooltip.lines.map((l) => (
        <span key={l}>{l}</span>
      ))}
    </div>
  );
}

function Axis({ columns, y }: { columns: Column[]; y: number }) {
  const n = columns.length;
  return (
    <>
      {columns.map((c, i) =>
        labeled(i, n) ? (
          <g key={c.key} className={phone(i, n)}>
            <text className={styles.axisText} x={pct(((i + 0.5) / n) * 100)} y={y + 14} textAnchor="middle">
              {c.label}
            </text>
            {c.year ? (
              <text className={styles.axisYear} x={pct(((i + 0.5) / n) * 100)} y={y + 27} textAnchor="middle">
                {c.year}
              </text>
            ) : null}
          </g>
        ) : null,
      )}
    </>
  );
}

function Hits({ columns, top, height, onHover }: { columns: Column[]; top: number; height: number; onHover: (i: number | null) => void }) {
  const n = columns.length;
  return (
    <>
      {columns.map((c, i) => (
        <Link
          key={c.key}
          href={c.href}
          className={styles.hitLink}
          aria-label={c.aria}
          onPointerEnter={() => onHover(i)}
          onPointerLeave={() => onHover(null)}
          onFocus={() => onHover(i)}
          onBlur={() => onHover(null)}
        >
          <rect className={styles.hit} x={pct((i / n) * 100)} y={top} width={pct(100 / n)} height={height} rx={6} />
        </Link>
      ))}
    </>
  );
}

/**
 * Columns of stacked segments, bottom first, with an optional figure above each column. The
 * partial period is drawn lighter.
 */
export function ColumnChart({
  columns,
  stacks,
  tops,
  max,
  height = 140,
  label,
}: {
  columns: Column[];
  /** Per column, the segments from the baseline up. */
  stacks: { value: number; tone: Tone }[][];
  /** Per column, the figure above it, or null. */
  tops?: (string | null)[];
  max?: number;
  height?: number;
  label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = columns.length;
  const top = 18;
  const total = (s: { value: number }[]) => s.reduce((a, b) => a + Math.max(0, b.value), 0);
  const scale = max ?? Math.max(1, ...stacks.map(total));
  const base = top + height;
  const barShare = n <= 6 ? 0.34 : n <= 13 ? 0.56 : 0.68;
  return (
    <div className={styles.chart}>
      <svg className={styles.plot} height={base + 32} role="img" aria-label={label}>
        <line className={styles.baseLine} x1="0%" x2="100%" y1={base + 0.5} y2={base + 0.5} />
        {stacks.map((segments, i) => {
          const x = ((i + 0.5 - barShare / 2) / n) * 100;
          const w = (barShare / n) * 100;
          let y = base;
          return (
            <g key={columns[i].key} className={columns[i].partial ? styles.partial : undefined}>
              {segments.map((s, j) => {
                const h = (Math.max(0, s.value) / scale) * height;
                if (h <= 0) return null;
                // A 2px gap between stacked segments.
                const gap = j > 0 ? 2 : 0;
                y -= h;
                return <rect key={j} className={FILL[s.tone]} x={pct(x)} y={y + gap} width={pct(w)} height={Math.max(1, h - gap)} rx={2} />;
              })}
              {tops?.[i] && labeled(i, n) ? (
                <text className={`${styles.valueTextMuted} ${phone(i, n) ?? ""}`} x={pct(((i + 0.5) / n) * 100)} y={y - 5} textAnchor="middle">
                  {tops[i]}
                </text>
              ) : null}
            </g>
          );
        })}
        <Axis columns={columns} y={base} />
        <Hits columns={columns} top={0} height={base + 32} onHover={setHover} />
      </svg>
      {hover !== null ? <Tooltip index={hover} n={n} tooltip={columns[hover].tooltip} /> : null}
    </div>
  );
}

export type LineSeries = { key: string; ink?: boolean; values: (number | null)[]; label?: string };

/**
 * Lines over columns on one axis from 0 to yMax, with a dashed reference line (a target) and the
 * last value of each series labeled. A null value breaks the line.
 */
export function LineChart({
  columns,
  series,
  yMax,
  format,
  reference,
  height = 140,
  label,
}: {
  columns: Column[];
  series: LineSeries[];
  yMax: number;
  format: (v: number) => string;
  reference?: { value: number; label: string };
  height?: number;
  label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = columns.length;
  const top = 18;
  const base = top + height;
  const y = (v: number) => base - (Math.min(v, yMax) / yMax) * height;
  const x = (i: number) => pct(((i + 0.5) / n) * 100);
  return (
    <div className={styles.chart}>
      <svg className={styles.plot} height={base + 32} role="img" aria-label={label}>
        <line className={styles.gridLine} x1="0%" x2="100%" y1={y(yMax) + 0.5} y2={y(yMax) + 0.5} />
        <line className={styles.baseLine} x1="0%" x2="100%" y1={base + 0.5} y2={base + 0.5} />
        {reference ? (
          <>
            <line className={styles.refLine} x1="0%" x2="100%" y1={y(reference.value)} y2={y(reference.value)} />
            <text className={styles.refText} x="100%" y={y(reference.value) - 5} textAnchor="end">
              {reference.label}
            </text>
          </>
        ) : null}
        {series.map((s) => {
          const lastIndex = s.values.reduce<number>((acc, v, i) => (v !== null && !columns[i].partial ? i : acc), -1);
          return (
            <g key={s.key}>
              {s.values.map((v, i) => {
                const next = s.values[i + 1];
                if (v === null || next === null || next === undefined) return null;
                return (
                  <line
                    key={i}
                    className={s.ink ? styles.seriesLineInk : styles.seriesLine}
                    x1={x(i)}
                    x2={x(i + 1)}
                    y1={y(v)}
                    y2={y(next)}
                    strokeDasharray={columns[i + 1].partial ? "3 3" : undefined}
                  />
                );
              })}
              {s.values.map((v, i) =>
                v === null ? null : (
                  <circle key={i} className={`${s.ink ? styles.seriesDotInk : styles.seriesDot} ${columns[i].partial ? styles.partial : ""}`} cx={x(i)} cy={y(v)} r={3.5} />
                ),
              )}
              {lastIndex >= 0 ? (
                <text className={styles.valueText} x={x(lastIndex)} y={y(s.values[lastIndex]!) - 9} textAnchor={lastIndex > n * 0.8 ? "end" : "middle"}>
                  {s.label ? `${s.label} ${format(s.values[lastIndex]!)}` : format(s.values[lastIndex]!)}
                </text>
              ) : null}
            </g>
          );
        })}
        <Axis columns={columns} y={base} />
        <Hits columns={columns} top={0} height={base + 32} onHover={setHover} />
      </svg>
      {hover !== null ? <Tooltip index={hover} n={n} tooltip={columns[hover].tooltip} /> : null}
    </div>
  );
}

/** A row of figures under a chart, one per column, aligned with the columns. */
export function FigureRow({ label, values, muted }: { label: string; values: (string | null)[]; muted?: boolean[] }) {
  const n = values.length;
  return (
    <div className={styles.figureRow} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
      <span className={styles.figureRowLabel}>{label}</span>
      {values.map((v, i) => (
        <span key={i} className={`${styles.figureCell} ${muted?.[i] ? styles.figureCellMuted : ""} ${phone(i, n) ?? ""}`}>
          {v !== null && labeled(i, n) ? v : ""}
        </span>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; swatch: "billable" | "other" | "over" | "under" | "neutral" | "line" | "ink"; children?: ReactNode }[] }) {
  const cls: Record<string, string> = {
    billable: styles.swatchBillable,
    other: styles.swatchOther,
    over: styles.swatchOver,
    under: styles.swatchUnder,
    neutral: styles.swatchNeutral,
    line: `${styles.swatchLine} ${styles.swatchBillable}`,
    ink: `${styles.swatchLine} ${styles.swatchInk}`,
  };
  return (
    <p className={styles.legend}>
      {items.map((it) => (
        <span key={it.label} className={styles.legendItem}>
          <span className={`${styles.swatch} ${cls[it.swatch]}`} aria-hidden="true" />
          {it.label}
        </span>
      ))}
    </p>
  );
}

/**
 * A small bar sparkline: one bar per period against the largest value, with an optional ink
 * tick per period for a reference (capacity). Bars past their reference are coral when over is
 * set. The partial period is lighter.
 */
export function Sparkline({
  values,
  reference,
  partialLast,
  width = 120,
  height = 28,
  over,
  tone = "billable",
  label,
}: {
  values: number[];
  reference?: number[];
  partialLast?: boolean;
  width?: number;
  height?: number;
  /** Ratio of the reference above which a bar is drawn coral, such as 1.1. */
  over?: number;
  /** "other" draws non-billable time in warm gray. */
  tone?: "billable" | "other";
  label: string;
}) {
  const n = values.length;
  const max = Math.max(1, ...values, ...(reference ?? []));
  const slot = width / Math.max(1, n);
  const bar = Math.max(1.5, Math.min(8, slot - 2));
  return (
    <svg className={styles.spark} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {values.map((v, i) => {
        const h = (v / max) * (height - 2);
        const ref = reference?.[i];
        const isOver = over !== undefined && ref !== undefined && ref > 0 && v > ref * over;
        const x = i * slot + (slot - bar) / 2;
        return (
          <g key={i} opacity={partialLast && i === n - 1 ? 0.45 : 1}>
            {h > 0 ? <rect className={isOver ? styles.sparkBarOver : tone === "other" ? styles.sparkBarOther : styles.sparkBar} x={x} y={height - h} width={bar} height={h} rx={1} /> : null}
            {ref !== undefined && ref > 0 ? (
              <line className={styles.sparkCap} x1={x - 1} x2={x + bar + 1} y1={height - (ref / max) * (height - 2)} y2={height - (ref / max) * (height - 2)} />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
