// The list query and the one-step create with groups (migration 0030): project_list returns each
// project's groups and teams and its client's parent in the same query, and
// create_project_with_client attaches teams and project groups in the same transaction.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type TestDb } from "./harness";

describe("lists and one-step create with groups", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  const team = randomUUID();
  const archivedTeam = randomUUID();
  const group = randomUUID();
  const parent = randomUUID();
  const pia = randomUUID();

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    await db.sql(`
      insert into public.members (id, workspace_id, email, name, role) values ('${pia}', '${ws}', 'pia@a.example.com', 'Pia', 'member');
      insert into public.teams (id, workspace_id, name) values ('${team}', '${ws}', 'SEO');
      insert into public.teams (id, workspace_id, name, archived_at) values ('${archivedTeam}', '${ws}', 'Old', now());
      insert into public.team_members (team_id, member_id, workspace_id) values ('${team}', '${pia}', '${ws}');
      insert into public.project_groups (id, workspace_id, name) values ('${group}', '${ws}', 'Websites');
      insert into public.clients (id, workspace_id, name) values ('${parent}', '${ws}', 'Parent');
      update public.clients set parent_id = '${parent}' where id = '${f.a.clientId}';
      insert into public.project_group_links (project_id, group_id, workspace_id) values ('${f.a.openProjectId}', '${group}', '${ws}');
      insert into public.project_teams (project_id, team_id, workspace_id) values ('${f.a.assignedProjectId}', '${team}', '${ws}');
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const as = <T>(role: Role, fn: (sql: (q: string, p?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
    db.asUser(f.a.users[role], fn);

  it("project_list returns groups, teams and the client's parent", async () => {
    const rows = await as("owner", (sql) =>
      sql(`select id, group_ids, team_ids, client_parent_id from public.project_list($1, '2026-03-03') order by name`, [ws]),
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id as string, r]));
    expect(byId[f.a.openProjectId]).toMatchObject({ group_ids: [group], team_ids: [], client_parent_id: parent });
    expect(byId[f.a.assignedProjectId]).toMatchObject({ group_ids: [], team_ids: [team], client_parent_id: parent });
  });

  const create = (role: Role, extra: Record<string, unknown>) =>
    as(role, async (sql) => {
      const [row] = await sql(`select public.create_project_with_client($1, $2::jsonb) as r`, [
        ws,
        JSON.stringify({ client_id: f.a.clientId, project: { name: "New", type: "hourly" }, ...extra }),
      ]);
      return (row.r as { project_id: string }).project_id;
    });

  it("creates a project with a team and a group in one transaction", async () => {
    const id = await create("manager", { teams: [team], groups: [group] });
    expect(await db.sql(`select team_id from public.project_teams where project_id = $1`, [id])).toEqual([{ team_id: team }]);
    expect(await db.sql(`select group_id from public.project_group_links where project_id = $1`, [id])).toEqual([{ group_id: group }]);
    const people = await db.sql(`select member_id, direct, is_manager from public.project_members where project_id = $1 order by is_manager`, [id]);
    expect(people).toEqual([
      { member_id: pia, direct: false, is_manager: false },
      { member_id: f.a.members.manager, direct: true, is_manager: true },
    ]);
  });

  it("refuses an archived team or another workspace's group and writes nothing", async () => {
    const before = await db.sql(`select count(*)::int as n from public.projects`);
    await expect(create("owner", { teams: [archivedTeam] })).rejects.toThrow(/active team/);
    await expect(create("owner", { groups: [randomUUID()] })).rejects.toThrow(/group/);
    expect(await db.sql(`select count(*)::int as n from public.projects`)).toEqual(before);
  });
});
