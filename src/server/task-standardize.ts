// Moves a workspace onto the standard task list, and back.
//
// standardizeTasks, in one transaction on one session connection:
//   1. records the workspace's tasks, project task links and running timers (app.task_standardization_*);
//   2. creates the standard tasks (or reuses ones already marked standard with the same name);
//   3. points each entry at the standard task the plan resolves for it, keeping the old task in
//      original_task_id (set once), and does the same for running timers;
//   4. makes every active project's task list the standard list for its kind, each link billable
//      as the standard task's default;
//   5. archives the old tasks and sets merged_into to the standard task that took most of their time;
//   6. writes an audit_log row with the counts.
// Entries keep their billable flag and stored rates: the transaction sets app.task_remap = 'on',
// which the entry triggers read (migration 0021) to allow the task change in a closed month, keep
// updated_at and skip the rate snapshot. Entry count, minutes, billable minutes and the money and
// cost rows are compared before and after; any difference rolls everything back.
//
// revertStandardization undoes every run not yet reverted, newest first: task_id from
// original_task_id, the recorded links, tasks and timers, and each run's standard tasks deleted
// (archived when something still uses them).
//
// The caller passes a connection that bypasses row-level security (the CLI script's session).
import type { ImportDb } from "./harvest/import";
import { checkPlan, resolveEntry, type Plan } from "@/domain/tasks/plan";
import { kindOfProjectType, standardSortOrder, STANDARD_TASKS, type TaskKind } from "@/domain/tasks/standard";

export type Aggregates = {
  entries: number;
  minutes: number;
  billableMinutes: number;
  moneyRows: number;
  costRows: number;
  /** md5 over every entry's fields other than its task, and over the money and cost rows. Not printed. */
  entriesDigest: string;
  moneyDigest: string;
  costDigest: string;
};

export type StandardizeResult = {
  dryRun: boolean;
  runId: string;
  before: Aggregates;
  after: Aggregates;
  standardCreated: number;
  standardReused: number;
  entriesRemapped: number;
  minutesRemapped: number;
  /** Minutes moved by a keyword rule to a task other than the old task's default. */
  minutesByRule: number;
  timersRemapped: number;
  projectsRelinked: number;
  tasksArchived: number;
  /** Minutes per standard task name after the run. */
  minutesByTask: Record<string, number>;
};

export type RevertResult = {
  dryRun: boolean;
  /** The reverted runs, newest first, comma separated. */
  runId: string;
  before: Aggregates;
  after: Aggregates;
  entriesRestored: number;
  linksRestored: number;
  tasksRestored: number;
  standardDeleted: number;
  standardArchived: number;
};

type Log = (line: string) => void;

const BATCH = 5000;

export async function readAggregates(db: ImportDb, ws: string): Promise<Aggregates> {
  const [row] = await db.query(
    `select
       (select count(*)::int from public.time_entries where workspace_id = $1) as entries,
       (select coalesce(sum(minutes), 0)::bigint::text from public.time_entries where workspace_id = $1) as minutes,
       (select coalesce(sum(minutes) filter (where billable), 0)::bigint::text from public.time_entries where workspace_id = $1) as billable,
       (select count(*)::int from public.time_entry_money where workspace_id = $1) as money_rows,
       (select count(*)::int from public.time_entry_costs where workspace_id = $1) as cost_rows,
       (select md5(coalesce(string_agg(concat_ws('|', id, member_id, project_id, entry_date, minutes, note, starts_at,
                 ends_at, billable, source, harvest_id, updated_at), ',' order by id), ''))
          from public.time_entries where workspace_id = $1) as entries_digest,
       (select md5(coalesce(string_agg(entry_id || ':' || billable_rate_cents, ',' order by entry_id), ''))
          from public.time_entry_money where workspace_id = $1) as money_digest,
       (select md5(coalesce(string_agg(entry_id || ':' || cost_rate_cents, ',' order by entry_id), ''))
          from public.time_entry_costs where workspace_id = $1) as cost_digest`,
    [ws],
  );
  return {
    entries: Number(row.entries),
    minutes: Number(row.minutes),
    billableMinutes: Number(row.billable),
    moneyRows: Number(row.money_rows),
    costRows: Number(row.cost_rows),
    entriesDigest: String(row.entries_digest),
    moneyDigest: String(row.money_digest),
    costDigest: String(row.cost_digest),
  };
}

