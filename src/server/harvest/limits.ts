// How large an account the import screen takes in one server request.
//
// The import reads every Harvest list, then writes in one database transaction, inside one server
// request. The request may run for MAX_SECONDS (the page's maxDuration). If the platform ends the
// request, the database connection closes and Postgres rolls the transaction back, so nothing is
// written; the run row stops changing and the screen shows it as stopped after STALE_MINUTES.
//
// Before writing, the import estimates the write time from WRITE_ENTRIES_PER_SECOND (measured,
// see docs/setup/IMPORT.md) and refuses, with nothing written, when reading Harvest plus writing
// would pass BUDGET_SECONDS. A larger account imports with the command line (pnpm harvest:import),
// which has no time limit, or from the screen with a later earliest date.

/** The page's maxDuration, in seconds. */
export const MAX_SECONDS = 300;
/** The time the import plans to finish within, leaving room for the comparison and the reply. */
export const BUDGET_SECONDS = 255;
/**
 * Time entries written per second, with the comparison on. Measured 2026-12-01 from a development
 * server to a hosted Supabase database: 20,000 entries in 33.6 seconds (595 per second); set
 * lower to leave a margin (docs/setup/IMPORT.md).
 */
export const WRITE_ENTRIES_PER_SECOND = 500;
/** Seconds the write takes before the entries: clients, tasks, people, projects and links. */
export const WRITE_BASE_SECONDS = 10;
/** A running import whose row has not changed for this long stopped without finishing. */
export const STALE_MINUTES = 6;

/** The estimated seconds to write this many entries. */
export function estimatedWriteSeconds(entries: number): number {
  return WRITE_BASE_SECONDS + entries / WRITE_ENTRIES_PER_SECOND;
}

/** True when reading took readSeconds and writing entries would still finish within the budget. */
export function fitsInRequest(readSeconds: number, entries: number): boolean {
  return readSeconds + estimatedWriteSeconds(entries) <= BUDGET_SECONDS;
}
