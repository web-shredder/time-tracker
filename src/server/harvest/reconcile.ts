// Reconciliation: compares the Harvest records an import read with what the database holds,
// record by record, and sums both sides in minutes.
//
// The tracker stores whole minutes (hoursToMinutes), and Harvest stores hours to two decimals,
// so each figure splits the difference into rounding (records stored with rounded minutes),
// missing (Harvest records not in the database, each with a reason) and unexplained (records
// stored with other minutes, or database records Harvest no longer has). A complete import has
// no missing records other than the listed skips and no unexplained minutes.
//
// Sums are kept in tenths of a minute, which are exact for hours with two decimals.
import { entrySkipReason, hoursToMinutes, type HarvestTimeEntry } from "./map";
import type { HarvestData, ImportDb } from "./import";

export type SkippedRecord = {
  table: string;
  harvest_id: number;
  reason: string;
  /** Entries only. */
  hours?: number;
  date?: string;
};

export type Figure = {
  key: string;
  /** Display name. Shown on the terminal only. */
  label: string;
  harvestEntries: number;
  databaseEntries: number;
  /** Tenths of a minute. */
  harvest: number;
  database: number;
  rounding: number;
  missing: number;
  unexplained: number;
};

export type Reconciliation = {
  counts: { table: string; harvest: number; database: number }[];
  total: Figure;
  billable: Figure;
  byYear: Figure[];
  byClient: Figure[];
  byPerson: Figure[];
  /** Harvest records not in the database, with the reason. */
  missing: SkippedRecord[];
  /** Entries stored with other minutes, date, person, project or billable flag than Harvest has. */
  differing: { harvest_id: number; fields: string[] }[];
  /** Imported entries in the database that Harvest no longer has. */
  extraInDatabase: number[];
  entriesWithoutMoney: number;
  notes: {
    roundedHoursDiffer: number;
    harvestRoundedHours: number;
    harvestHours: number;
    overOneDay: number;
    lockedInHarvest: number;
    approved: number;
    billableWithoutRate: number;
    externalReferences: Record<string, number>;
    futureEntries: number;
  };
};

const tenths = (hours: number) => Math.round(hours * 100) * 6;

function figure(key: string, label: string): Figure {
  return { key, label, harvestEntries: 0, databaseEntries: 0, harvest: 0, database: 0, rounding: 0, missing: 0, unexplained: 0 };
}

class Groups {
  private map = new Map<string, Figure>();
  constructor(private labelOf: (key: string) => string) {}
  get(key: string): Figure {
    let f = this.map.get(key);
    if (!f) this.map.set(key, (f = figure(key, this.labelOf(key))));
    return f;
  }
  list(): Figure[] {
    return [...this.map.values()];
  }
}

type DbEntry = { minutes: number; date: string; billable: boolean; person: string; project: string; client: string; money: boolean };

/**
 * Compares Harvest with the workspace. `skipped` is the import's skip list, which gives the
 * reason for records it did not write; records missing for any other reason are listed as
 * missing_from_database (or locked_month when their month is closed).
 */