/** The differences between two aggregates, as sentences; empty when they match. */
export function compareAggregates(before: Aggregates, after: Aggregates): string[] {
  const out: string[] = [];
  const keys: (keyof Aggregates)[] = ["entries", "minutes", "billableMinutes", "moneyRows", "costRows"];
  for (const k of keys) if (before[k] !== after[k]) out.push(`${k} changed from ${before[k]} to ${after[k]}.`);
  if (before.entriesDigest !== after.entriesDigest) out.push("An entry field other than its task changed.");
  if (before.moneyDigest !== after.moneyDigest) out.push("A stored billable rate changed.");
  if (before.costDigest !== after.costDigest) out.push("A stored cost rate changed.");
  return out;
}

async function begin(db: ImportDb) {
  await db.query("begin");
  await db.query("select set_config('app.task_remap', 'on', true)");
  // Hold off other writers (people logging time) until this transaction ends; reads continue.
  await db.query(
    "lock table public.time_entries, public.project_tasks, public.tasks, public.timers in share row exclusive mode",
  );
}

async function finish(db: ImportDb, ws: string, before: Aggregates, dryRun: boolean): Promise<Aggregates> {
  const after = await readAggregates(db, ws);
  const diff = compareAggregates(before, after);
  if (diff.length) throw new Error(`Nothing was changed, because the check failed: ${diff.join(" ")}`);
  await db.query(dryRun ? "rollback" : "commit");
  return after;
}

async function inTransaction<T>(db: ImportDb, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    await db.query("rollback").catch(() => {});
    throw error;
  }
}

