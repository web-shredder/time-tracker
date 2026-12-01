// "What changed": the three largest changes between the last complete month and the month
// before it, or the same month a year earlier, stated in words with their figures. A rule
// scores each candidate; no model is involved.
//
// Scores put amounts and shares on one scale:
//   amounts (hours, fees, fee per hour)   |change| / earlier value, when the earlier value is
//                                         over a floor (10 hours, $1,000, $10 per hour)
//   shares (billable share, utilization,  |change in percentage points| / 30, so 3 points
//   concentration)                        scores like a 10% change in an amount
// A candidate under 0.1 is not listed, and each measure is listed once (the larger of its
// month-over-month and year-over-year changes).

import { addMonths } from "../reports/dates";
import type { EntryFilter } from "../reports/filter";
import type { AgencyHealth, AgencyMonth } from "./agency";

export type Change = {
  /** The measure, so each one is listed once. */
  measure: string;
  text: string;
  score: number;
  direction: "up" | "down";
  /** The later period, for the link to its entries or report. */
  month: string;
  filter: EntryFilter | null;
};

const MIN_SCORE = 0.1;

export function monthLabel(month: string, withYear: boolean): string {
  const d = new Date(`${month.slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", ...(withYear ? { year: "numeric" } : {}) });
}

export function quarterLabel(quarter: string): string {
  return `Q${Math.floor((Number(quarter.slice(5, 7)) - 1) / 3) + 1} ${quarter.slice(0, 4)}`;
}

const pct = (share: number) => `${Math.round(share * 100)}%`;
const hrs = (minutes: number) => Math.round(minutes / 60).toLocaleString("en-US");
const usd = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;

function verb(later: number, earlier: number) {
  return later > earlier ? "rose" : "fell";
}

type Pair = { earlier: AgencyMonth; later: AgencyMonth; yoy: boolean };

function periods(a: Pair) {
  // Month names carry the year when the two months are in different years.
  const withYear = a.yoy || a.earlier.month.slice(0, 4) !== a.later.month.slice(0, 4);
  return { from: monthLabel(a.earlier.month, withYear), to: monthLabel(a.later.month, withYear) };
}

function amount(measure: string, pair: Pair, get: (m: AgencyMonth) => number | null, floor: number, say: (v: number) => string, filter: EntryFilter | null): Change | null {
  const e = get(pair.earlier);
  const l = get(pair.later);
  if (e === null || l === null || e < floor || e === l) return null;
  const score = Math.abs(l - e) / e;
  const { from, to } = periods(pair);
  return { measure, score, direction: l > e ? "up" : "down", month: pair.later.month, filter, text: `${measure} ${verb(l, e)} from ${say(e)} in ${from} to ${say(l)} in ${to}.` };
}

function shareChange(measure: string, pair: Pair, get: (m: AgencyMonth) => number | null, filter: EntryFilter | null): Change | null {
  const e = get(pair.earlier);
  const l = get(pair.later);
  if (e === null || l === null) return null;
  const points = Math.round(l * 100) - Math.round(e * 100);
  if (points === 0) return null;
  const { from, to } = periods(pair);
  return { measure, score: Math.abs(points) / 30, direction: points > 0 ? "up" : "down", month: pair.later.month, filter, text: `${measure} ${verb(l, e)} from ${pct(e)} in ${from} to ${pct(l)} in ${to}.` };
}

/** The largest changes, at most `limit`, largest first. */
export function whatChanged(health: AgencyHealth, limit = 3): Change[] {
  const complete = health.months.filter((m) => !m.partial);
  const later = complete.at(-1);
  if (!later) return [];
  const byMonth = new Map(health.months.map((m) => [m.month, m]));
  const pairs: Pair[] = [];
  const prev = byMonth.get(addMonths(later.month, -1));
  if (prev) pairs.push({ earlier: prev, later, yoy: false });
  const lastYear = byMonth.get(addMonths(later.month, -12));
  if (lastYear) pairs.push({ earlier: lastYear, later, yoy: true });

  const candidates: Change[] = [];
  for (const p of pairs) {
    const f = p.later.filters;
    candidates.push(
      ...[
        shareChange("Billable share", p, (m) => m.billableShare, f.logged),
        amount("Hours logged", p, (m) => m.loggedMinutes, 600, hrs, f.logged),
        health.teamVisible ? shareChange("Team utilization", p, (m) => m.utilization, f.billable) : null,
        amount("Fees", p, (m) => (m.feeCents > 0 ? m.feeCents : null), 100_000, usd, f.client),
        amount("Fee per hour worked", p, (m) => m.feePerHourCents, 1_000, usd, f.client),
      ].filter((c): c is Change => c !== null),
    );
  }

  // Retainer hours over allotment, month over month.
  const d = health.delivery;
  const dl = d.find((x) => x.month === later.month);
  const de = d.find((x) => x.month === addMonths(later.month, -1));
  if (dl && de && dl.overMinutes !== de.overMinutes && Math.max(dl.overMinutes, de.overMinutes) >= 600) {
    const base = Math.max(de.overMinutes, 600);
    const { from, to } = periods({ earlier: byMonth.get(de.month)!, later, yoy: false });
    candidates.push({
      measure: "Hours over allotment",
      score: Math.abs(dl.overMinutes - de.overMinutes) / base,
      direction: dl.overMinutes > de.overMinutes ? "up" : "down",
      month: dl.month,
      filter: dl.filter,
      text: `Retainer hours over allotment ${verb(dl.overMinutes, de.overMinutes)} from ${hrs(de.overMinutes)} in ${from} to ${hrs(dl.overMinutes)} in ${to}, across ${dl.over} ${dl.over === 1 ? "retainer" : "retainers"}.`,
    });
  }

  // The internal project whose non-billable hours changed most, month over month.
  const li = health.months.indexOf(later);
  if (li > 0) {
    let best: Change | null = null;
    for (const p of health.internal) {
      const e = p.months[li - 1];
      const l = p.months[li];
      if (Math.max(e, l) < 600 || e === l) continue;
      const score = Math.abs(l - e) / Math.max(e, 600);
      if (!best || score > best.score) {
        const { from, to } = periods({ earlier: health.months[li - 1], later, yoy: false });
        best = {
          measure: "Internal project",
          score,
          direction: l > e ? "up" : "down",
          month: later.month,
          filter: { ...p.filter, from: later.month, to: later.filters.logged.to },
          text: `Non-billable hours on ${p.projectName} ${verb(l, e)} from ${hrs(e)} in ${from} to ${hrs(l)} in ${to}.`,
        };
      }
    }
    if (best) candidates.push(best);
  }

  // The largest client's share of billable hours, between the last two complete quarters.
  const q = health.quarters.filter((x) => !x.partial && x.topShare !== null);
  if (q.length >= 2) {
    const [qe, ql] = q.slice(-2);
    const points = Math.round(ql.topShare! * 100) - Math.round(qe.topShare! * 100);
    if (points !== 0) {
      candidates.push({
        measure: "Largest client share",
        score: Math.abs(points) / 30,
        direction: points > 0 ? "up" : "down",
        month: ql.quarter,
        filter: null,
        text: `The largest client${ql.topClient ? `, ${ql.topClient.clientName},` : ""} held ${pct(ql.topShare!)} of billable hours in ${quarterLabel(ql.quarter)}, ${points > 0 ? "up" : "down"} from ${pct(qe.topShare!)} in ${quarterLabel(qe.quarter)}.`,
      });
    }
  }

  const best = new Map<string, Change>();
  for (const c of candidates) {
    if (c.score < MIN_SCORE) continue;
    const prior = best.get(c.measure);
    if (!prior || c.score > prior.score) best.set(c.measure, c);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
