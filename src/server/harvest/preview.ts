// What an import would do, as a summary the import screen shows before anything is written.
// Pure: built from the Harvest records (already narrowed by the owner's choices, selectData) and
// a few facts read from the workspace. The import itself repeats every rule here inside its
// transaction; this only predicts it, so the owner can decide.

import type { Excluded, HarvestData } from "./import";
import { assignEmails, entrySkipReason, hoursToMinutes, mapUser, projectType, type ProjectType } from "./map";
import type { Reconciliation } from "./reconcile";

export type WorkspaceFacts = {
  members: { email: string; harvestId: string | null; userId: string | null; archived: boolean; name: string }[];
  /** First days of closed months, YYYY-MM-01. */
  lockedMonths: string[];
  /** Harvest ids already in the workspace, per table. */
  existing: { clients: string[]; projects: string[]; tasks: string[]; entries: string[] };
};

export type PersonLine = { name: string; email: string };

export type ImportPreview = {
  clients: { total: number; new: number; archived: number };
  projects: { total: number; new: number; archived: number; byType: Record<ProjectType, number> };
  tasks: { total: number; new: number };
  people: {
    /** Harvest people who match a person already in the workspace (by Harvest id or email). */
    matched: PersonLine[];
    /** Active Harvest people the import adds: as invited members, or archived placeholders. */
    added: PersonLine[];
    /** Inactive Harvest people the import adds archived (or matches). */
    inactive: PersonLine[];
    /** People with no email or a shared email, stored under a placeholder address that cannot sign in. */
    withoutEmail: number;
  };
  entries: {
    /** Entries the import writes. */
    total: number;
    new: number;
    first: string | null;
    last: string | null;
    minutes: number;
    billableMinutes: number;
    byYear: { year: string; minutes: number; entries: number }[];
  };
  warnings: {
    /** Entries over 24 hours, imported whole. */
    overOneDay: number;
    zeroHours: number;
    runningTimers: number;
    overOneWeek: number;
    /** Entries dated in a month the workspace has closed; the import skips them. */
    closedMonth: number;
    closedMonthMinutes: number;
    /** Monthly-budget projects: one set of terms with today's budget covers their whole history. */
    retainersTodayBudget: number;
    /** Billable entries Harvest recorded with no billable rate; stored with rate 0. */
    billableWithoutRate: number;
    /** Entries whose client, project, task or person is not in the import. */
    missingReference: number;
  };
  excluded: Excluded;
};

const TYPES: ProjectType[] = ["retainer", "fixed_fee", "hourly", "internal", "time_off"];

