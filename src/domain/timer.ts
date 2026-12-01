import { utcToZoned } from "./zoned";

export type TimerEntry = {
  /** The start date in the workspace zone. */
  entryDate: string;
  /** Whole minutes, rounded, from 1 to 1440. */
  minutes: number;
  /** Start minute of the day when the entry fits on its start date, otherwise null (no start time). */
  start: number | null;
};

/**
 * The entry a timer writes when it stops. The entry goes on the start date. The run is rounded to
 * whole minutes, at least 1 and at most 1440. The entry keeps the start minute when it ends by
 * midnight; a run that crosses midnight is written without a start time.
 */
export function timerEntry(startedAt: Date, stoppedAt: Date, timezone: string): TimerEntry {
  const startIso = new Date(Math.floor(startedAt.getTime() / 60_000) * 60_000).toISOString();
  const zoned = utcToZoned(startIso, timezone);
  const ms = stoppedAt.getTime() - startedAt.getTime();
  const minutes = Math.min(1440, Math.max(1, Math.round(ms / 60_000)));
  const start = zoned.minutes + minutes <= 1440 ? zoned.minutes : null;
  return { entryDate: zoned.date, minutes, start };
}

/** Elapsed time for the running timer: "4:05" under an hour, "1:04:05" from an hour. */
export function elapsedClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
