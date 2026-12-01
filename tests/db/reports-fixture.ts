import { randomUUID } from "node:crypto";
import type { Row, TestDb } from "./harness";

// A workspace built for the report tests, with hand-computable figures. "Today" in these tests
// is Wednesday 2026-10-14. October 2026 has 22 weekdays, 10 of them by the 14th.
//
// People (weekly capacity; billable and cost rate in cents per hour, from 2026-01-01):
//   Olive  owner    2400  15000 / 6000
//   Ada    admin       0  no rates, no entries
//   Max    manager  2000  12000 / 5000, cost 5500 from 2026-08-01 (added after August was closed)
//   Mia    member   1200  10000 / 4000
//   Arlo   member   2400  10000 / 3000, archived 2026-09-15, no account
// Max manages Acme retainer and Acme site build. Everyone is assigned to every project.
//
// Projects:
//   Acme retainer    retainer   600 min / $2,000 from 2026-07-01, 1200 min / $3,000 from 2026-09-15, no rollover
//   Birch retainer   retainer   600 min / $1,500 from 2026-08-10, rollover 2 months
//   Acme site build  hourly     budget 3000 min, ends 2026-12-31
//   Birch launch     fixed_fee  budget 2400 min, 2026-09-01 to 2026-11-30
//   Internal ops     internal   (client Example Agency)
//   Time off         time_off   (client Example Agency)
// Tasks: Work (billable), Admin (not billable). August 2026 is closed.

export type ReportFixture = {
  ws: string;
  users: { owner: string; admin: string; manager: string; member: string; outsider: string };
  people: { olive: string; ada: string; max: string; mia: string; arlo: string };
  clients: { acme: string; birch: string; agency: string };
  projects: {
    acmeRetainer: string;
    birchRetainer: string;
    acmeSite: string;
    birchLaunch: string;
    ops: string;
    timeOff: string;
  };
  tasks: { work: string; admin: string };
  other: { ws: string; memberId: string };
};

export const TODAY = "2026-10-14";

type E = [date: string, person: keyof ReportFixture["people"], project: keyof ReportFixture["projects"], task: "work" | "admin", minutes: number, note?: string];

export const ENTRIES: E[] = [
  ["2026-08-04", "olive", "acmeRetainer", "work", 700],
  ["2026-08-05", "olive", "ops", "admin", 120],
  ["2026-08-06", "arlo", "acmeSite", "work", 240],
  ["2026-08-12", "mia", "birchRetainer", "work", 200],
  ["2026-08-13", "max", "birchRetainer", "work", 60],
  ["2026-08-14", "mia", "timeOff", "admin", 240],
  ["2026-09-08", "max", "acmeRetainer", "work", 300],
  ["2026-09-09", "olive", "acmeRetainer", "admin", 200],
  ["2026-09-10", "mia", "birchRetainer", "work", 480],
  ["2026-09-11", "mia", "acmeSite", "work", 120, "-1 hour, fixed"],
  ["2026-09-15", "olive", "birchLaunch", "work", 600],
  ["2026-09-16", "max", "ops", "admin", 60],
  ["2026-10-05", "olive", "acmeRetainer", "work", 900],
  ["2026-10-06", "max", "acmeRetainer", "work", 300],
  ["2026-10-07", "mia", "birchRetainer", "work", 200],
  ["2026-10-08", "olive", "acmeSite", "work", 60, "=1+1"],
  ["2026-10-09", "max", "timeOff", "admin", 400],
  ["2026-11-06", "mia", "timeOff", "admin", 240],
];

