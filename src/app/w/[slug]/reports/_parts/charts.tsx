"use client";

// Small data graphics drawn inside table rows, hand-built in SVG. Each one encodes the figure
// beside it against a reference the table cannot show as text at a glance: the allotment, the
// target, zero. Colors come from the report tokens in reports.module.css; text stays in ink.

import Link from "next/link";
import { Tooltip } from "@/ui/Tooltip";
import styles from "../reports.module.css";

const BAR = 6;

function x(value: number, max: number, width: number): number {
  return max > 0 ? (Math.max(0, value) / max) * width : 0;
}

/**
 * Hours used against the allotment. The used bar is lavender up to the allotment and coral past
 * it; the allotment is a tall ink tick; the month-end projection, when it is above the hours
 * used, is a dashed line to a short tick.
 */
export function UseBar({
  used,
  allotted,
  projected,
  expected = null,
  width = 160,
  label,
}: {
  used: number;
  allotted: number;
  projected: number | null;
  /** A project's hours on schedule today (the budget times the share of the schedule elapsed): a small caret under the track. */
  expected?: number | null;
  width?: number;
  label: string;
}) {
  const h = 20;
  const mid = h / 2;
  const max = Math.max(allotted, used, projected ?? 0) * 1.06 || 1;
  const xa = x(allotted, max, width);
  const xu = x(used, max, width);
  const xp = projected !== null ? x(projected, max, width) : null;
  const xe = expected !== null ? Math.min(x(expected, max, width), width - 1) : null;
  const within = Math.min(xu, xa);
  return (
    <svg className={styles.viz} width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={label}>
      {xe !== null ? <path className={styles.vizSchedule} d={`M ${xe} ${mid + BAR / 2 + 1} l 3.5 5 h -7 z`} /> : null}
      <rect className={styles.vizTrack} x={0} y={mid - BAR / 2} width={Math.max(xa, 1)} height={BAR} rx={3} />
      {within > 0 ? <rect className={styles.vizFill} x={0} y={mid - BAR / 2} width={within} height={BAR} rx={3} /> : null}
      {xu > xa ? <rect className={styles.vizOver} x={xa} y={mid - BAR / 2} width={xu - xa} height={BAR} rx={3} /> : null}
      {xp !== null && xp > xu + 2 ? (
        <>
          <line className={styles.vizProjection} x1={xu + 2} x2={xp} y1={mid} y2={mid} />
          <line className={styles.vizProjectionEnd} x1={xp} x2={xp} y1={mid - 4} y2={mid + 4} />
        </>
      ) : null}
      <rect className={styles.vizTick} x={Math.min(xa, width - 2) - 1} y={2} width={2} height={h - 4} rx={1} />
    </svg>
  );
}

export type StripCell = { key: string; difference: number; base: number; label: string; href: string };

/**
 * Over or under per month: a bar up from the middle line for hours over, down for hours under,
 * its length the difference as a share of the allotment (half the allotment fills the half
 * height). Each month links to its entries and names its figures in a tooltip.
 */
export function TrailingStrip({ cells, slots = 6 }: { cells: StripCell[]; slots?: number }) {
  const pad = Math.max(0, slots - cells.length);
  return (
    <span className={styles.strip}>
      {Array.from({ length: pad }, (_, i) => (
        <span key={`pad-${i}`} className={styles.stripCell} aria-hidden="true" />
      ))}
      {cells.map((c) => {
        const half = 12;
        // A quarter of the allotment over or under fills the half height.
        const share = c.base > 0 ? Math.min(1, Math.abs(c.difference) / c.base / 0.25) : c.difference === 0 ? 0 : 1;
        const len = c.difference === 0 ? 0 : Math.max(2, Math.round(share * half));
        return (
          <Tooltip key={c.key} label={c.label}>
            <Link href={c.href} className={styles.stripCell} aria-label={c.label}>
              <svg width={14} height={28} viewBox="0 0 14 28" aria-hidden="true">
                <line className={styles.vizBase} x1={0} x2={14} y1={14} y2={14} />
                {c.difference > 0 ? <rect className={styles.vizOver} x={3} y={14 - len} width={8} height={len} rx={2} /> : null}
                {c.difference < 0 ? <rect className={styles.vizUnder} x={3} y={14} width={8} height={len} rx={2} /> : null}
              </svg>
            </Link>
          </Tooltip>
        );
      })}
    </span>
  );
}

