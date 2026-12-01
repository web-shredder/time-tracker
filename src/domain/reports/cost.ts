// Cost rates come from salaries, so only an owner is shown cost or anything computed from it
// (margin, margin per hour, over-allotment cost). The database enforces the same rule
// (migration 0012); this decides which columns a screen draws.
export function costVisibleTo(role: string): boolean {
  return role === "owner";
}
