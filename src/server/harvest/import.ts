// Harvest import. Writes Harvest records into one workspace through a plain SQL interface, so
// tests run it against PGlite and the CLI runs it against the remote database.
//
// The import is service-level: it bypasses row-level security, and the caller must check that
// the person running it is an owner of the workspace, because it writes cost rates.
//
// It first reads every Harvest list into memory, then writes in one transaction. A dry run does
// all the work and rolls back. Records upsert on their natural keys, so a second run updates
// rows in place; a row whose values did not change is not written and not counted.
//
// Large sets are written in batches: one statement per batch of rows, passed as one JSON array
// and expanded with jsonb_to_recordset. Each write statement also requires the
// transaction-local setting app.importing to be 'on', so a statement that reaches the database
// outside the import transaction (after a dropped connection and a silent reconnect) writes
// nothing. The import also checks, at each phase, that it is still on the same backend process
// with app.importing on, and aborts if not.
import {
  DAY_MINUTES,
  assignEmails,
  entrySkipReason,
  mapClient,
  mapEntry,
  mapProject,
  mapTask,
  mapTaskAssignment,
  mapUser,
  mapUserAssignment,
  type HarvestBillBy,
  type HarvestClient,
  type HarvestProject,
  type HarvestTask,
  type HarvestTaskAssignment,
  type HarvestTimeEntry,
  type HarvestUser,
  type HarvestUserAssignment,
} from "./map";
import { reconcile, type Reconciliation, type SkippedRecord } from "./reconcile";

export type Row = Record<string, unknown>;

/** The database the import writes through. Every call must run on the same connection. */
export type ImportDb = { query(sql: string, params?: unknown[]): Promise<Row[]> };

type Many<T> = AsyncIterable<T> | Iterable<T>;

/** The Harvest lists the import reads, in any order of arrival; each is walked once. */
export type HarvestSource = {
  clients: Many<HarvestClient>;
  tasks: Many<HarvestTask>;
  users: Many<HarvestUser>;
  projects: Many<HarvestProject>;
  taskAssignments: Many<HarvestTaskAssignment>;
  userAssignments: Many<HarvestUserAssignment>;
  timeEntries: Many<HarvestTimeEntry>;
};

/** Every Harvest list, read into memory. */
export type HarvestData = {
  clients: HarvestClient[];
  tasks: HarvestTask[];
  users: HarvestUser[];
  projects: HarvestProject[];
  taskAssignments: HarvestTaskAssignment[];
  userAssignments: HarvestUserAssignment[];
  timeEntries: HarvestTimeEntry[];
};

export const IMPORT_TABLES = [
  "clients",
  "tasks",
  "members",
  "projects",
  "retainer_terms",
  "project_rates",
  "project_tasks",
  "project_members",
  "project_member_rates",
  "member_rates",
  "time_entries",
  "time_entry_money",
  "time_entry_costs",
] as const;
export type ImportTable = (typeof IMPORT_TABLES)[number];

export type TableCounts = { inserted: number; updated: number; skipped: number };

export type ImportResult = {
  dryRun: boolean;
  tables: Record<ImportTable, TableCounts>;
  /** Entries dated in a closed month, or already stored in one. */
  skippedLocked: number;
  /** Entries with zero hours. */
  skippedZeroHours: number;
  /** Entries whose timer was still running. */
  skippedRunning: number;
  /** Records whose client, project, task or person was not imported, or entries over a week. */
  skippedInvalid: number;
  /** Every skipped record, with its Harvest id and reason. */
  skipped: SkippedRecord[];
  /** Records the owner's choices left out (ImportSelection). */
  excluded: Excluded;
  /** Entries over 24 hours, imported under the limit in migration 0011. */
  overOneDay: number;
  /** SQL statements sent, including begin and commit. */
  statements: number;
  seconds: number;
  reconciliation?: Reconciliation;
};

export type ImportOptions = {
  dryRun: boolean;
  actorMemberId?: string | null;
  /** Compares Harvest with the database inside the transaction, before commit or rollback. */
  reconcile?: boolean;
  /** Rows per write statement. */
  batchSize?: number;
  /** Called with one line per phase. */
  onProgress?: (line: string) => void;
  /** Called after each phase with its name and counts, for the import screen's progress. */
  onPhase?: (p: ImportPhase) => void | Promise<void>;
  /** What to import; the default imports everything and adds people as invited members. */
  select?: ImportSelection;
};