export async function seedReports(db: TestDb): Promise<ReportFixture> {
  const id = () => randomUUID();
  const f: ReportFixture = {
    ws: id(),
    users: { owner: id(), admin: id(), manager: id(), member: id(), outsider: id() },
    people: { olive: id(), ada: id(), max: id(), mia: id(), arlo: id() },
    clients: { acme: id(), birch: id(), agency: id() },
    projects: { acmeRetainer: id(), birchRetainer: id(), acmeSite: id(), birchLaunch: id(), ops: id(), timeOff: id() },
    tasks: { work: id(), admin: id() },
    other: { ws: id(), memberId: id() },
  };
  const { ws, users: u, people: p, clients: c, projects: pr, tasks: t } = f;

  const projectRows = Object.values(pr);
  const projectTasks = projectRows
    .flatMap((proj) => [`('${proj}', '${t.work}', '${ws}', true)`, `('${proj}', '${t.admin}', '${ws}', false)`])
    .join(", ");
  const assignments = projectRows
    .flatMap((proj) =>
      Object.values(p).map((m) => {
        const manager = m === p.max && (proj === pr.acmeRetainer || proj === pr.acmeSite);
        return `('${proj}', '${m}', '${ws}', ${manager})`;
      }),
    )
    .join(", ");

  await db.sql(`
    insert into auth.users (id, email) values
      ('${u.owner}', 'olive@r.example.com'), ('${u.admin}', 'ada@r.example.com'),
      ('${u.manager}', 'max@r.example.com'), ('${u.member}', 'mia@r.example.com'),
      ('${u.outsider}', 'otto@x.example.com');

    insert into public.workspaces (id, name, slug, timezone, billable_target_pct) values
      ('${ws}', 'Reports', 'reports', 'America/Chicago', 75),
      ('${f.other.ws}', 'Other', 'other', 'America/Chicago', 75);

    insert into public.members (id, workspace_id, user_id, email, name, role, weekly_capacity_minutes) values
      ('${p.olive}', '${ws}', '${u.owner}', 'olive@r.example.com', 'Olive', 'owner', 2400),
      ('${p.ada}', '${ws}', '${u.admin}', 'ada@r.example.com', 'Ada', 'admin', 0),
      ('${p.max}', '${ws}', '${u.manager}', 'max@r.example.com', 'Max', 'manager', 2000),
      ('${p.mia}', '${ws}', '${u.member}', 'mia@r.example.com', 'Mia', 'member', 1200),
      ('${p.arlo}', '${ws}', null, 'arlo@r.example.com', 'Arlo', 'member', 2400),
      ('${f.other.memberId}', '${f.other.ws}', '${u.outsider}', 'otto@x.example.com', 'Otto', 'owner', 2400);

    insert into public.clients (id, workspace_id, name) values
      ('${c.acme}', '${ws}', 'Acme'), ('${c.birch}', '${ws}', 'Birch'), ('${c.agency}', '${ws}', 'Example Agency');

    insert into public.projects (id, workspace_id, client_id, name, type, budget_minutes, starts_on, ends_on) values
      ('${pr.acmeRetainer}', '${ws}', '${c.acme}', 'Acme retainer', 'retainer', null, null, null),
      ('${pr.birchRetainer}', '${ws}', '${c.birch}', 'Birch retainer', 'retainer', null, null, null),
      ('${pr.acmeSite}', '${ws}', '${c.acme}', 'Acme site build', 'hourly', 3000, null, '2026-12-31'),
      ('${pr.birchLaunch}', '${ws}', '${c.birch}', 'Birch launch', 'fixed_fee', 2400, '2026-09-01', '2026-11-30'),
      ('${pr.ops}', '${ws}', '${c.agency}', 'Internal ops', 'internal', null, null, null),
      ('${pr.timeOff}', '${ws}', '${c.agency}', 'Time off', 'time_off', null, null, null);

    insert into public.tasks (id, workspace_id, name, billable_default) values
      ('${t.work}', '${ws}', 'Work', true), ('${t.admin}', '${ws}', 'Admin', false);
    insert into public.project_tasks (project_id, task_id, workspace_id, billable) values ${projectTasks};
    insert into public.project_members (project_id, member_id, workspace_id, is_manager) values ${assignments};

    insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
      ('${ws}', '${p.olive}', 'billable', 15000, '2026-01-01'), ('${ws}', '${p.olive}', 'cost', 6000, '2026-01-01'),
      ('${ws}', '${p.max}', 'billable', 12000, '2026-01-01'), ('${ws}', '${p.max}', 'cost', 5000, '2026-01-01'),
      ('${ws}', '${p.mia}', 'billable', 10000, '2026-01-01'), ('${ws}', '${p.mia}', 'cost', 4000, '2026-01-01'),
      ('${ws}', '${p.arlo}', 'billable', 10000, '2026-01-01'), ('${ws}', '${p.arlo}', 'cost', 3000, '2026-01-01');

    insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents, rollover_months) values
      ('${ws}', '${pr.acmeRetainer}', '2026-07-01', 600, 200000, 0),
      ('${ws}', '${pr.acmeRetainer}', '2026-09-15', 1200, 300000, 0),
      ('${ws}', '${pr.birchRetainer}', '2026-08-10', 600, 150000, 2);
  `);

  for (const [date, person, project, task, minutes, note] of ENTRIES) {
    await db.sql(
      `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [ws, p[person], pr[project], t[task], date, minutes, note ?? "Work"],
    );
  }

  // Close August, then raise Max's cost from August: only his September and October entries change.
  // Then archive Arlo, and give the other workspace one entry.
  const otherClient = id();
  const otherProject = id();
  const otherTask = id();
  await db.sql(`
    insert into public.month_locks (workspace_id, month, locked_by) values ('${ws}', '2026-08-01', '${p.olive}');
    insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from)
      values ('${ws}', '${p.max}', 'cost', 5500, '2026-08-01');
    update public.members set archived_at = '2026-09-15 12:00:00-05' where id = '${p.arlo}';

    insert into public.clients (id, workspace_id, name) values ('${otherClient}', '${f.other.ws}', 'Other client');
    insert into public.projects (id, workspace_id, client_id, name, type, budget_minutes, ends_on)
      values ('${otherProject}', '${f.other.ws}', '${otherClient}', 'Other retainer', 'retainer', 600, '2026-12-31');
    insert into public.tasks (id, workspace_id, name) values ('${otherTask}', '${f.other.ws}', 'Work');
    insert into public.project_tasks (project_id, task_id, workspace_id, billable)
      values ('${otherProject}', '${otherTask}', '${f.other.ws}', true);
    insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
      ('${f.other.ws}', '${f.other.memberId}', 'billable', 20000, '2026-01-01'),
      ('${f.other.ws}', '${f.other.memberId}', 'cost', 9000, '2026-01-01');
    insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents)
      values ('${f.other.ws}', '${otherProject}', '2026-01-01', 600, 100000);
    insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
      values ('${f.other.ws}', '${f.other.memberId}', '${otherProject}', '${otherTask}', '2026-10-05', 60, 'Other');
  `);

  return f;
}

/**
 * Calls a public report function as a user and returns its rows the way PostgREST does: as
 * JSON, so dates are "YYYY-MM-DD" strings and bigints are numbers, in the function's order.
 */
export async function callAs<T = Row>(db: TestDb, userId: string, fn: string, args: Record<string, unknown>): Promise<T[]> {
  const names = Object.keys(args);
  const params = names.map((n) => {
    const v = args[n];
    return Array.isArray(v) ? `{${v.join(",")}}` : v;
  });
  const list = names.map((n, i) => `${n} => $${i + 1}`).join(", ");
  return db.asUser(userId, async (sql) => {
    const rows = await sql(
      `select coalesce(jsonb_agg(to_jsonb(r) - 'ordinality' order by r.ordinality), '[]'::jsonb) as rows
       from public.${fn}(${list}) with ordinality r`,
      params,
    );
    return rows[0].rows as T[];
  });
}
