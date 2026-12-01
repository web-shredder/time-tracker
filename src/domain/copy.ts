/**
 * Planning for "Copy from the last day with entries" and "Copy entries from last week": which source entries land on which
 * target date, and which are skipped because the target date is in a closed month.
 */

export type CopySource = {
  entryDate: string;
  projectId: string;
  taskId: string;
  minutes: number;
  note: string;
  /** Minutes after midnight in the workspace zone, or null for an untimed entry. */
  start: number | null;
  end: number | null;
};

export type CopyPlan<T extends CopySource> = {
  rows: (T & { entryDate: string })[];
  /** Source entries whose target date is in a closed month. */
  skipped: number;
};

/** Pairs each source date with the target date at the same position. */
export function mapCopyDates(fromDates: string[], toDates: string[]): Map<string, string> {
  if (fromDates.length !== toDates.length || fromDates.length === 0) {
    throw new Error("Copy needs the same number of source and target days.");
  }
  return new Map(fromDates.map((d, i) => [d, toDates[i]]));
}

/** The first day of the month that contains the date, as YYYY-MM-01. */
export function monthOf(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

export function planCopy<T extends CopySource>(
  sources: T[],
  fromDates: string[],
  toDates: string[],
  lockedMonths: Iterable<string>,
): CopyPlan<T> {
  const dates = mapCopyDates(fromDates, toDates);
  const locked = new Set(lockedMonths);
  const rows: (T & { entryDate: string })[] = [];
  let skipped = 0;
  for (const source of sources) {
    const target = dates.get(source.entryDate);
    if (!target) continue;
    if (locked.has(monthOf(target))) {
      skipped++;
      continue;
    }
    rows.push({ ...source, entryDate: target });
  }
  return { rows, skipped };
}