export function buildPreview(data: HarvestData, excluded: Excluded, ws: WorkspaceFacts): ImportPreview {
  const has = (list: string[]) => new Set(list);
  const clients = has(ws.existing.clients);
  const projects = has(ws.existing.projects);
  const tasks = has(ws.existing.tasks);
  const entries = has(ws.existing.entries);
  const locked = new Set(ws.lockedMonths);

  const byType = Object.fromEntries(TYPES.map((t) => [t, 0])) as Record<ProjectType, number>;
  const clientIds = new Set(data.clients.map((c) => c.id));
  const importedProjects = data.projects.filter((p) => clientIds.has(p.client.id));
  for (const p of importedProjects) byType[projectType(p)]++;

  // People, matched the way the import matches them.
  const emails = assignEmails(data.users);
  const byHarvest = new Map(ws.members.filter((m) => m.harvestId).map((m) => [m.harvestId!, m]));
  const byEmail = new Map(ws.members.map((m) => [m.email.toLowerCase(), m]));
  const people: ImportPreview["people"] = { matched: [], added: [], inactive: [], withoutEmail: 0 };
  for (const u of data.users) {
    const r = mapUser(u, emails.get(u.id));
    const line = { name: r.name || r.email, email: r.email };
    if (emails.get(u.id) !== (u.email ?? "").trim()) people.withoutEmail++;
    const existing = byHarvest.get(String(u.id)) ?? byEmail.get(r.email.toLowerCase());
    if (existing) people.matched.push(line);
    else if (!u.is_active) people.inactive.push(line);
    else people.added.push(line);
  }

  const userIds = new Set(data.users.map((u) => u.id));
  const projectIds = new Set(importedProjects.map((p) => p.id));
  const taskIds = new Set(data.tasks.map((t) => t.id));
  const warnings: ImportPreview["warnings"] = {
    overOneDay: 0,
    zeroHours: 0,
    runningTimers: 0,
    overOneWeek: 0,
    closedMonth: 0,
    closedMonthMinutes: 0,
    retainersTodayBudget: byType.retainer,
    billableWithoutRate: 0,
    missingReference: 0,
  };
  const out: ImportPreview["entries"] = { total: 0, new: 0, first: null, last: null, minutes: 0, billableMinutes: 0, byYear: [] };
  const years = new Map<string, { minutes: number; entries: number }>();
  for (const e of data.timeEntries) {
    const reason = entrySkipReason(e);
    if (reason === "zero_hours") warnings.zeroHours++;
    else if (reason === "running_timer") warnings.runningTimers++;
    else if (reason === "over_one_week") warnings.overOneWeek++;
    if (reason) continue;
    const minutes = hoursToMinutes(e.hours);
    if (locked.has(`${e.spent_date.slice(0, 7)}-01`)) {
      warnings.closedMonth++;
      warnings.closedMonthMinutes += minutes;
      continue;
    }
    if (!userIds.has(e.user.id) || !projectIds.has(e.project.id) || !taskIds.has(e.task.id)) {
      warnings.missingReference++;
      continue;
    }
    if (minutes > 1440) warnings.overOneDay++;
    if (e.billable && e.billable_rate == null) warnings.billableWithoutRate++;
    out.total++;
    if (!entries.has(String(e.id))) out.new++;
    out.minutes += minutes;
    if (e.billable) out.billableMinutes += minutes;
    if (!out.first || e.spent_date < out.first) out.first = e.spent_date;
    if (!out.last || e.spent_date > out.last) out.last = e.spent_date;
    const y = years.get(e.spent_date.slice(0, 4)) ?? { minutes: 0, entries: 0 };
    y.minutes += minutes;
    y.entries++;
    years.set(e.spent_date.slice(0, 4), y);
  }
  out.byYear = [...years.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([year, v]) => ({ year, ...v }));

  const sortByName = (a: PersonLine, b: PersonLine) => a.name.localeCompare(b.name);
  people.matched.sort(sortByName);
  people.added.sort(sortByName);
  people.inactive.sort(sortByName);

  return {
    clients: {
      total: data.clients.length,
      new: data.clients.filter((c) => !clients.has(String(c.id))).length,
      archived: data.clients.filter((c) => !c.is_active).length,
    },
    projects: {
      total: importedProjects.length,
      new: importedProjects.filter((p) => !projects.has(String(p.id))).length,
      archived: importedProjects.filter((p) => !p.is_active).length,
      byType,
    },
    tasks: { total: data.tasks.length, new: data.tasks.filter((t) => !tasks.has(String(t.id))).length },
    people,
    entries: out,
    warnings,
    excluded,
  };
}

/** The comparison with Harvest that the import screen shows and the run row keeps. No names. */
export type RunComparison = {
  counts: { table: string; harvest: number; database: number }[];
  /** Tenths of a minute, as in Reconciliation. */
  total: CompareFigure;
  billable: CompareFigure;
  byYear: CompareFigure[];
  /** Harvest records not in the workspace, by table and reason, with hours for entries. */
  missing: { table: string; reason: string; records: number; hours: number }[];
  differing: number;
  extraInDatabase: number;
};

export type CompareFigure = {
  key: string;
  harvestEntries: number;
  databaseEntries: number;
  harvest: number;
  database: number;
  rounding: number;
  missing: number;
  unexplained: number;
};

export function compactReconciliation(rec: Reconciliation): RunComparison {
  const fig = (f: Reconciliation["total"]): CompareFigure => ({
    key: f.key,
    harvestEntries: f.harvestEntries,
    databaseEntries: f.databaseEntries,
    harvest: f.harvest,
    database: f.database,
    rounding: f.rounding,
    missing: f.missing,
    unexplained: f.unexplained,
  });
  const groups = new Map<string, { table: string; reason: string; records: number; hours: number }>();
  for (const m of rec.missing) {
    const k = `${m.table}:${m.reason}`;
    const g = groups.get(k) ?? { table: m.table, reason: m.reason, records: 0, hours: 0 };
    g.records++;
    g.hours += m.hours ?? 0;
    groups.set(k, g);
  }
  return {
    counts: rec.counts,
    total: fig(rec.total),
    billable: fig(rec.billable),
    byYear: rec.byYear.map(fig),
    missing: [...groups.values()].map((g) => ({ ...g, hours: Math.round(g.hours * 100) / 100 })),
    differing: rec.differing.length,
    extraInDatabase: rec.extraInDatabase.length,
  };
}