export async function reconcile(
  db: ImportDb,
  workspaceId: string,
  data: HarvestData,
  skipped: SkippedRecord[] = [],
): Promise<Reconciliation> {
  const ws = workspaceId;
  const dbRows = await db.query(
    `select e.harvest_id::text as h, e.minutes, e.entry_date::text as d, e.billable,
       m.harvest_id::text as u, p.harvest_id::text as p, c.harvest_id::text as c, (tm.entry_id is not null) as money
     from public.time_entries e
     join public.members m on m.id = e.member_id
     join public.projects p on p.id = e.project_id
     join public.clients c on c.id = p.client_id
     left join public.time_entry_money tm on tm.entry_id = e.id
     where e.workspace_id = $1 and e.harvest_id is not null`,
    [ws],
  );
  const stored = new Map<string, DbEntry>(
    dbRows.map((r) => [
      r.h as string,
      {
        minutes: Number(r.minutes),
        date: r.d as string,
        billable: r.billable === true || r.billable === "t",
        person: (r.u as string | null) ?? "",
        project: (r.p as string | null) ?? "",
        client: (r.c as string | null) ?? "",
        money: r.money === true || r.money === "t",
      },
    ]),
  );
  const lockedMonths = new Set(
    (await db.query("select month::text as m from public.month_locks where workspace_id = $1", [ws])).map((r) => r.m as string),
  );

  const counts: Reconciliation["counts"] = [];
  const missing: SkippedRecord[] = [];
  const skipReason = new Map(skipped.map((s) => [`${s.table}:${s.harvest_id}`, s.reason]));
  const lists: [string, string, number[]][] = [
    ["clients", "clients", data.clients.map((c) => c.id)],
    ["projects", "projects", data.projects.map((p) => p.id)],
    ["tasks", "tasks", data.tasks.map((t) => t.id)],
    ["members", "members", data.users.map((u) => u.id)],
  ];
  for (const [label, table, ids] of lists) {
    const rows = await db.query(
      `select harvest_id::text as h from public.${table} where workspace_id = $1 and harvest_id is not null`,
      [ws],
    );
    const have = new Set(rows.map((r) => r.h as string));
    counts.push({ table: label, harvest: ids.length, database: rows.length });
    for (const id of ids) {
      if (!have.has(String(id))) {
        missing.push({ table, harvest_id: id, reason: skipReason.get(`${table}:${id}`) ?? "missing_from_database" });
      }
    }
  }
  counts.push({ table: "time_entries", harvest: data.timeEntries.length, database: stored.size });

  const clientName = new Map(data.clients.map((c) => [String(c.id), c.name]));
  const projectClient = new Map(data.projects.map((p) => [String(p.id), String(p.client.id)]));
  const personName = new Map(data.users.map((u) => [String(u.id), `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim()]));
  const total = figure("total", "All time");
  const billable = figure("billable", "Billable");
  const years = new Groups((k) => k);
  const clients = new Groups((k) => clientName.get(k) ?? `Harvest client ${k}`);
  const people = new Groups((k) => personName.get(k) ?? `Harvest person ${k}`);
  const differing: Reconciliation["differing"] = [];
  const notes: Reconciliation["notes"] = {
    roundedHoursDiffer: 0,
    harvestRoundedHours: 0,
    harvestHours: 0,
    overOneDay: 0,
    lockedInHarvest: 0,
    approved: 0,
    billableWithoutRate: 0,
    externalReferences: {},
    futureEntries: 0,
  };
  const today = new Date().toISOString().slice(0, 10);
  let entriesWithoutMoney = 0;

  const groupsOf = (e: HarvestTimeEntry) => {
    const out = [total, years.get(e.spent_date.slice(0, 4)), people.get(String(e.user.id))];
    out.push(clients.get(projectClient.get(String(e.project.id)) ?? String(e.client?.id ?? "unknown")));
    if (e.billable) out.push(billable);
    return out;
  };

  const seen = new Set<string>();
  for (const e of data.timeEntries) {
    const key = String(e.id);
    seen.add(key);
    const exact = tenths(e.hours);
    notes.harvestHours += e.hours;
    notes.harvestRoundedHours += e.rounded_hours ?? e.hours;
    if (e.rounded_hours !== undefined && e.rounded_hours !== e.hours) notes.roundedHoursDiffer++;
    if (hoursToMinutes(e.hours) > 1440) notes.overOneDay++;
    if (e.is_locked) notes.lockedInHarvest++;
    if (e.approval_status === "approved") notes.approved++;
    if (e.billable && e.billable_rate == null) notes.billableWithoutRate++;
    if (e.spent_date > today) notes.futureEntries++;
    if (e.external_reference) {
      const service = e.external_reference.service || "unknown";
      notes.externalReferences[service] = (notes.externalReferences[service] ?? 0) + 1;
    }

    const row = stored.get(key);
    const groups = groupsOf(e);
    for (const g of groups) {
      g.harvestEntries++;
      g.harvest += exact;
    }
    if (!row) {
      const reason =
        skipReason.get(`time_entries:${e.id}`) ??
        entrySkipReason(e) ??
        (lockedMonths.has(`${e.spent_date.slice(0, 7)}-01`) ? "locked_month" : "missing_from_database");
      missing.push({ table: "time_entries", harvest_id: e.id, reason, hours: e.hours, date: e.spent_date });
      for (const g of groups) g.missing += exact;
      continue;
    }
    if (!row.money) entriesWithoutMoney++;
    const fields: string[] = [];
    if (row.minutes !== hoursToMinutes(e.hours)) fields.push("minutes");
    if (row.date !== e.spent_date) fields.push("date");
    if (row.billable !== e.billable) fields.push("billable");
    if (row.person !== String(e.user.id)) fields.push("person");
    if (row.project !== String(e.project.id)) fields.push("project");
    if (fields.length) differing.push({ harvest_id: e.id, fields });
    const dbTenths = row.minutes * 10;
    for (const g of groups) {
      g.databaseEntries++;
      g.database += dbTenths;
      if (row.minutes === hoursToMinutes(e.hours)) g.rounding += dbTenths - exact;
      else g.unexplained += dbTenths - exact;
    }
  }

  const extraInDatabase: number[] = [];
  for (const [key, row] of stored) {
    if (seen.has(key)) continue;
    extraInDatabase.push(Number(key));
    const groups = [total, years.get(row.date.slice(0, 4)), people.get(row.person), clients.get(row.client)];
    if (row.billable) groups.push(billable);
    for (const g of groups) {
      g.databaseEntries++;
      g.database += row.minutes * 10;
      g.unexplained += row.minutes * 10;
    }
  }

  const byHours = (a: Figure, b: Figure) => b.harvest - a.harvest || a.key.localeCompare(b.key);
  return {
    counts,
    total,
    billable,
    byYear: years.list().sort((a, b) => a.key.localeCompare(b.key)),
    byClient: clients.list().sort(byHours),
    byPerson: people.list().sort(byHours),
    missing,
    differing,
    extraInDatabase,
    entriesWithoutMoney,
    notes,
  };
}

const hours = (t: number) => (t / 600).toFixed(2);
const minutes = (t: number) => (t / 10).toFixed(1);

function table(title: string, rows: Figure[]): string[] {
  const width = Math.max(10, ...rows.map((r) => r.label.length));
  const out = [
    title,
    `  ${"".padEnd(width)}  ${"Harvest h".padStart(10)}  ${"Database h".padStart(10)}  ${"diff min".padStart(9)}  ${"rounding".padStart(9)}  ${"missing".padStart(9)}  ${"other".padStart(7)}`,
  ];
  for (const r of rows) {
    out.push(
      `  ${r.label.padEnd(width)}  ${hours(r.harvest).padStart(10)}  ${hours(r.database).padStart(10)}  ${minutes(r.database - r.harvest).padStart(9)}  ${minutes(r.rounding).padStart(9)}  ${minutes(-r.missing).padStart(9)}  ${minutes(r.unexplained).padStart(7)}`,
    );
  }
  return out;
}

function sumOf(label: string, rows: Figure[]): Figure {
  const f = figure("rest", label);
  for (const r of rows) {
    for (const k of ["harvestEntries", "databaseEntries", "harvest", "database", "rounding", "missing", "unexplained"] as const) f[k] += r[k];
  }
  return f;
}

/** The reconciliation as terminal lines. Client and person names appear only here. */
export function formatReconciliation(rec: Reconciliation, opts: { cap?: number; extraCounts?: Record<string, number> } = {}): string[] {
  const cap = opts.cap ?? 50;
  const out: string[] = ["", "RECONCILIATION (minutes; diff = rounding - missing + other)", "", "Records"];
  for (const c of rec.counts) out.push(`  ${c.table.padEnd(14)} Harvest ${String(c.harvest).padStart(7)}   database ${String(c.database).padStart(7)}`);
  for (const [k, v] of Object.entries(opts.extraCounts ?? {})) out.push(`  ${k.padEnd(14)} Harvest ${String(v).padStart(7)}   (counted only, not imported)`);
  out.push("");
  out.push(...table("Totals", [rec.total, rec.billable]), "");
  out.push(...table("Hours per year", rec.byYear), "");
  const top = rec.byClient.slice(0, 15);
  const rest = rec.byClient.slice(15);
  out.push(...table("Hours per client (top 15 by Harvest hours)", rest.length ? [...top, sumOf(`${rest.length} other clients`, rest)] : top), "");
  out.push(...table("Hours per person", rec.byPerson), "");

  const reasons = new Map<string, typeof rec.missing>();
  for (const m of rec.missing) {
    const k = `${m.table} / ${m.reason}`;
    reasons.set(k, [...(reasons.get(k) ?? []), m]);
  }
  out.push(`Harvest records not in the database: ${rec.missing.length}`);
  for (const [k, list] of reasons) {
    const hoursSum = list.reduce((s, m) => s + (m.hours ?? 0), 0);
    out.push(`  ${k}: ${list.length}${list[0].hours !== undefined ? ` (${hoursSum.toFixed(2)} h)` : ""}`);
    const shown = list.slice(0, cap).map((m) => (m.hours !== undefined ? `${m.harvest_id} (${m.date}, ${m.hours} h)` : String(m.harvest_id)));
    out.push(`    ${shown.join(", ")}${list.length > cap ? `, and ${list.length - cap} more in the file` : ""}`);
  }
  out.push(`Entries stored with different values: ${rec.differing.length}`);
  for (const d of rec.differing.slice(0, cap)) out.push(`  ${d.harvest_id}: ${d.fields.join(", ")}`);
  out.push(`Imported entries Harvest no longer has: ${rec.extraInDatabase.length}`);
  if (rec.extraInDatabase.length) out.push(`  ${rec.extraInDatabase.slice(0, cap).join(", ")}`);
  out.push(`Entries without a money row: ${rec.entriesWithoutMoney}`);
  out.push("");
  const n = rec.notes;
  out.push("Notes");
  out.push(
    `  Stored hours are Harvest's unrounded hours. rounded_hours differs on ${n.roundedHoursDiffer} entries ` +
      `(${n.harvestRoundedHours.toFixed(2)} rounded h vs ${n.harvestHours.toFixed(2)} h); the API does not show the account's rounding setting.`,
  );
  out.push(`  Entries over 24 hours, kept whole: ${n.overOneDay}`);
  out.push(`  Entries locked in Harvest (imported; no month is closed): ${n.lockedInHarvest}; approved: ${n.approved}`);
  out.push(`  Billable entries with no billable rate in Harvest (stored with rate 0): ${n.billableWithoutRate}`);
  out.push(`  Entries dated after today: ${n.futureEntries}`);
  const ext = Object.entries(n.externalReferences);
  out.push(`  Entries with an external reference (not stored): ${ext.reduce((s, [, v]) => s + v, 0)}${ext.length ? ` (${ext.map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}`);
  out.push(`  Monthly-budget projects get one retainer term with Harvest's current budget; Harvest keeps no budget history.`);
  return out;
}
