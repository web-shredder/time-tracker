type Terms = { effective_from: string; monthly_minutes: number; monthly_fee_cents: number | null };

/** "YYYY-MM-01" for the month containing date, in UTC. */
export function monthOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/** The terms in effect this month: the latest row starting on or before it, else the first row. */
export function currentTerms<T extends Terms>(rows: T[], today: Date = new Date()): T | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => a.effective_from.localeCompare(b.effective_from));
  const month = monthOf(today);
  const started = sorted.filter((r) => r.effective_from <= month);
  return started.at(-1) ?? sorted[0];
}
