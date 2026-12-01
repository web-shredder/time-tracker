const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function parts(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

export function weekdayShort(date: string): string {
  return WEEKDAYS[parts(date).dow].slice(0, 3);
}

export function weekdayLong(date: string): string {
  return WEEKDAYS[parts(date).dow];
}

export function dayOfMonth(date: string): number {
  return parts(date).d;
}

/** "November 30 to December 6", with the year when the week crosses into a new one. */
export function weekTitle(days: string[]): string {
  const a = parts(days[0]);
  const b = parts(days[days.length - 1]);
  const left = `${MONTHS[a.m - 1]} ${a.d}${a.y !== b.y ? `, ${a.y}` : ""}`;
  const right = a.m === b.m ? `${b.d}` : `${MONTHS[b.m - 1]} ${b.d}`;
  return `${left} to ${right}${a.y !== b.y ? `, ${b.y}` : ""}`;
}

/** "Monday, November 30" */
export function dayTitle(date: string): string {
  const p = parts(date);
  return `${WEEKDAYS[p.dow]}, ${MONTHS[p.m - 1]} ${p.d}`;
}

/** 540 -> "9:00 AM"; 1440 -> "12:00 AM". */
export function clock(minutes: number): string {
  const total = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  const suffix = h < 12 ? "AM" : "PM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${suffix}`;
}

/** 9 -> "9 AM"; 0 -> "12 AM". */
export function hourLabel(h: number): string {
  const suffix = h < 12 ? "AM" : "PM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh} ${suffix}`;
}

/** 540 -> "09:00" for an <input type="time">. */
export function timeInputValue(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** "09:30" -> 570, or null. */
export function parseTimeInput(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}