export async function standardizeTasks(
  db: ImportDb,
  opts: { workspaceId: string; plan: Plan; dryRun: boolean; actorMemberId?: string | null; log?: Log },
): Promise<StandardizeResult> {
  const ws = opts.workspaceId;
  const plan = opts.plan;
  const log = opts.log ?? (() => {});
  const problems = checkPlan(plan);
  if (problems.length) throw new Error(`The plan has problems:\n${problems.join("\n")}`);
  const standard = plan.standard ?? STANDARD_TASKS;

  return inTransaction(db, async () => {
    await begin(db);
    const before = await readAggregates(db, ws);

    // A workspace may run it again, for tasks added since (such as a re-seeded sample workspace):
    // the standard tasks are reused, and --revert undoes every run that is not reverted.

    // Old tasks with entries must all be in the plan.
    const used = await db.query(
      `select t.name, count(e.id)::int as n from public.tasks t
       join public.time_entries e on e.task_id = t.id
       where t.workspace_id = $1 and not t.is_standard group by t.name`,
      [ws],
    );
    const missing = used.filter((r) => !plan.tasks[r.name as string]).map((r) => `${r.name} (${r.n} entries)`);
    if (missing.length) throw new Error(`The plan does not map these tasks: ${missing.join(", ")}`);

    // 1. Record the state before the run.
    const [run] = await db.query(
      "insert into app.task_standardization_runs (workspace_id) values ($1) returning id",
      [ws],
    );
    const runId = run.id as string;
    await db.query(
      `insert into app.task_standardization_links (run_id, project_id, task_id, billable, created_at)
       select $2, project_id, task_id, billable, created_at from public.project_tasks where workspace_id = $1`,
      [ws, runId],
    );
    await db.query(
      `insert into app.task_standardization_tasks (run_id, task_id, created_by_run, archived_at, merged_into, is_standard)
       select $2, id, false, archived_at, merged_into, is_standard from public.tasks where workspace_id = $1`,
      [ws, runId],
    );
    await db.query(
      `insert into app.task_standardization_timers (run_id, member_id, task_id)
       select $2, member_id, task_id from public.timers where workspace_id = $1`,
      [ws, runId],
    );

    // 2. The standard tasks.
    const existing = await db.query(
      "select id, name from public.tasks where workspace_id = $1 and is_standard and archived_at is null",
      [ws],
    );
    const idByKey = new Map<string, string>();
    let created = 0;
    for (const t of standard) {
      const found = existing.find((r) => r.name === t.name);
      if (found) {
        idByKey.set(t.key, found.id as string);
        continue;
      }
      // The task points at its group record (migration 0029); every workspace has the standard
      // groups, and the database copies the group's name into tasks.task_group.
      const [row] = await db.query(
        `insert into public.tasks
           (workspace_id, name, description, group_id, sort_order, billable_default, add_to_new_projects, is_standard)
         select $1, $2, $3, g.id, $5, $6, false, true
         from public.task_groups g where g.workspace_id = $1 and g.name = $4
         returning id`,
        [ws, t.name, t.description, t.group, standardSortOrder(t), t.billable],
      );
      if (!row) throw new Error(`The workspace has no task group named ${t.group}.`);
      idByKey.set(t.key, row.id as string);
      await db.query(
        `insert into app.task_standardization_tasks (run_id, task_id, created_by_run, archived_at, merged_into, is_standard)
         values ($1, $2, true, null, null, true)`,
        [runId, row.id],
      );
      created++;
    }
    const standardIds = new Set(idByKey.values());
    log(`Standard tasks: ${created} created, ${standard.length - created} already there.`);

    // 3. Entries and timers.
    const entries = await db.query(
      `select e.id, e.task_id, e.minutes, e.note, t.name as task_name, p.type::text as project_type, p.name as project_name
       from public.time_entries e
       join public.tasks t on t.id = e.task_id
       join public.projects p on p.id = e.project_id
       where e.workspace_id = $1
       -- A fixed order, so a tie in minutes for merged_into goes to the task used most recently.
       order by e.entry_date desc, e.id`,
      [ws],
    );
    const ids: string[] = [];
    const targets: string[] = [];
    let minutesRemapped = 0;
    let minutesByRule = 0;
    // Minutes each old task gave to each standard task, to choose merged_into.
    const flows = new Map<string, Map<string, number>>();
    for (const e of entries) {
      if (standardIds.has(e.task_id as string)) continue;
      const kind = kindOfProjectType(e.project_type as string);
      const r = resolveEntry(plan, {
        taskName: e.task_name as string,
        kind,
        projectName: e.project_name as string,
        note: (e.note as string) ?? "",
      });
      const target = idByKey.get(r.key);
      if (!target) throw new Error(`The plan names "${r.key}", which is not in the standard list.`);
      const minutes = Number(e.minutes);
      const flow = flows.get(e.task_id as string) ?? new Map<string, number>();
      flow.set(target, (flow.get(target) ?? 0) + minutes);
      flows.set(e.task_id as string, flow);
      ids.push(e.id as string);
      targets.push(target);
      minutesRemapped += minutes;
      const planned = plan.tasks[e.task_name as string]?.[kind];
      if (r.via.startsWith("rule:") && r.key !== planned) minutesByRule += minutes;
    }
    for (let i = 0; i < ids.length; i += BATCH) {
      await db.query(
        `update public.time_entries e
         set original_task_id = coalesce(e.original_task_id, e.task_id), task_id = s.task_id
         from jsonb_to_recordset($2::text::jsonb) as s(id uuid, task_id uuid)
         where e.workspace_id = $1 and e.id = s.id`,
        [ws, JSON.stringify(ids.slice(i, i + BATCH).map((id, j) => ({ id, task_id: targets[i + j] })))],
      );
    }
    log(`Entries: ${ids.length} moved to a standard task.`);

    const timers = await db.query(
      `select x.member_id, x.task_id, x.note, t.name as task_name, p.type::text as project_type, p.name as project_name
       from public.timers x join public.tasks t on t.id = x.task_id join public.projects p on p.id = x.project_id
       where x.workspace_id = $1`,
      [ws],
    );
    let timersRemapped = 0;
    for (const x of timers) {
      if (standardIds.has(x.task_id as string)) continue;
      const r = resolveEntry(plan, {
        taskName: x.task_name as string,
        kind: kindOfProjectType(x.project_type as string),
        projectName: x.project_name as string,
        note: (x.note as string) ?? "",
      });
      await db.query("update public.timers set task_id = $3 where workspace_id = $1 and member_id = $2", [
        ws,
        x.member_id,
        idByKey.get(r.key),
      ]);
      timersRemapped++;
    }

    // 4. Project task lists.
    const [relinked] = await db.query("select app.apply_standard_tasks_core($1, null, true) as n", [ws]);
    log(`Projects whose task list changed: ${relinked.n}.`);

    // 5. Archive the old tasks; merged_into is the standard task that took most of their minutes,
    //    or the plan's target for an old task without entries.
    const old = await db.query(
      "select id, name from public.tasks where workspace_id = $1 and not is_standard",
      [ws],
    );
    let archived = 0;
    for (const t of old) {
      const flow = flows.get(t.id as string);
      let into: string | undefined;
      if (flow) into = [...flow.entries()].sort((a, b) => b[1] - a[1])[0][0];
      else {
        const p = plan.tasks[t.name as string];
        const key = p ? (p.client ?? p.internal ?? p.time_off) : undefined;
        into = key ? idByKey.get(key) : undefined;
      }
      const res = await db.query(
        `update public.tasks set archived_at = coalesce(archived_at, now()), merged_into = $3
         where workspace_id = $1 and id = $2 returning id`,
        [ws, t.id, into ?? null],
      );
      archived += res.length;
    }

    // 6. Audit.
    const minutesByTask: Record<string, number> = {};
    for (const r of await db.query(
      `select t.name, coalesce(sum(e.minutes), 0)::int as minutes from public.tasks t
       left join public.time_entries e on e.task_id = t.id
       where t.workspace_id = $1 and t.is_standard group by t.name`,
      [ws],
    ))
      minutesByTask[r.name as string] = Number(r.minutes);
    const detail = {
      run_id: runId,
      standard_created: created,
      entries_remapped: ids.length,
      minutes_remapped: minutesRemapped,
      minutes_by_rule: minutesByRule,
      timers_remapped: timersRemapped,
      projects_relinked: Number(relinked.n),
      tasks_archived: archived,
    };
    await db.query("update app.task_standardization_runs set detail = $2::text::jsonb where id = $1", [runId, JSON.stringify(detail)]);
    await db.query(
      `insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
       values ($1, $2, 'tasks_standardized', 'tasks', $3::text::jsonb)`,
      [ws, opts.actorMemberId ?? null, JSON.stringify(detail)],
    );

    const after = await finish(db, ws, before, opts.dryRun);
    return {
      dryRun: opts.dryRun,
      runId,
      before,
      after,
      standardCreated: created,
      standardReused: standard.length - created,
      entriesRemapped: ids.length,
      minutesRemapped,
      minutesByRule,
      timersRemapped,
      projectsRelinked: Number(relinked.n),
      tasksArchived: archived,
      minutesByTask,
    };
  });
}

