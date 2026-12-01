// Changing a project's type after it is created. Only an owner or admin may, and only between the
// client-work types (retainer, fixed fee, hourly), whose standard task list is the same: internal
// and time off projects have their own tasks and capacity rules. A project that becomes a
// retainer counts in the Retainers report from the month of its first terms; one that stops
// being a retainer keeps its terms on record but no longer reads them.

export const CLIENT_WORK_TYPES = ["retainer", "fixed_fee", "hourly"] as const;
export type ClientWorkType = (typeof CLIENT_WORK_TYPES)[number];

const isClientWork = (t: string): t is ClientWorkType => (CLIENT_WORK_TYPES as readonly string[]).includes(t);

/** Why the change is refused, or null when it may go ahead (a change to the same type is a no-op). */
export function typeChangeError(role: string, from: string, to: string): string | null {
  if (role !== "owner" && role !== "admin") return "Only an owner or admin can change a project's type.";
  if (!isClientWork(to)) return "Choose retainer, fixed fee or hourly.";
  if (!isClientWork(from)) return "Only a retainer, fixed-fee or hourly project can change type. Internal and time off projects keep theirs.";
  return null;
}
