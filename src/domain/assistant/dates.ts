// Turns the words people use for a day ("yesterday", "last Friday") into a date, from today's
// date in the workspace's time zone. Pure, so the agents, the panel and the tests share it.

import { todayIn, weekOf } from "../week";
import { addDays, isIsoDate } from "../zoned";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * The date a phrase names, or null when it names none.
 *   YYYY-MM-DD           that date
 *   today, yesterday, tomorrow
 *   N days ago
 *   monday ... sunday    that day in the current week (the workspace's week)
 *   last monday          the most recent Monday before today
 *   next monday          the first Monday after today
 */
export function resolveDay(phrase: string, today: string, weekStartsOn: 0 | 1): string | null {
  const text = phrase.trim().toLowerCase().replace(/\s+/g, " ");
  if (isIsoDate(text)) return text;
  if (text === "today") return today;
  if (text === "yesterday") return addDays(today, -1);
  if (text === "tomorrow") return addDays(today, 1);
  const ago = /^(\d{1,3}) days? ago$/.exec(text);
  if (ago) return addDays(today, -Number(ago[1]));

  const m = /^(?:(last|next|this) )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/.exec(text);
  if (!m) return null;
  const target = WEEKDAYS.indexOf(m[2]);
  const current = dayOfWeek(today);
  if (m[1] === "last") return addDays(today, -(((current - target + 7) % 7) || 7));
  if (m[1] === "next") return addDays(today, ((target - current + 7) % 7) || 7);
  return weekOf(today, weekStartsOn).find((d) => dayOfWeek(d) === target) ?? null;
}

/** Today in the workspace's time zone, with its weekday, for the agents' instructions. */
export function todayLine(timezone: string, now: Date = new Date()): { today: string; weekday: string } {
  const today = todayIn(timezone, now);
  const weekday = WEEKDAYS[dayOfWeek(today)];
  return { today, weekday: weekday[0].toUpperCase() + weekday.slice(1) };
}
