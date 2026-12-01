// Dates as the list screens write them: relative for the "Last entry" columns, with the exact date
// for the tooltip. Dates are YYYY-MM-DD in the workspace's calendar.

const DAY = 86_400_000;

function utc(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
}

/** Whole days from `date` to `today`; negative for a future date. */
export function daysBetween(date: string, today: string): number {
  return Math.round((utc(today) - utc(date)) / DAY);
}

/** "Today", "Yesterday", "3 days ago", "2 weeks ago", "5 months ago", "2 years ago", or "In 3 days". */
export function relativeDay(date: string, today: string): string {
  const d = daysBetween(date, today);
  if (d === 0) return "Today";
  if (d === 1) return "Yesterday";
  if (d === -1) return "Tomorrow";
  if (d < 0) return `In ${-d} days`;
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.floor(d / 7)} weeks ago`;
  if (d < 730) return `${Math.floor(d / 30.44)} months ago`;
  return `${Math.floor(d / 365.25)} years ago`;
}

/** "Monday, November 30, 2026". */
export function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