export async function revertStandardization(
  db: ImportDb,
  opts: { workspaceId: string; dryRun: boolean; actorMemberId?: string | null; log?: Log },
): Promise<RevertResult> {
  const ws = opts.workspaceId;
  const log = opts.log ?? (() => {});
  return inTransaction(db, async () => {
    await begin(db);
    const before = await readAggregates(db, ws);
    const runs = await db.query(
      `select id, created_at from app.task_standardization_runs
       where workspace_id = $1 and reverted_at is null order by created_at desc`,
      [ws],
    );
    if (!runs.length) throw new Error("This workspace has no standardization to revert.");

    const restored = await db.query(
      `update public.time_entries set task_id = original_task_id, original_task_id = null
       where workspace_id = $1 and original_task_id is not null returning id`,
      [ws],
    );
    log(`Entries: ${restored.length} back on their original task.`);

    // Each open run, newest first, so the oldest run's records decide the final state.
    const totals = { links: 0, tasks: 0, kept: 0, deleted: 0 };
    for (const run of runs) {
      const runId = run.id as string;
      await db.query(
        `update public.timers x set task_id = s.task_id
         from app.task_standardization_timers s
         join app.task_standardization_tasks c on c.run_id = s.run_id and c.created_by_run
         where s.run_id = $2 and x.workspace_id = $1 and x.member_id = s.member_id and x.task_id = c.task_id`,
        [ws, runId],
      );

      // Projects that existed at the run get their recorded links back; newer projects keep theirs.
      await db.query(
        `delete from public.project_tasks pt using public.projects p
         where pt.workspace_id = $1 and p.id = pt.project_id and p.created_at <= $2`,
        [ws, run.created_at],
      );
      const links = await db.query(
        `insert into public.project_tasks (project_id, task_id, workspace_id, billable, created_at)
         select s.project_id, s.task_id, $1, s.billable, s.created_at from app.task_standardization_links s
         join public.projects p on p.id = s.project_id
         join public.tasks t on t.id = s.task_id
         where s.run_id = $2
         on conflict (project_id, task_id) do update set billable = excluded.billable, created_at = excluded.created_at
         returning project_id`,
        [ws, runId],
      );

      const tasks = await db.query(
        `update public.tasks t set archived_at = s.archived_at, merged_into = s.merged_into, is_standard = s.is_standard
         from app.task_standardization_tasks s
         where s.run_id = $2 and not s.created_by_run and t.workspace_id = $1 and t.id = s.task_id
         returning t.id`,
        [ws, runId],
      );

      // The run's own standard tasks: deleted, or archived when an entry or timer still uses them.
      const inUse = `exists (select 1 from public.time_entries e where e.task_id = t.id or e.original_task_id = t.id)
                     or exists (select 1 from public.timers x where x.task_id = t.id)`;
      const kept = await db.query(
        `update public.tasks t set archived_at = coalesce(t.archived_at, now())
         from app.task_standardization_tasks s
         where s.run_id = $2 and s.created_by_run and t.workspace_id = $1 and t.id = s.task_id and (${inUse})
         returning t.id`,
        [ws, runId],
      );
      await db.query(
        `update public.tasks t set merged_into = null
         where t.workspace_id = $1 and t.merged_into in (
           select s.task_id from app.task_standardization_tasks s where s.run_id = $2 and s.created_by_run)`,
        [ws, runId],
      );
      const deleted = await db.query(
        `delete from public.tasks t using app.task_standardization_tasks s
         where s.run_id = $2 and s.created_by_run and t.workspace_id = $1 and t.id = s.task_id and not (${inUse})
         returning t.id`,
        [ws, runId],
      );
      await db.query("update app.task_standardization_runs set reverted_at = now() where id = $1", [runId]);
      totals.links = links.length;
      totals.tasks += tasks.length;
      totals.kept += kept.length;
      totals.deleted += deleted.length;
    }

    const runId = runs.map((r) => r.id as string).join(", ");
    const detail = {
      run_ids: runs.map((r) => r.id),
      entries_restored: restored.length,
      links_restored: totals.links,
      tasks_restored: totals.tasks,
      standard_deleted: totals.deleted,
      standard_archived: totals.kept,
    };
    await db.query(
      `insert into public.audit_log (workspace_id, actor_member_id, action, entity, detail)
       values ($1, $2, 'tasks_standardization_reverted', 'tasks', $3::text::jsonb)`,
      [ws, opts.actorMemberId ?? null, JSON.stringify(detail)],
    );

    const after = await finish(db, ws, before, opts.dryRun);
    return {
      dryRun: opts.dryRun,
      runId,
      before,
      after,
      entriesRestored: restored.length,
      linksRestored: totals.links,
      tasksRestored: totals.tasks,
      standardDeleted: totals.deleted,
      standardArchived: totals.kept,
    };
  });
}

export type { TaskKind };