/** A share of a total as a bar against the largest row: the dark part is billable. */
export function SplitBar({ total, part, max, width = 120, label }: { total: number; part: number; max: number; width?: number; label: string }) {
  const h = 10;
  const xt = x(total, max, width);
  const xp = x(part, max, width);
  return (
    <svg className={styles.viz} width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={label}>
      {xt > 0 ? <rect className={styles.vizTrack} x={0} y={2} width={xt} height={BAR} rx={3} /> : null}
      {xp > 0 ? <rect className={styles.vizFill} x={0} y={2} width={xp} height={BAR} rx={3} /> : null}
    </svg>
  );
}

/**
 * A share against a target: the bar is the share (0 to the larger of 100% and the share), the
 * ink tick is the target. Below the target the bar is gray; at or above it, lavender.
 */
export function TargetBar({ share, target, width = 120, label }: { share: number | null; target: number; width?: number; label: string }) {
  const h = 20;
  const mid = h / 2;
  const max = Math.max(1, share ?? 0);
  const xs = share === null ? 0 : x(share, max, width);
  const xt = x(target, max, width);
  return (
    <svg className={styles.viz} width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={label}>
      <rect className={styles.vizTrack} x={0} y={mid - BAR / 2} width={width} height={BAR} rx={3} />
      {xs > 0 ? (
        <rect className={share !== null && share >= target ? styles.vizFill : styles.vizShort} x={0} y={mid - BAR / 2} width={xs} height={BAR} rx={3} />
      ) : null}
      <rect className={styles.vizTick} x={Math.min(xt, width - 2) - 1} y={3} width={2} height={h - 6} rx={1} />
    </svg>
  );
}

/**
 * Sold hours against deliverable hours on a shared scale: the track is what the team can
 * deliver, the bar is what is sold, coral past the deliverable line.
 */
export function SoldBar({ sold, deliverable, max, width, label }: { sold: number; deliverable: number; max: number; width: number; label: string }) {
  const h = 24;
  const mid = h / 2;
  const bar = 10;
  const xd = x(deliverable, max, width);
  const xs = x(sold, max, width);
  return (
    <svg className={styles.viz} width="100%" height={h} viewBox={`0 0 ${width} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <rect className={styles.vizTrack} x={0} y={mid - bar / 2} width={Math.max(xd, 1)} height={bar} rx={4} />
      {Math.min(xs, xd) > 0 ? <rect className={styles.vizFill} x={0} y={mid - bar / 2} width={Math.min(xs, xd)} height={bar} rx={4} /> : null}
      {xs > xd ? <rect className={styles.vizOver} x={xd} y={mid - bar / 2} width={xs - xd} height={bar} rx={4} /> : null}
      <rect className={styles.vizTick} x={Math.min(xd, width - 2) - 1} y={2} width={2} height={h - 4} rx={1} />
    </svg>
  );
}

/**
 * A value on a scale that includes zero: the ink tick is zero, lavender bars run right for gains
 * and coral bars run left for losses. The scale spans the smallest and largest values in the
 * column, so a column with no losses puts zero at the left edge.
 */
export function ZeroBar({ value, min, max, width = 120, label }: { value: number | null; min: number; max: number; width?: number; label: string }) {
  const h = 20;
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  const span = hi - lo || 1;
  const pos = (v: number) => 1 + ((v - lo) / span) * (width - 2);
  const zero = pos(0);
  const end = value === null ? zero : pos(value);
  return (
    <svg className={styles.viz} width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={label}>
      {value !== null && value < 0 ? <rect className={styles.vizOver} x={end} y={7} width={zero - end} height={BAR} rx={3} /> : null}
      {value !== null && value > 0 ? <rect className={styles.vizFill} x={zero} y={7} width={end - zero} height={BAR} rx={3} /> : null}
      <rect className={styles.vizTick} x={zero - 1} y={3} width={2} height={h - 6} rx={1} />
    </svg>
  );
}
