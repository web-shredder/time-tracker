import { randomUUID } from "node:crypto";
import type { TestDb } from "./harness";

// A workspace for the Trends tests, with figures computed by hand. "Today" is Wednesday
// 2026-10-14 in America/Chicago. The range is August to October 2026.
//
// People (weekly capacity; billable and cost rate in cents per hour, from 2026-01-01):
//   Olive  owner    2400  15000 / 6000
//   Ada    admin       0  no rates, no entries
//   Max    manager  2000  12000 / 5000   manages Acme retainer
//   Mia    member   1200  10000 / 4000
// Projects: Acme retainer (600 minutes and $2,000 a month from 2026-07-01), Birch hourly,
// Internal ops (internal, client Example Agency), Time off (time_off, client Example Agency).
// Tasks: Work (billable), Admin (not billable).
//
// Entries: date, person, project, task, minutes, created at (UTC), source.
//  1 Aug 4   Olive  Acme retainer  Work   700  Aug 4 15:00   import
//  2 Aug 10  Mia    Birch hourly   Work   300  Aug 10 15:00             delay 0
//  3 Aug 11  Olive  Internal ops   Admin  120  Aug 11 15:00             delay 0
//  4 Sep 8   Max    Acme retainer  Work   300  Sep 10 15:00             delay 2
//  5 Sep 10  Mia    Birch hourly   Work   600  Sep 20 15:00             delay 10
//  6 Sep 11  Mia    Internal ops   Admin   60  Sep 11 03:00 (Sep 10 in Chicago), counts 0
//  7 Sep 14  Olive  Acme retainer  Admin  200  Sep 14 15:00             delay 0
//  8 Oct 5   Olive  Acme retainer  Work   900  Oct 5 15:00              delay 0
//  9 Oct 6   Max    Internal ops   Admin   60  Oct 9 15:00              delay 3
// 10 Oct 9   Mia    Time off       Admin  240  Oct 9 15:00              delay 0

export const TODAY = "2026-10-14";

export type TrendsFixture = {
  ws: string;
  users: { owner: string; admin: string; manager: string; member: string; outsider: string };
  people: { olive: string; ada: string; max: string; mia: string };
  clients: { acme: string; birch: string; agency: string };
  projects: { acmeRetainer: string; birchHourly: string; ops: string; timeOff: string };
  other: { ws: string; memberId: string };
};

type E = [string, keyof TrendsFixture["people"], keyof TrendsFixture["projects"], "work" | "admin", number, string, "manual" | "import"];

export const TREND_ENTRIES: E[] = [
  ["2026-08-04", "olive", "acmeRetainer", "work", 700, "2026-08-04T15:00:00Z", "import"],
  ["2026-08-10", "mia", "birchHourly", "work", 300, "2026-08-10T15:00:00Z", "manual"],
  ["2026-08-11", "olive", "ops", "admin", 120, "2026-08-11T15:00:00Z", "manual"],
  ["2026-09-08", "max", "acmeRetainer", "work", 300, "2026-09-10T15:00:00Z", "manual"],
  ["2026-09-10", "mia", "birchHourly", "work", 600, "2026-09-20T15:00:00Z", "manual"],
  ["2026-09-11", "mia", "ops", "admin", 60, "2026-09-11T03:00:00Z", "manual"],
  ["2026-09-14", "olive", "acmeRetainer", "admin", 200, "2026-09-14T15:00:00Z", "manual"],
  ["2026-10-05", "olive", "acmeRetainer", "work", 900, "2026-10-05T15:00:00Z", "manual"],
  ["2026-10-06", "max", "ops", "admin", 60, "2026-10-09T15:00:00Z", "manual"],
  ["2026-10-09", "mia", "timeOff", "admin", 240, "2026-10-09T15:00:00Z", "manual"],
];

