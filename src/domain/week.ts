const DAY_MS = 86_400_000;

function parseIso(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Invalid ISO date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function toIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function weekOf(date: string, weekStartsOn: 0 | 1): string[] {
  const ms = parseIso(date);
  const dow = new Date(ms).getUTCDay(); // 0 = Sunday
  const back = (dow - weekStartsOn + 7) % 7;
  const start = ms - back * DAY_MS;
  return Array.from({ length: 7 }, (_, i) => toIso(start + i * DAY_MS));
}

export function todayIn(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function dailyCapacity(weeklyMinutes: number): number[] {
  const base = Math.floor(weeklyMinutes / 5);
  const remainder = weeklyMinutes - base * 5;
  return [base + remainder, base, base, base, base, 0, 0];
}
