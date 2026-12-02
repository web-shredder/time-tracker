// The hours budget of a fixed-fee or hourly project, estimated from its fee. An estimate is a
// suggestion a person accepts ("Use 80 hours") or overrides by typing hours; the app never writes
// one on its own, and an accepted estimate is stored with the source "estimated" so it is never
// read as a decision (projects.budget_minutes_source, migration 0049).

/** Where the rate behind an estimate came from, in the order the resolver tries them. */
export type EstimateRateSource = "project" | "people" | "workspace";

export type EstimateRate = {
  rateCents: number;
  source: EstimateRateSource;
  /** "people" only: how many people's rates were blended, and whether by logged time. */
  people?: number;
  weightedByTime?: boolean;
};

/** One person on the project: their billable rate there (project person rate, else default), and their logged minutes on it. */
export type EstimatePerson = { rateCents: number | null; minutes: number };

/** Logged minutes above which the people's rates are weighted by logged time instead of equally: 20 hours. */
export const WEIGHT_BY_TIME_AFTER_MINUTES = 20 * 60;

/**
 * The rate to estimate hours with, and where it came from:
 *   1. the project's own rate (project_rates);
 *   2. the blend of the assigned people's billable rates on the project (a person's project rate,
 *      else their default rate), weighted equally, or by each person's logged minutes once the
 *      project has more than 20 hours logged;
 *   3. the workspace's "Standard hourly rate for estimates".
 * A rate of 0 or less is skipped. Null when none applies.
 */
export function resolveEstimateRate(input: {
  projectRateCents: number | null;
  people: EstimatePerson[];
  workspaceRateCents: number | null;
}): EstimateRate | null {
  if (input.projectRateCents !== null && input.projectRateCents > 0) return { rateCents: input.projectRateCents, source: "project" };
  const rated = input.people.filter((p): p is { rateCents: number; minutes: number } => p.rateCents !== null && p.rateCents > 0);
  if (rated.length > 0) {
    const logged = rated.reduce((n, p) => n + Math.max(0, p.minutes), 0);
    const byTime = logged > WEIGHT_BY_TIME_AFTER_MINUTES;
    const rate = byTime
      ? rated.reduce((n, p) => n + p.rateCents * Math.max(0, p.minutes), 0) / logged
      : rated.reduce((n, p) => n + p.rateCents, 0) / rated.length;
    return { rateCents: Math.round(rate), source: "people", people: rated.length, weightedByTime: byTime };
  }
  if (input.workspaceRateCents !== null && input.workspaceRateCents > 0) return { rateCents: input.workspaceRateCents, source: "workspace" };
  return null;
}

/**
 * The hours a fee buys at a rate, in minutes, rounded to whole hours: fee / rate hours.
 * Null without a positive fee and rate.
 */
export function estimateBudgetMinutes(input: { feeCents: number | null; rateCents: number | null }): number | null {
  const { feeCents, rateCents } = input;
  if (feeCents === null || rateCents === null || feeCents <= 0 || rateCents <= 0) return null;
  return Math.round(feeCents / rateCents) * 60;
}

/** The rate a fee and an hours budget imply: round(fee x 60 / minutes) cents an hour. Null without both. */
export function impliedRateCents(feeCents: number | null, minutes: number | null): number | null {
  if (feeCents === null || minutes === null || feeCents <= 0 || minutes <= 0) return null;
  return Math.round((feeCents * 60) / minutes);
}

/** The rate's source in the words the estimate line uses: "project rate". */
export function estimateRateLabel(rate: EstimateRate): string {
  switch (rate.source) {
    case "project":
      return "project rate";
    case "people":
      return rate.people === 1 ? "the assigned person's rate" : rate.weightedByTime ? "the assigned people's rates, by hours logged" : "the assigned people's rates";
    case "workspace":
      return "standard rate";
  }
}

/** An estimate ready to show: the hours and the rate behind them, or null when there is no fee or no rate. */
export type BudgetEstimate = { minutes: number; rate: EstimateRate };

export function budgetEstimate(feeCents: number | null, rate: EstimateRate | null): BudgetEstimate | null {
  if (!rate) return null;
  const minutes = estimateBudgetMinutes({ feeCents, rateCents: rate.rateCents });
  return minutes === null || minutes === 0 ? null : { minutes, rate };
}
