/**
 * Calendar layout for one day. Timed entries (a start and an end in minutes after midnight)
 * get side-by-side columns where they overlap; entries without times go to the untimed stack.
 * An entry is drawn at least minMinutes tall, and overlaps are found from the drawn heights, so
 * a short entry never sits on top of the next one's label.
 */

export type LayoutEntry = { id: string; start: number | null; end: number | null };

export type Positioned<T extends LayoutEntry> = {
  entry: T;
  start: number;
  /** The entry's real end. */
  end: number;
  /** The end it is drawn to: at least start + minMinutes. */
  drawnEnd: number;
  /** 0-based column inside its overlap group. */
  column: number;
  /** Number of columns in its overlap group. */
  columns: number;
};

export function layoutDay<T extends LayoutEntry>(
  entries: T[],
  { minMinutes = 1 }: { minMinutes?: number } = {},
): { timed: Positioned<T>[]; untimed: T[] } {
  const untimed: T[] = [];
  const timed: { entry: T; start: number; end: number; drawnEnd: number }[] = [];
  for (const entry of entries) {
    if (entry.start === null || entry.end === null) untimed.push(entry);
    else {
      const end = Math.max(entry.end, entry.start + 1);
      timed.push({ entry, start: entry.start, end, drawnEnd: Math.min(1440, Math.max(end, entry.start + minMinutes)) });
    }
  }
  timed.sort((a, b) => a.start - b.start || b.drawnEnd - a.drawnEnd || a.entry.id.localeCompare(b.entry.id));

  const result: Positioned<T>[] = [];
  let group: Positioned<T>[] = [];
  let groupEnd = -1;
  // End time of the last entry placed in each column of the current group.
  let columnEnds: number[] = [];

  function closeGroup() {
    for (const p of group) p.columns = columnEnds.length;
    result.push(...group);
    group = [];
    columnEnds = [];
  }

  for (const item of timed) {
    if (group.length > 0 && item.start >= groupEnd) closeGroup();
    let column = columnEnds.findIndex((end) => end <= item.start);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(item.drawnEnd);
    } else {
      columnEnds[column] = item.drawnEnd;
    }
    group.push({ ...item, column, columns: 0 });
    groupEnd = group.length === 1 ? item.drawnEnd : Math.max(groupEnd, item.drawnEnd);
  }
  if (group.length > 0) closeGroup();

  return { timed: result, untimed };
}