export async function seedTrends(db: TestDb): Promise<TrendsFixture> {
  const id = () => randomUUID();
  const f: TrendsFixture = {
    ws: id(),
    users: { owner: id(), admin: id(), manager: id(), member: id(), outsider: id() },
    people: { olive: id(), ada: id(), max: id(), mia: id() },
    clients: { acme: id(), birch: id(), agency: id() },
    projects: { acmeRetainer: id(), birchHourly: id(), ops: id(), timeOff: id() },
    other: { ws: id(), memberId: id() },
  };
  const { ws, users: u, people: p, clients: c, projects: pr } = f;
  const work = id();
  const admin = id();
  const projectTasks = Object.values(pr)
    .flatMap((proj) => [`('${proj}', '${work}', '${ws}', true)`, `('${proj}', '${admin}', '${ws}', false)`])
    .join(", ");
  const assignments = Object.values(pr)
    .flatMap((proj) => Object.values(p).map((m) => `('${proj}', '${m}', '${ws}', ${m === p.max && proj === pr.acmeRetainer})`))
    .join(", ");

  await db.sql(`
    insert into auth.users (id, email) values
      ('${u.owner}', 'olive@t.example.com'), ('${u.admin}', 'ada@t.example.com'),
      ('${u.manager}', 'max@t.example.com'), ('${u.member}', 'mia@t.example.com'),
      ('${u.outsider}', 'otto@x.example.com');
    insert into public.workspaces (id, name, slug, timezone, billable_target_pct) values
      ('${ws}', 'Trends', 'trends', 'America/Chicago', 75),
      ('${f.other.ws}', 'Other', 'other-trends', 'America/Chicago', 75);
    insert into public.members (id, workspace_id, user_id, email, name, role, weekly_capacity_minutes) values
      ('${p.olive}', '${ws}', '${u.owner}', 'olive@t.example.com', 'Olive', 'owner', 2400),
      ('${p.ada}', '${ws}', '${u.admin}', 'ada@t.example.com', 'Ada', 'admin', 0),
      ('${p.max}', '${ws}', '${u.manager}', 'max@t.example.com', 'Max', 'manager', 2000),
      ('${p.mia}', '${ws}', '${u.member}', 'mia@t.example.com', 'Mia', 'member', 1200),
      ('${f.other.memberId}', '${f.other.ws}', '${u.outsider}', 'otto@x.example.com', 'Otto', 'owner', 2400);
    insert into public.clients (id, workspace_id, name) values
      ('${c.acme}', '${ws}', 'Acme'), ('${c.birch}', '${ws}', 'Birch'), ('${c.agency}', '${ws}', 'Example Agency');
    insert into public.projects (id, workspace_id, client_id, name, type) values
      ('${pr.acmeRetainer}', '${ws}', '${c.acme}', 'Acme retainer', 'retainer'),
      ('${pr.birchHourly}', '${ws}', '${c.birch}', 'Birch hourly', 'hourly'),
      ('${pr.ops}', '${ws}', '${c.agency}', 'Internal ops', 'internal'),
      ('${pr.timeOff}', '${ws}', '${c.agency}', 'Time off', 'time_off');
    insert into public.tasks (id, workspace_id, name, billable_default) values
      ('${work}', '${ws}', 'Work', true), ('${admin}', '${ws}', 'Admin', false);
    insert into public.project_tasks (project_id, task_id, workspace_id, billable) values ${projectTasks};
    insert into public.project_members (project_id, member_id, workspace_id, is_manager) values ${assignments};
    insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
      ('${ws}', '${p.olive}', 'billable', 15000, '2026-01-01'), ('${ws}', '${p.olive}', 'cost', 6000, '2026-01-01'),
      ('${ws}', '${p.max}', 'billable', 12000, '2026-01-01'), ('${ws}', '${p.max}', 'cost', 5000, '2026-01-01'),
      ('${ws}', '${p.mia}', 'billable', 10000, '2026-01-01'), ('${ws}', '${p.mia}', 'cost', 4000, '2026-01-01');
    insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents, rollover_months) values
      ('${ws}', '${pr.acmeRetainer}', '2026-07-01', 600, 200000, 0);
  `);

  for (const [date, person, project, task, minutes, createdAt, source] of TREND_ENTRIES) {
    await db.sql(
      `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note, created_at, source)
       values ($1, $2, $3, $4, $5, $6, 'Work', $7, $8)`,
      [ws, p[person], pr[project], task === "work" ? work : admin, date, minutes, createdAt, source],
    );
  }
  return f;
}
