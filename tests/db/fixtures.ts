import { randomUUID } from "node:crypto";
import type { TestDb } from "./harness";

export type Role = "owner" | "admin" | "manager" | "member";
export const ROLES: Role[] = ["owner", "admin", "manager", "member"];

export type Fixture = {
  a: {
    workspaceId: string;
    /** auth.users ids, one per role. */
    users: Record<Role, string>;
    /** members ids, one per role. */
    members: Record<Role, string>;
    clientId: string;
    /** open_to_all = true, nobody assigned. */
    openProjectId: string;
    /** member assigned; manager assigned with is_manager = true. */
    assignedProjectId: string;
    /** [billable task, non-billable task] on both projects. */
    taskIds: [string, string];
  };
  b: {
    workspaceId: string;
    userId: string;
    memberId: string;
    clientId: string;
    projectId: string;
    taskId: string;
    entryId: string;
  };
};

/** Inserts two workspaces as the superuser. B has one row in each workspace table. */
export async function seedTwoWorkspaces(db: TestDb): Promise<Fixture> {
  const id = () => randomUUID();
  const roleIds = () =>
    Object.fromEntries(ROLES.map((r) => [r, id()])) as Record<Role, string>;

  const a: Fixture["a"] = {
    workspaceId: id(),
    users: roleIds(),
    members: roleIds(),
    clientId: id(),
    openProjectId: id(),
    assignedProjectId: id(),
    taskIds: [id(), id()],
  };
  const b: Fixture["b"] = {
    workspaceId: id(),
    userId: id(),
    memberId: id(),
    clientId: id(),
    projectId: id(),
    taskId: id(),
    entryId: id(),
  };

  const users = ROLES.map(
    (r) => `('${a.users[r]}', '${r}@a.example.com')`,
  ).join(", ");
  const members = ROLES.map(
    (r) =>
      `('${a.members[r]}', '${a.workspaceId}', '${a.users[r]}', '${r}@a.example.com', 'A ${r}', '${r}')`,
  ).join(", ");
  const [t1, t2] = a.taskIds;

  await db.sql(`
    insert into auth.users (id, email) values ${users}, ('${b.userId}', 'member@b.example.com');

    insert into public.workspaces (id, name, slug) values
      ('${a.workspaceId}', 'Workspace A', 'a'),
      ('${b.workspaceId}', 'Workspace B', 'b');

    insert into public.members (id, workspace_id, user_id, email, name, role) values
      ${members},
      ('${b.memberId}', '${b.workspaceId}', '${b.userId}', 'member@b.example.com', 'B member', 'member');

    insert into public.clients (id, workspace_id, name) values
      ('${a.clientId}', '${a.workspaceId}', 'A client'),
      ('${b.clientId}', '${b.workspaceId}', 'B client');

    insert into public.projects (id, workspace_id, client_id, name, type, open_to_all) values
      ('${a.openProjectId}', '${a.workspaceId}', '${a.clientId}', 'A open', 'hourly', true),
      ('${a.assignedProjectId}', '${a.workspaceId}', '${a.clientId}', 'A assigned', 'retainer', false),
      ('${b.projectId}', '${b.workspaceId}', '${b.clientId}', 'B project', 'retainer', false);

    insert into public.tasks (id, workspace_id, name, billable_default) values
      ('${t1}', '${a.workspaceId}', 'Strategy', true),
      ('${t2}', '${a.workspaceId}', 'Admin', false),
      ('${b.taskId}', '${b.workspaceId}', 'Reporting', true);

    insert into public.project_tasks (project_id, task_id, workspace_id, billable) values
      ('${a.openProjectId}', '${t1}', '${a.workspaceId}', true),
      ('${a.openProjectId}', '${t2}', '${a.workspaceId}', false),
      ('${a.assignedProjectId}', '${t1}', '${a.workspaceId}', true),
      ('${a.assignedProjectId}', '${t2}', '${a.workspaceId}', false),
      ('${b.projectId}', '${b.taskId}', '${b.workspaceId}', true);

    insert into public.project_members (project_id, member_id, workspace_id, is_manager) values
      ('${a.assignedProjectId}', '${a.members.member}', '${a.workspaceId}', false),
      ('${a.assignedProjectId}', '${a.members.manager}', '${a.workspaceId}', true),
      ('${b.projectId}', '${b.memberId}', '${b.workspaceId}', false);

    -- B gets one row in every remaining workspace table.
    insert into public.workspace_domains (workspace_id, domain) values ('${b.workspaceId}', 'b.example.com');
    insert into public.project_rates (project_id, workspace_id, rate_cents) values ('${b.projectId}', '${b.workspaceId}', 10000);
    insert into public.project_member_rates (project_id, member_id, workspace_id, rate_cents)
      values ('${b.projectId}', '${b.memberId}', '${b.workspaceId}', 11000);
    insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values
      ('${b.workspaceId}', '${b.memberId}', 'billable', 9000, '2026-01-01'),
      ('${b.workspaceId}', '${b.memberId}', 'cost', 5000, '2026-01-01');
    insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents)
      values ('${b.workspaceId}', '${b.projectId}', '2026-01-01', 1200, 500000);
    insert into public.time_entries (id, workspace_id, member_id, project_id, task_id, entry_date, minutes, note)
      values ('${b.entryId}', '${b.workspaceId}', '${b.memberId}', '${b.projectId}', '${b.taskId}', '2026-03-02', 60, 'B work');
    insert into public.timers (member_id, workspace_id, project_id, task_id, started_at)
      values ('${b.memberId}', '${b.workspaceId}', '${b.projectId}', '${b.taskId}', now());
    insert into public.month_locks (workspace_id, month, locked_by, locked_at)
      values ('${b.workspaceId}', '2025-12-01', '${b.memberId}', now());
    insert into public.project_billings (workspace_id, project_id, month, amount_cents, note)
      values ('${b.workspaceId}', '${b.projectId}', '2026-03-01', 480000, 'B billed');
    insert into public.audit_log (workspace_id, actor_member_id, action, entity, entity_id, detail)
      values ('${b.workspaceId}', '${b.memberId}', 'probe', 'clients', '${b.clientId}', '{}');
    insert into public.calendar_connections (member_id, workspace_id, refresh_token_ciphertext)
      values ('${b.memberId}', '${b.workspaceId}', 'v1.iv.ct.tag');
    insert into public.calendar_events (member_id, workspace_id, calendar_id, google_event_id, title, starts_at, ends_at)
      values ('${b.memberId}', '${b.workspaceId}', 'primary', 'b-event', 'B meeting', '2026-03-02T15:00:00Z', '2026-03-02T16:00:00Z');
    insert into public.calendar_rules (member_id, workspace_id, match_kind, match_value, project_id, task_id)
      values ('${b.memberId}', '${b.workspaceId}', 'title', 'b meeting', '${b.projectId}', '${b.taskId}');
  `);

  return { a, b };
}

/** Inserts a time entry as the superuser and returns its id. */
export async function insertEntry(
  db: TestDb,
  e: {
    workspaceId: string;
    memberId: string;
    projectId: string;
    taskId: string;
    date: string;
    minutes?: number;
    billable?: boolean | null;
  },
): Promise<string> {
  const rows = await db.sql(
    `insert into public.time_entries
       (workspace_id, member_id, project_id, task_id, entry_date, minutes, billable, note)
     values ($1, $2, $3, $4, $5, $6, $7, 'seed') returning id`,
    [
      e.workspaceId,
      e.memberId,
      e.projectId,
      e.taskId,
      e.date,
      e.minutes ?? 60,
      e.billable ?? null,
    ],
  );
  return rows[0].id as string;
}
