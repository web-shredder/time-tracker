// A person's order for their workspaces (migration 0063). The first one is their default: it opens
// after they sign in. Workspaces the person has given a place come first, by place; the rest
// follow by name.

export type Placed = { name: string; position?: number | null };

export function compareWorkspaces(a: Placed, b: Placed): number {
  const pa = a.position ?? null;
  const pb = b.position ?? null;
  if (pa !== null && pb !== null) return pa - pb || a.name.localeCompare(b.name);
  if (pa !== null) return -1;
  if (pb !== null) return 1;
  return a.name.localeCompare(b.name);
}

/** The place stored with a membership, from the embedded member_prefs row (an object, a one-row list or nothing). */
export function placeOf(prefs: unknown): number | null {
  const row = Array.isArray(prefs) ? prefs[0] : prefs;
  const value = (row as { workspace_position?: unknown } | null | undefined)?.workspace_position;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/** Moves the item at `from` to `to`, keeping the others in order. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item);
  return next;
}
