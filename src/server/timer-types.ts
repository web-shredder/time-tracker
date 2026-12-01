/** The person's running timer, with the names the top bar draws. */
export type RunningTimer = {
  projectId: string;
  taskId: string;
  note: string;
  /** ISO instant from the database. Elapsed time is derived from it, so it survives reloads and other tabs. */
  startedAt: string;
  projectName: string;
  clientName: string;
  clientLogoUrl: string | null;
  taskName: string;
  /** The Asana task the timer's entry will be attached to. */
  asana?: { gid: string; name: string } | null;
};

export type TimerState = {
  timer: RunningTimer | null;
  /** The server clock when this was read, so the browser can correct for its own clock. */
  serverNow: string;
};

export type TimerFailure = {
  ok: false;
  error: string;
  /** The workspace requires a note and the timer has none: ask for one, then stop again. */
  needsNote?: boolean;
};

export type TimerResult<T extends object = object> = ({ ok: true } & T) | TimerFailure;