/**
 * The owner's choices on the import screen.
 * - activeOnly: leave out archived Harvest clients and projects, and everything on them.
 * - from: leave out time entries dated before this day (YYYY-MM-DD).
 * - people: "invite" adds new people as members who can sign in with Google using that email;
 *   "placeholder" adds them archived, so they carry their history and cannot sign in. People
 *   already in the workspace keep their state either way.
 */
export type ImportSelection = { activeOnly?: boolean; from?: string | null; people?: "invite" | "placeholder" };

export type Excluded = { clients: number; projects: number; entriesArchived: number; entriesBeforeFrom: number };

/**
 * The Harvest records an import with these choices reads: archived clients and projects and the
 * records on them are left out when activeOnly; entries before from are left out. Pure.
 */
export function selectData(data: HarvestData, select: ImportSelection = {}): { data: HarvestData; excluded: Excluded } {
  const excluded: Excluded = { clients: 0, projects: 0, entriesArchived: 0, entriesBeforeFrom: 0 };
  let { clients, projects } = data;
  if (select.activeOnly) {
    const activeClients = new Set(data.clients.filter((c) => c.is_active).map((c) => c.id));
    clients = data.clients.filter((c) => activeClients.has(c.id));
    projects = data.projects.filter((p) => p.is_active && activeClients.has(p.client.id));
    excluded.clients = data.clients.length - clients.length;
    excluded.projects = data.projects.length - projects.length;
  }
  const kept = new Set(projects.map((p) => p.id));
  const from = select.from && /^\d{4}-\d{2}-\d{2}$/.test(select.from) ? select.from : null;
  const timeEntries = data.timeEntries.filter((e) => {
    if (select.activeOnly && !kept.has(e.project.id)) {
      excluded.entriesArchived++;
      return false;
    }
    if (from && e.spent_date < from) {
      excluded.entriesBeforeFrom++;
      return false;
    }
    return true;
  });
  return {
    data: {
      ...data,
      clients,
      projects,
      taskAssignments: select.activeOnly ? data.taskAssignments.filter((a) => kept.has(a.project.id)) : data.taskAssignments,
      userAssignments: select.activeOnly ? data.userAssignments.filter((a) => kept.has(a.project.id)) : data.userAssignments,
      timeEntries,
    },
    excluded,
  };
}

/** Thrown when another import holds the workspace's import lock. */
export class ImportBusyError extends Error {
  constructor() {
    super("An import is already running in this workspace.");
  }
}

/** Thrown when the workspace is scheduled for deletion. */
export class WorkspacePendingDeletionError extends Error {
  constructor() {
    super("This workspace is scheduled for deletion and is read-only.");
  }
}

/** Harvest lists read first, then tables written, in this order. */
export const READ_PHASES = ["clients", "tasks", "users", "projects", "taskAssignments", "userAssignments", "timeEntries"] as const;
export const WRITE_PHASES = [
  "clients",
  "tasks",
  "members",
  "projects",
  "project_rates",
  "retainer_terms",
  "project_tasks",
  "project_members",
  "project_member_rates",
  "time_entries",
  "time_entry_money",
  "time_entry_costs",
  "member_rates",
] as const;

export type ImportPhase =
  | { kind: "read"; name: (typeof READ_PHASES)[number] | string; records: number; step: number; steps: number }
  | { kind: "write"; name: ImportTable | "reconcile"; counts: TableCounts | null; step: number; steps: number };

/** Steps in one run: each Harvest list, each table, and the comparison when asked. */
export function importSteps(opts: { readsHarvest: boolean; reconcile?: boolean }): number {
  return (opts.readsHarvest ? READ_PHASES.length : 0) + WRITE_PHASES.length + (opts.reconcile ? 1 : 0);
}

const GUARD = "current_setting('app.importing', true) = 'on'";
const INSERTED = "(xmax::text = '0') as inserted";

