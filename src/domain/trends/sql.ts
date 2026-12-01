// Rows of the Trends SQL functions (migration 0020), as PostgREST returns them, and their
// parsed forms. Bigints may arrive as strings; int() reads both.

import type { ProjectType } from "../reports/filter";
import { int, intOrNull } from "../reports/numbers";

export type ProjectMonthSql = {
  project_id: string;
  project_name: string;
  project_type: ProjectType;
  client_id: string;
  client_name: string;
  month: string;
  minutes: number | string;
  billable_minutes: number | string;
  billable_cent_minutes: number | string | null;
  cost_cent_minutes: number | string | null;
  imported_minutes: number | string;
};

export type ProjectMonth = {
  projectId: string;
  projectName: string;
  projectType: ProjectType;
  clientId: string;
  clientName: string;
  month: string;
  minutes: number;
  billableMinutes: number;
  /** null for a member. */
  billableCentMinutes: number | null;
  /** Owner only; null for everyone else. */
  costCentMinutes: number | null;
  importedMinutes: number;
};

export function parseProjectMonths(rows: ProjectMonthSql[]): ProjectMonth[] {
  return rows.map((r) => ({
    projectId: r.project_id,
    projectName: r.project_name,
    projectType: r.project_type,
    clientId: r.client_id,
    clientName: r.client_name,
    month: r.month.slice(0, 10),
    minutes: int(r.minutes),
    billableMinutes: int(r.billable_minutes),
    billableCentMinutes: intOrNull(r.billable_cent_minutes),
    costCentMinutes: intOrNull(r.cost_cent_minutes),
    importedMinutes: int(r.imported_minutes),
  }));
}

export type MemberMonthSql = {
  member_id: string;
  month: string;
  internal_minutes: number | string;
  client_minutes: number | string;
  client_count: number | string;
};

export type MemberLoggingSql = {
  member_id: string;
  entries: number | string;
  median_delay_days: number | string | null;
  late_entries: number | string;
};

export type ClientLastEntrySql = { client_id: string; last_entry_on: string | null };

/** Client work: the project types a client pays for. Internal and time off are not client work. */
export const CLIENT_WORK: ProjectType[] = ["retainer", "fixed_fee", "hourly"];
