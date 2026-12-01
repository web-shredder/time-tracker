// Timesheet reminders, the pure parts: when a workspace's reminder is due, and whether a person's
// week is short enough to remind them. The job (src/server/reminders/job.ts) runs every hour; the
// time zone rules here make it send on the chosen local day from the chosen local hour, through
// daylight saving changes, because the local weekday and hour are read with Intl for each run.

import { capacityOn } from "./calendar";
import { weekOf } from "./week";
import { addDays } from "./zoned";

export type ReminderSchedule = {
  timezone: string;
  weekStartsOn: 0 | 1;
  /** 0 Sunday to 6 Saturday. */
  weekday: number;
  /** Local hour, 0 to 23. */
  hour: number;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The local date, weekday (0 Sunday) and hour of an instant in a time zone. */
export function localClock(now: Date, timezone: string): { date: string; weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, weekday: WEEKDAYS.indexOf(get("weekday")), hour: Number(get("hour")) % 24 };
}

/**
 * Due on the chosen local weekday at or after the chosen local hour, for the week that holds that
 * day. An hourly run sends at the first run after the hour; later runs that day find the sends
 * already recorded. A run on another day sends nothing.
 */
export function reminderDue(now: Date, s: ReminderSchedule): { due: boolean; today: string; weekStart: string } {
  const c = localClock(now, s.timezone);
  const weekStart = weekOf(c.date, s.weekStartsOn)[0];
  return { due: c.weekday === s.weekday && c.hour >= s.hour, today: c.date, weekStart };
}

export type WeekEntry = { date: string; minutes: number; timeOff: boolean };

export type WeekShortfall = {
  /** Minutes logged in the week, time off left out. */
  loggedMinutes: number;
  /** Capacity for the week less holidays and time off. */
  capacityMinutes: number;
  /** Workdays up to today with no entry at all (time off counts as an entry), holidays left out. */
  missingDays: string[];
  /** Short by more than the threshold. */
  remind: boolean;
};

/**
 * The same counting as the missing-time list (buildMissingTime): capacity from the person's
 * weekly hours spread over Monday to Friday, holidays at zero, time off taken out of capacity.
 */
export function weekShortfall(input: {
  weekStart: string;
  today: string;
  weeklyMinutes: number;
  holidays: readonly string[];
  entries: readonly WeekEntry[];
  thresholdPercent: number;
}): WeekShortfall {
  const days = Array.from({ length: 7 }, (_, i) => addDays(input.weekStart, i));
  let capacity = 0;
  for (const d of days) if (!input.holidays.includes(d)) capacity += capacityOn(d, input.weeklyMinutes);
  let logged = 0;
  let timeOff = 0;
  const withEntries = new Set<string>();
  for (const e of input.entries) {
    withEntries.add(e.date);
    if (e.timeOff) timeOff += e.minutes;
    else logged += e.minutes;
  }
  const capacityMinutes = Math.max(0, capacity - timeOff);
  const missingDays = days.filter((d) => d <= input.today && capacityOn(d, input.weeklyMinutes) > 0 && !input.holidays.includes(d) && !withEntries.has(d));
  const floor = capacityMinutes * (1 - input.thresholdPercent / 100);
  return { loggedMinutes: logged, capacityMinutes, missingDays, remind: capacityMinutes > 0 && logged < floor };
}