async function toArray<T>(items: Many<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** Reads every Harvest list into memory, reporting each list's count. */
export async function loadHarvest(
  source: HarvestSource,
  onProgress?: (line: string) => void,
  onRead?: (name: string, records: number, step: number) => void | Promise<void>,
): Promise<HarvestData> {
  const started = Date.now();
  const out = {} as HarvestData;
  let step = 0;
  for (const key of Object.keys(source) as (keyof HarvestSource)[]) {
    (out as Record<string, unknown>)[key] = await toArray(source[key] as Many<unknown>);
    onProgress?.(`Harvest ${key}: ${out[key].length} records (${elapsed(started)})`);
    await onRead?.(key, out[key].length, ++step);
  }
  return out;
}

const elapsed = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function runImport(
  db: ImportDb,
  workspaceId: string,
  source: HarvestSource | HarvestData,
  opts: ImportOptions,
): Promise<ImportResult> {
  const started = Date.now();
  const progress = opts.onProgress ?? (() => {});
  const batchSize = opts.batchSize ?? 1000;
  const result: ImportResult = {
    dryRun: opts.dryRun,
    tables: Object.fromEntries(IMPORT_TABLES.map((t) => [t, { inserted: 0, updated: 0, skipped: 0 }])) as Record<
      ImportTable,
      TableCounts
    >,
    skippedLocked: 0,
    skippedZeroHours: 0,
    skippedRunning: 0,
    skippedInvalid: 0,
    skipped: [],
    excluded: { clients: 0, projects: 0, entriesArchived: 0, entriesBeforeFrom: 0 },
    overOneDay: 0,
    statements: 0,
    seconds: 0,
  };
  const readsHarvest = !isData(source);
  const steps = importSteps({ readsHarvest, reconcile: opts.reconcile });
  let step = 0;
  const read = isData(source)
    ? source
    : await loadHarvest(source, progress, async (name, records, n) => {
        step = n;
        await opts.onPhase?.({ kind: "read", name, records, step, steps });
      });
  const selected = selectData(read, opts.select);
  const data = selected.data;
  result.excluded = selected.excluded;
  const placeholders = opts.select?.people === "placeholder";
  const importedAt = new Date().toISOString();
  const ws = workspaceId;
  const q = (sql: string, params: unknown[] = []) => {
    result.statements++;
    return db.query(sql, params);
  };

  const count = (table: ImportTable, rows: Row[]) => {
    for (const row of rows) {
      if (row.inserted === true || row.inserted === "t") result.tables[table].inserted++;
      else result.tables[table].updated++;
    }
  };
  const skip = (table: ImportTable, harvestId: number, reason: string, extra: Partial<SkippedRecord> = {}) => {
    result.tables[table].skipped++;
    result.skipped.push({ table, harvest_id: harvestId, reason, ...extra });
  };

  /**
   * Writes rows in batches with one statement each. The statement reads the batch as $2
   * (a JSON array as text) with $1 the workspace id, and returns one row per inserted or updated row.
   */
  const writeBatches = async <T>(table: ImportTable, sql: string, rows: T[]): Promise<Row[]> => {
    const out: Row[] = [];
    for (const batch of chunks(rows, batchSize)) {
      const returned = await q(sql, [ws, JSON.stringify(batch)]);
      count(table, returned);
      out.push(...returned);
    }
    return out;
  };

  /** Harvest id (as text) to row id, for rows already in the workspace. */
  const idMap = async (table: string) => {
    const rows = await q(
      `select harvest_id::text as h, id from public.${table} where workspace_id = $1 and harvest_id is not null`,
      [ws],
    );
    return new Map(rows.map((r) => [r.h as string, r.id as string]));
  };

  let backendPid: unknown = null;
  /** Aborts when the connection is no longer the one that began the transaction. */
  const checkSession = async (phase: string) => {
    const [row] = await q(
      "select pg_backend_pid()::int as pid, coalesce(current_setting('app.importing', true), '') as importing",
    );
    if (row?.pid !== backendPid || row?.importing !== "on") {
      throw new Error(
        `Import aborted at "${phase}": the database connection changed (backend ${String(backendPid)} became ` +
          `${String(row?.pid)}, app.importing is "${String(row?.importing)}"). The transaction was lost and nothing was committed.`,
      );
    }
  };
  let phaseStarted = Date.now();
  const phase = async (name: string, detail: string) => {
    await checkSession(name);
    const c = (IMPORT_TABLES as readonly string[]).includes(name) ? result.tables[name as ImportTable] : null;
    const counts = c ? `${c.inserted} inserted, ${c.updated} updated, ${c.skipped} skipped` : "";
    progress(`${name}: ${detail}${counts ? `; ${counts}` : ""} (${elapsed(phaseStarted)}, total ${elapsed(started)})`);
    step++;
    await opts.onPhase?.({ kind: "write", name: name as ImportTable | "reconcile", counts: c ? { ...c } : null, step, steps });
    phaseStarted = Date.now();
  };

  await q("begin");
  try {
    await q("select set_config('app.importing', 'on', true)");
    const [first] = await q("select pg_backend_pid()::int as pid");
    backendPid = first?.pid;
    const found = await q("select deletion_requested_at is not null as pending from public.workspaces where id = $1", [ws]);
    if (found.length === 0) throw new Error(`Workspace ${ws} not found`);
    if (found[0].pending === true || found[0].pending === "t") throw new WorkspacePendingDeletionError();
    // One import per workspace at a time, held until this transaction ends.
    const [lock] = await q("select pg_try_advisory_xact_lock(hashtext('harvest-import:' || $1::text)) as got", [ws]);
    if (!(lock?.got === true || lock?.got === "t")) throw new ImportBusyError();
    phaseStarted = Date.now();

    // Clients.
    const clientIds = await idMap("clients");
    const clientRows = data.clients.map(mapClient);
    for (const r of await writeBatches(
      "clients",
      `insert into public.clients as t (workspace_id, harvest_id, name, archived_at)
       select $1, s.harvest_id, s.name, s.archived_at
       from jsonb_to_recordset($2::text::jsonb) as s(harvest_id bigint, name text, archived_at timestamptz)
       where ${GUARD}
       on conflict (workspace_id, harvest_id) do update set name = excluded.name, archived_at = excluded.archived_at
       where (t.name, t.archived_at) is distinct from (excluded.name, excluded.archived_at)
       returning id, harvest_id::text as h, ${INSERTED}`,
      clientRows,
    ))
      clientIds.set(r.h as string, r.id as string);
    await phase("clients", `${clientRows.length} in Harvest`);

    // Tasks.
    const taskIds = await idMap("tasks");
    const taskRows = data.tasks.map(mapTask);
    for (const r of await writeBatches(
      "tasks",
      `insert into public.tasks as t (workspace_id, harvest_id, name, billable_default, add_to_new_projects, archived_at)
       select $1, s.harvest_id, s.name, s.billable_default, s.add_to_new_projects, s.archived_at
       from jsonb_to_recordset($2::text::jsonb) as s(harvest_id bigint, name text, billable_default boolean,
         add_to_new_projects boolean, archived_at timestamptz)
       where ${GUARD}
       on conflict (workspace_id, harvest_id) do update set
         name = excluded.name, billable_default = excluded.billable_default,
         add_to_new_projects = excluded.add_to_new_projects,
         archived_at = case when t.merged_into is null then excluded.archived_at else t.archived_at end
       where (t.name, t.billable_default, t.add_to_new_projects, t.archived_at)
         is distinct from (excluded.name, excluded.billable_default, excluded.add_to_new_projects,
           case when t.merged_into is null then excluded.archived_at else t.archived_at end)
       returning id, harvest_id::text as h, ${INSERTED}`,
      taskRows,
    ))
      taskIds.set(r.h as string, r.id as string);
    await phase("tasks", `${taskRows.length} in Harvest`);

    // Tasks merged into the standard list (scripts/standardize-tasks.ts) stay archived: projects do
    // not link them again, and their entries go to the standard task (see the entries phase).
    const mergedInto = new Map(
      (await q("select id, merged_into from public.tasks where workspace_id = $1 and merged_into is not null", [ws])).map(
        (r) => [r.id as string, r.merged_into as string],
      ),
    );

    // People. Match by Harvest id, then by email ignoring case. A person who signs in keeps
    // their name, role and capacity; only the Harvest id is set on them. People without an
    // email, or sharing one, get a placeholder address (see assignEmails).
    const memberRows = await q(
      `select id, lower(email::text) as email, harvest_id::text as h, user_id, archived_at
       from public.members where workspace_id = $1 and removed_at is null`,
      [ws],
    );
    const byHarvest = new Map(memberRows.filter((m) => m.h).map((m) => [m.h as string, m]));
    const byEmail = new Map(memberRows.map((m) => [m.email as string, m]));
    const emails = assignEmails(data.users);
    const memberIds = new Map<string, string>();
    const userRates: { memberId: string; harvestId: string; billable: number | null; cost: number | null; createdOn: string }[] = [];
    for (const u of data.users) {
      const r = mapUser(u, emails.get(u.id));
      const h = String(r.harvest_id);
      const existing = byHarvest.get(h) ?? byEmail.get(r.email.toLowerCase());
      let memberId: string;
      if (existing && existing.user_id) {
        memberId = existing.id as string;
        count(
          "members",
          await q(
            `update public.members set harvest_id = $2 where id = $1 and harvest_id is distinct from $2 and ${GUARD}
             returning id, false as inserted`,
            [memberId, r.harvest_id],
          ),
        );
      } else if (existing) {
        memberId = existing.id as string;
        // With placeholders, a person Harvest lists as active keeps the archive state they have.
        const archived = placeholders && r.archived_at === null ? toIso(existing.archived_at) : r.archived_at;
        count(
          "members",
          await q(
            `update public.members set harvest_id = $2, name = $3, weekly_capacity_minutes = $4, archived_at = $5
             where id = $1 and ${GUARD} and (harvest_id, name, weekly_capacity_minutes, archived_at)
               is distinct from ($2::bigint, $3::text, $4::int, $5::timestamptz)
             returning id, false as inserted`,
            [memberId, r.harvest_id, r.name, r.weekly_capacity_minutes, archived],
          ),
        );
      } else {
        const rows = await q(
          `insert into public.members (workspace_id, email, name, role, weekly_capacity_minutes, archived_at, harvest_id)
           select $1, $2, $3, 'member', $4, $5, $6 where ${GUARD}
           returning id, ${INSERTED}`,
          [ws, r.email, r.name, r.weekly_capacity_minutes, r.archived_at ?? (placeholders ? importedAt : null), r.harvest_id],
        );
        if (!rows[0]) throw new Error("Import aborted: a member insert ran outside the import transaction.");
        count("members", rows);
        memberId = rows[0].id as string;
      }
      memberIds.set(h, memberId);
      userRates.push({ memberId, harvestId: h, billable: r.billable_rate_cents, cost: r.cost_rate_cents, createdOn: r.created_on });
    }
    await phase("members", `${data.users.length} in Harvest`);

    // First entry date per project and per person: retainer terms and default rates start there.
    const firstByProject = new Map<number, string>();
    const firstByUser = new Map<string, string>();
    for (const e of data.timeEntries) {
      const p = firstByProject.get(e.project.id);
      if (!p || e.spent_date < p) firstByProject.set(e.project.id, e.spent_date);
      const u = firstByUser.get(String(e.user.id));
      if (!u || e.spent_date < u) firstByUser.set(String(e.user.id), e.spent_date);
    }

    // Projects, their project rate and retainer terms.
    const projectIds = await idMap("projects");
    const billBy = new Map<string, HarvestBillBy>();
    const projectRows: (ReturnType<typeof mapProject> & { client_id: string })[] = [];
    for (const p of data.projects) {
      const r = mapProject(p, firstByProject.get(p.id));
      const clientId = clientIds.get(String(r.client_harvest_id));
      if (!clientId) {
        skip("projects", r.harvest_id, "missing_client");
        continue;
      }
      billBy.set(String(r.harvest_id), p.bill_by);
      projectRows.push({ ...r, client_id: clientId });
    }
    for (const r of await writeBatches(
      "projects",
      `insert into public.projects as t
         (workspace_id, harvest_id, client_id, name, type, budget_minutes, budget_cents, starts_on, ends_on, archived_at)
       select $1, s.harvest_id, s.client_id, s.name, s.type::public.project_type, s.budget_minutes, s.budget_cents,
         s.starts_on, s.ends_on, s.archived_at
       from jsonb_to_recordset($2::text::jsonb) as s(harvest_id bigint, client_id uuid, name text, type text,
         budget_minutes int, budget_cents bigint, starts_on date, ends_on date, archived_at timestamptz)
       where ${GUARD}
       on conflict (workspace_id, harvest_id) do update set
         client_id = excluded.client_id, name = excluded.name, type = excluded.type,
         budget_minutes = excluded.budget_minutes, budget_cents = excluded.budget_cents,
         starts_on = excluded.starts_on, ends_on = excluded.ends_on, archived_at = excluded.archived_at
       where (t.client_id, t.name, t.type, t.budget_minutes, t.budget_cents, t.starts_on, t.ends_on, t.archived_at)
         is distinct from (excluded.client_id, excluded.name, excluded.type, excluded.budget_minutes,
           excluded.budget_cents, excluded.starts_on, excluded.ends_on, excluded.archived_at)
       returning id, harvest_id::text as h, ${INSERTED}`,
      projectRows,
    ))
      projectIds.set(r.h as string, r.id as string);
    await phase("projects", `${data.projects.length} in Harvest`);

    const projectId = (harvestId: number) => projectIds.get(String(harvestId));
    await writeBatches(
      "project_rates",
      `insert into public.project_rates as t (project_id, workspace_id, rate_cents)
       select s.project_id, $1, s.rate_cents
       from jsonb_to_recordset($2::text::jsonb) as s(project_id uuid, rate_cents int)
       where ${GUARD}
       on conflict (project_id) do update set rate_cents = excluded.rate_cents
       where t.rate_cents is distinct from excluded.rate_cents
       returning project_id as id, ${INSERTED}`,
      projectRows
        .filter((r) => r.rate_cents !== null)
        .map((r) => ({ project_id: projectId(r.harvest_id), rate_cents: r.rate_cents })),
    );
    await phase("project_rates", "projects billed by project");

    // Harvest rarely has the monthly fee; keep a fee an admin entered when Harvest has none.
    const retainers = projectRows.filter((r) => r.retainer);
    await writeBatches(
      "retainer_terms",
      `insert into public.retainer_terms as t (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents)
       select $1, s.project_id, s.effective_from, s.monthly_minutes, s.monthly_fee_cents
       from jsonb_to_recordset($2::text::jsonb) as s(project_id uuid, effective_from date, monthly_minutes int, monthly_fee_cents bigint)
       where ${GUARD}
       on conflict (project_id, effective_from) do update set
         monthly_minutes = excluded.monthly_minutes,
         monthly_fee_cents = coalesce(excluded.monthly_fee_cents, t.monthly_fee_cents)
       where (t.monthly_minutes, t.monthly_fee_cents)
         is distinct from (excluded.monthly_minutes, coalesce(excluded.monthly_fee_cents, t.monthly_fee_cents))
       returning id, ${INSERTED}`,
      retainers.map((r) => ({ project_id: projectId(r.harvest_id), ...r.retainer })),
    );
    await phase("retainer_terms", `${retainers.length} monthly-budget projects`);

    // Tasks on projects.
    const projectTasks = new Map<string, { project_id: string; task_id: string; billable: boolean }>();
    for (const a of data.taskAssignments) {
      const r = mapTaskAssignment(a);
      const pid = projectId(r.project_harvest_id);
      const tid = taskIds.get(String(r.task_harvest_id));
      if (!pid || !tid) {
        skip("project_tasks", a.id, pid ? "missing_task" : "missing_project");
        continue;
      }
      if (mergedInto.has(tid)) continue;
      projectTasks.set(`${pid}:${tid}`, { project_id: pid, task_id: tid, billable: r.billable });
    }
    await writeBatches(
      "project_tasks",
      `insert into public.project_tasks as t (project_id, task_id, workspace_id, billable)
       select s.project_id, s.task_id, $1, s.billable
       from jsonb_to_recordset($2::text::jsonb) as s(project_id uuid, task_id uuid, billable boolean)
       where ${GUARD}
       on conflict (project_id, task_id) do update set billable = excluded.billable
       where t.billable is distinct from excluded.billable
       returning project_id as id, ${INSERTED}`,
      [...projectTasks.values()],
    );
    await phase("project_tasks", `${data.taskAssignments.length} task assignments in Harvest`);

    // People on projects, and per-person rates on projects billed by person.
    const projectMembers = new Map<string, { project_id: string; member_id: string; is_manager: boolean }>();
    const memberRates = new Map<string, { project_id: string; member_id: string; rate_cents: number }>();
    for (const a of data.userAssignments) {
      const r = mapUserAssignment(a, billBy.get(String(a.project.id)));
      const pid = projectId(r.project_harvest_id);
      const mid = memberIds.get(String(r.user_harvest_id));
      if (!pid || !mid) {
        skip("project_members", a.id, pid ? "missing_person" : "missing_project");
        continue;
      }
      projectMembers.set(`${pid}:${mid}`, { project_id: pid, member_id: mid, is_manager: r.is_manager });
      if (r.rate_cents !== null) memberRates.set(`${pid}:${mid}`, { project_id: pid, member_id: mid, rate_cents: r.rate_cents });
    }
    await writeBatches(
      "project_members",
      `insert into public.project_members as t (project_id, member_id, workspace_id, is_manager)
       select s.project_id, s.member_id, $1, s.is_manager
       from jsonb_to_recordset($2::text::jsonb) as s(project_id uuid, member_id uuid, is_manager boolean)
       where ${GUARD}
       on conflict (project_id, member_id) do update set is_manager = excluded.is_manager
       where t.is_manager is distinct from excluded.is_manager
       returning project_id as id, ${INSERTED}`,
      [...projectMembers.values()],
    );
    await phase("project_members", `${data.userAssignments.length} user assignments in Harvest`);
    await writeBatches(
      "project_member_rates",
      `insert into public.project_member_rates as t (project_id, member_id, workspace_id, rate_cents)
       select s.project_id, s.member_id, $1, s.rate_cents
       from jsonb_to_recordset($2::text::jsonb) as s(project_id uuid, member_id uuid, rate_cents int)
       where ${GUARD}
       on conflict (project_id, member_id) do update set rate_cents = excluded.rate_cents
       where t.rate_cents is distinct from excluded.rate_cents
       returning project_id as id, ${INSERTED}`,
      [...memberRates.values()],
    );
    await phase("project_member_rates", "people on projects billed by person");

    // Time entries and the rates Harvest recorded on each.
    const lockedMonths = new Set(
      (await q("select month::text as m from public.month_locks where workspace_id = $1", [ws])).map((r) => r.m as string),
    );
    const isLocked = (date: string) => lockedMonths.has(`${date.slice(0, 7)}-01`);
    const storedDates = new Map(
      (
        await q(
          "select harvest_id::text as h, entry_date::text as d from public.time_entries where workspace_id = $1 and harvest_id is not null",
          [ws],
        )
      ).map((r) => [r.h as string, r.d as string]),
    );

    const entries = new Map<number, Row>();
    const money: Row[] = [];
    for (const e of data.timeEntries) {
      const r = mapEntry(e);
      const info = { hours: e.hours, date: e.spent_date };
      const reason = entrySkipReason(e);
      if (reason) {
        if (reason === "zero_hours") result.skippedZeroHours++;
        else if (reason === "running_timer") result.skippedRunning++;
        else result.skippedInvalid++;
        skip("time_entries", r.harvest_id, reason, info);
        continue;
      }
      const stored = storedDates.get(String(r.harvest_id));
      if (isLocked(r.entry_date) || (stored !== undefined && isLocked(stored))) {
        result.skippedLocked++;
        skip("time_entries", r.harvest_id, "locked_month", info);
        continue;
      }
      const memberId = memberIds.get(String(r.user_harvest_id));
      const pid = projectId(r.project_harvest_id);
      const taskId = taskIds.get(String(r.task_harvest_id));
      if (!memberId || !pid || !taskId) {
        result.skippedInvalid++;
        skip("time_entries", r.harvest_id, !memberId ? "missing_person" : !pid ? "missing_project" : "missing_task", info);
        continue;
      }
      if (r.minutes > DAY_MINUTES) result.overOneDay++;
      entries.set(r.harvest_id, {
        harvest_id: r.harvest_id,
        member_id: memberId,
        project_id: pid,
        task_id: mergedInto.get(taskId) ?? taskId,
        original_task_id: mergedInto.has(taskId) ? taskId : null,
        entry_date: r.entry_date,
        minutes: r.minutes,
        note: r.note,
        billable: r.billable,
      });
      money.push({ harvest_id: r.harvest_id, b: r.billable_rate_cents, c: r.cost_rate_cents });
    }
    await writeBatches(
      "time_entries",
      `insert into public.time_entries as t
         (workspace_id, harvest_id, member_id, project_id, task_id, original_task_id, entry_date, minutes, note, billable, source)
       select $1, s.harvest_id, s.member_id, s.project_id, s.task_id, s.original_task_id, s.entry_date, s.minutes, s.note,
         s.billable, 'import'
       from jsonb_to_recordset($2::text::jsonb) as s(harvest_id bigint, member_id uuid, project_id uuid, task_id uuid,
         original_task_id uuid, entry_date date, minutes int, note text, billable boolean)
       where ${GUARD}
       on conflict (workspace_id, harvest_id) do update set
         member_id = excluded.member_id, project_id = excluded.project_id,
         -- An entry whose Harvest task is unchanged keeps the standard task it was given.
         task_id = case when coalesce(t.original_task_id, t.task_id) = coalesce(excluded.original_task_id, excluded.task_id)
           then t.task_id else excluded.task_id end,
         original_task_id = case when coalesce(t.original_task_id, t.task_id) = coalesce(excluded.original_task_id, excluded.task_id)
           then t.original_task_id else excluded.original_task_id end,
         entry_date = excluded.entry_date, minutes = excluded.minutes, note = excluded.note,
         billable = excluded.billable
       where (t.member_id, t.project_id, t.entry_date, t.minutes, t.note, t.billable)
         is distinct from (excluded.member_id, excluded.project_id, excluded.entry_date,
           excluded.minutes, excluded.note, excluded.billable)
         or coalesce(t.original_task_id, t.task_id) is distinct from coalesce(excluded.original_task_id, excluded.task_id)
       returning id, ${INSERTED}`,
      [...entries.values()],
    );
    await phase("time_entries", `${data.timeEntries.length} in Harvest`);

    await writeBatches(
      "time_entry_money",
      `insert into public.time_entry_money as t (entry_id, workspace_id, billable_rate_cents)
       select e.id, e.workspace_id, s.b
       from jsonb_to_recordset($2::text::jsonb) as s(harvest_id bigint, b int)
       join public.time_entries e on e.workspace_id = $1 and e.harvest_id = s.harvest_id
       where ${GUARD}
       on conflict (entry_id) do update set billable_rate_cents = excluded.billable_rate_cents
       where t.billable_rate_cents is distinct from excluded.billable_rate_cents
       returning entry_id as id, ${INSERTED}`,
      money.map((r) => ({ harvest_id: r.harvest_id, b: r.b })),
    );
    await phase("time_entry_money", "billable rates Harvest recorded on each entry");

    // Cost rates go to their own table, which only an owner can read (migration 0012).
    await writeBatches(
      "time_entry_costs",
      `insert into public.time_entry_costs as t (entry_id, workspace_id, cost_rate_cents)
       select e.id, e.workspace_id, s.c
       from jsonb_to_recordset($2::text::jsonb) as s(harvest_id bigint, c int)
       join public.time_entries e on e.workspace_id = $1 and e.harvest_id = s.harvest_id
       where ${GUARD}
       on conflict (entry_id) do update set cost_rate_cents = excluded.cost_rate_cents
       where t.cost_rate_cents is distinct from excluded.cost_rate_cents
       returning entry_id as id, ${INSERTED}`,
      money.map((r) => ({ harvest_id: r.harvest_id, c: r.c })),
    );
    await phase("time_entry_costs", "cost rates Harvest recorded on each entry");

    // Default rates per person, effective from their first entry (or their Harvest start).
    const rateRows: Row[] = [];
    for (const u of userRates) {
      const effectiveFrom = firstByUser.get(u.harvestId) ?? u.createdOn;
      if (u.billable !== null) rateRows.push({ member_id: u.memberId, kind: "billable", cents: u.billable, effective_from: effectiveFrom });
      if (u.cost !== null) rateRows.push({ member_id: u.memberId, kind: "cost", cents: u.cost, effective_from: effectiveFrom });
    }
    await writeBatches(
      "member_rates",
      `insert into public.member_rates as t (workspace_id, member_id, kind, cents, effective_from)
       select $1, s.member_id, s.kind::public.rate_kind, s.cents, s.effective_from
       from jsonb_to_recordset($2::text::jsonb) as s(member_id uuid, kind text, cents int, effective_from date)
       where ${GUARD}
       on conflict (member_id, kind, effective_from) do update set cents = excluded.cents
       where t.cents is distinct from excluded.cents
       returning id, ${INSERTED}`,
      rateRows,
    );
    await phase("member_rates", "default rates per person");

    result.skippedInvalid += result.skipped.filter((s) => s.table !== "time_entries").length;

    if (opts.reconcile) {
      result.reconciliation = await reconcile({ query: q }, ws, data, result.skipped);
      await phase("reconcile", "Harvest compared with the database");
    }

    await checkSession(opts.dryRun ? "rollback" : "commit");
    result.seconds = (Date.now() - started) / 1000;
    if (opts.dryRun) {
      await q("rollback");
    } else {
      await q(
        `insert into public.audit_log (workspace_id, actor_member_id, action, entity, entity_id, detail)
         values ($1, $2, 'harvest_import', 'workspace', $1, $3::text::jsonb)`,
        [ws, opts.actorMemberId ?? null, JSON.stringify({ ...result, skipped: result.skipped.length, reconciliation: undefined })],
      );
      await q("commit");
    }
    result.seconds = (Date.now() - started) / 1000;
    return result;
  } catch (error) {
    await db.query("rollback").catch(() => {});
    throw error;
  }
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function isData(source: HarvestSource | HarvestData): source is HarvestData {
  return Object.values(source).every((v) => Array.isArray(v));
}
