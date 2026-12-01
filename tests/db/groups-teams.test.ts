// Teams (migration 0026): policies per role, workspace isolation, the bookkeeping of project
// memberships that come from a team, and the rule that a team never widens what a person reads.
//
// Fixture workspace A has an owner, admin, manager and member (fixtures.ts). This file adds two
// members (Pia and Pax), a second manager (Mo) who manages nothing, and two closed projects
// (X and Y) that nobody is on.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedTwoWorkspaces, type Fixture, type Role } from "./fixtures";
import { makeDb, type Row, type TestDb } from "./harness";

const RLS = /row-level security|permission denied|violates/i;

describe("teams", () => {
  let db: TestDb;
  let f: Fixture;
  let ws: string;
  const pia = { user: randomUUID(), member: randomUUID() };
  const pax = { user: randomUUID(), member: randomUUID() };
  const mo = { user: randomUUID(), member: randomUUID() };
  let projX: string;
  let projY: string;
  let seo: string;
  let web: string;

  beforeEach(async () => {
    db = await makeDb();
    f = await seedTwoWorkspaces(db);
    ws = f.a.workspaceId;
    projX = randomUUID();
    projY = randomUUID();
    seo = randomUUID();
    web = randomUUID();
    await db.sql(`
      insert into auth.users (id, email) values
        ('${pia.user}', 'pia@a.example.com'), ('${pax.user}', 'pax@a.example.com'), ('${mo.user}', 'mo@a.example.com');
      insert into public.members (id, workspace_id, user_id, email, name, role) values
        ('${pia.member}', '${ws}', '${pia.user}', 'pia@a.example.com', 'Pia', 'member'),
        ('${pax.member}', '${ws}', '${pax.user}', 'pax@a.example.com', 'Pax', 'member'),
        ('${mo.member}', '${ws}', '${mo.user}', 'mo@a.example.com', 'Mo', 'manager');
      insert into public.projects (id, workspace_id, client_id, name, type) values
        ('${projX}', '${ws}', '${f.a.clientId}', 'X', 'hourly'),
        ('${projY}', '${ws}', '${f.a.clientId}', 'Y', 'retainer');
      insert into public.project_tasks (project_id, task_id, workspace_id, billable) values
        ('${projX}', '${f.a.taskIds[0]}', '${ws}', true),
        ('${projY}', '${f.a.taskIds[0]}', '${ws}', true);
      insert into public.teams (id, workspace_id, name, color) values
        ('${seo}', '${ws}', 'SEO', 1), ('${web}', '${ws}', 'Web', 2);
    `);
  });

  afterEach(async () => {
    await db.close();
  });

  const as = <T>(role: Role, fn: (sql: (q: string, p?: unknown[]) => Promise<Row[]>) => Promise<T>) =>
    db.asUser(f.a.users[role], fn);

  const addToTeam = (team: string, member: string) =>
    db.sql(`insert into public.team_members (team_id, member_id, workspace_id) values ($1, $2, $3)`, [team, member, ws]);
  const removeFromTeam = (team: string, member: string) =>
    db.sql(`delete from public.team_members where team_id = $1 and member_id = $2`, [team, member]);
  const attach = (project: string, team: string) =>
    db.sql(`insert into public.project_teams (project_id, team_id, workspace_id) values ($1, $2, $3)`, [project, team, ws]);
  const detach = (project: string, team: string) =>
    db.sql(`delete from public.project_teams where project_id = $1 and team_id = $2`, [project, team]);
  const people = async (project: string) =>
    Object.fromEntries(
      (
        await db.sql(`select member_id, direct, is_manager from public.project_members where project_id = $1`, [project])
      ).map((r) => [r.member_id as string, { direct: r.direct, manager: r.is_manager }]),
    );

  describe("policies", () => {
    it("every role reads the workspace's teams; another workspace reads none", async () => {
      for (const role of ["owner", "admin", "manager", "member"] as Role[]) {
        const rows = await as(role, (sql) => sql("select name from public.teams order by name"));
        expect(rows.map((r) => r.name)).toEqual(["SEO", "Web"]);
      }
      const other = await db.asUser(f.b.userId, (sql) => sql("select id from public.teams"));
      expect(other).toEqual([]);
    });

    it("owners and admins create, rename and archive teams; managers and members cannot", async () => {
      for (const role of ["owner", "admin"] as Role[]) {
        await as(role, async (sql) => {
          await sql(`insert into public.teams (workspace_id, name) values ($1, $2)`, [ws, `Content ${role}`]);
          const r = await sql(`update public.teams set name = 'SEO team', archived_at = now() where id = $1 returning id`, [seo]);
          expect(r).toHaveLength(1);
        });
      }
      for (const role of ["manager", "member"] as Role[]) {
        await expect(
          as(role, (sql) => sql(`insert into public.teams (workspace_id, name) values ($1, 'Content')`, [ws])),
        ).rejects.toThrow(RLS);
        const r = await as(role, (sql) => sql(`update public.teams set name = 'X' where id = $1 returning id`, [seo]));
        expect(r).toEqual([]);
      }
    });

    it("owners and admins fill teams; managers and members cannot", async () => {
      await as("admin", (sql) =>
        sql(`insert into public.team_members (team_id, member_id, workspace_id) values ($1, $2, $3)`, [seo, pia.member, ws]),
      );
      for (const role of ["manager", "member"] as Role[]) {
        await expect(
          as(role, (sql) =>
            sql(`insert into public.team_members (team_id, member_id, workspace_id) values ($1, $2, $3)`, [seo, pax.member, ws]),
          ),
        ).rejects.toThrow(RLS);
        const r = await as(role, (sql) => sql(`delete from public.team_members where team_id = $1 returning member_id`, [seo]));
        expect(r).toEqual([]);
      }
    });

    it("a manager attaches and detaches teams only on projects they manage; a member never", async () => {
      await as("manager", async (sql) => {
        await sql(`insert into public.project_teams (project_id, team_id, workspace_id) values ($1, $2, $3)`, [f.a.assignedProjectId, seo, ws]);
        const r = await sql(`delete from public.project_teams where project_id = $1 returning team_id`, [f.a.assignedProjectId]);
        expect(r).toHaveLength(1);
      });
      await expect(
        as("manager", (sql) =>
          sql(`insert into public.project_teams (project_id, team_id, workspace_id) values ($1, $2, $3)`, [projX, seo, ws]),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        as("member", (sql) =>
          sql(`insert into public.project_teams (project_id, team_id, workspace_id) values ($1, $2, $3)`, [projX, seo, ws]),
        ),
      ).rejects.toThrow(RLS);
    });

    it("rows cannot point across workspaces or move to another workspace", async () => {
      await expect(addToTeam(seo, f.b.memberId)).rejects.toThrow();
      await expect(
        db.sql(`insert into public.project_teams (project_id, team_id, workspace_id) values ($1, $2, $3)`, [f.b.projectId, seo, ws]),
      ).rejects.toThrow();
      await expect(db.sql(`update public.teams set workspace_id = $1 where id = $2`, [f.b.workspaceId, seo])).rejects.toThrow(
        /cannot move to another workspace/,
      );
      await addToTeam(seo, pia.member);
      await expect(
        db.sql(`update public.team_members set workspace_id = $1 where team_id = $2`, [f.b.workspaceId, seo]),
      ).rejects.toThrow(/cannot move to another workspace/);
    });

    it("an owner of B cannot read or write A's team rows", async () => {
      await addToTeam(seo, pia.member);
      await attach(projX, seo);
      const rows = await db.asUser(f.b.userId, async (sql) => [
        ...(await sql("select team_id from public.team_members")),
        ...(await sql("select team_id from public.project_teams")),
      ]);
      expect(rows).toEqual([]);
    });
  });

  describe("project memberships from a team", () => {
    it("assigning a team adds each team member as a non-manager from the team; removing the team removes them", async () => {
      await addToTeam(seo, pia.member);
      await addToTeam(seo, mo.member);
      await attach(projX, seo);
      expect(await people(projX)).toEqual({
        [pia.member]: { direct: false, manager: false },
        [mo.member]: { direct: false, manager: false },
      });
      await detach(projX, seo);
      expect(await people(projX)).toEqual({});
    });

    it("a direct membership stays when the team is removed", async () => {
      await db.sql(`insert into public.project_members (project_id, member_id, workspace_id) values ($1, $2, $3)`, [projX, pia.member, ws]);
      await addToTeam(seo, pia.member);
      await attach(projX, seo);
      expect(await people(projX)).toEqual({ [pia.member]: { direct: true, manager: false } });
      await detach(projX, seo);
      expect(await people(projX)).toEqual({ [pia.member]: { direct: true, manager: false } });
    });

    it("a person on two teams keeps access when one team is removed", async () => {
      await addToTeam(seo, pia.member);
      await addToTeam(web, pia.member);
      await attach(projX, seo);
      await attach(projX, web);
      await detach(projX, seo);
      expect(await people(projX)).toEqual({ [pia.member]: { direct: false, manager: false } });
      await detach(projX, web);
      expect(await people(projX)).toEqual({});
    });

    it("a person added to a team later joins its projects; removing them from the team takes them off", async () => {
      await attach(projX, seo);
      await attach(projY, seo);
      await addToTeam(seo, pax.member);
      expect(Object.keys(await people(projX))).toEqual([pax.member]);
      expect(Object.keys(await people(projY))).toEqual([pax.member]);
      await db.sql(`insert into public.project_members (project_id, member_id, workspace_id) values ($1, $2, $3)
        on conflict (project_id, member_id) do update set direct = true`, [projY, pax.member, ws]);
      await removeFromTeam(seo, pax.member);
      expect(await people(projX)).toEqual({});
      expect(await people(projY)).toEqual({ [pax.member]: { direct: true, manager: false } });
    });

    it("removing a person from one team keeps the projects they reach through another team", async () => {
      await attach(projX, seo);
      await attach(projX, web);
      await addToTeam(seo, pia.member);
      await addToTeam(web, pia.member);
      await removeFromTeam(seo, pia.member);
      expect(Object.keys(await people(projX))).toEqual([pia.member]);
    });

    it("an archived team adds nobody, and archiving removes the access it gave", async () => {
      await addToTeam(seo, pia.member);
      await attach(projX, seo);
      await db.sql(`update public.teams set archived_at = now() where id = $1`, [seo]);
      expect(await people(projX)).toEqual({});
      await attach(projY, seo);
      await addToTeam(seo, pax.member);
      expect(await people(projX)).toEqual({});
      expect(await people(projY)).toEqual({});
      await db.sql(`update public.teams set archived_at = null where id = $1`, [seo]);
      expect(Object.keys(await people(projX)).sort()).toEqual([pia.member, pax.member].sort());
    });

    it("deleting a direct row of a person who is also on an attached team keeps them through the team", async () => {
      await db.sql(`insert into public.project_members (project_id, member_id, workspace_id) values ($1, $2, $3)`, [projX, pia.member, ws]);
      await addToTeam(seo, pia.member);
      await attach(projX, seo);
      await as("owner", (sql) => sql(`delete from public.project_members where project_id = $1 and member_id = $2`, [projX, pia.member]));
      expect(await people(projX)).toEqual({ [pia.member]: { direct: false, manager: false } });
    });

    it("a manager who attaches a team to a project they manage adds its people as non-managers", async () => {
      await addToTeam(seo, mo.member);
      await addToTeam(seo, pia.member);
      await as("manager", (sql) =>
        sql(`insert into public.project_teams (project_id, team_id, workspace_id) values ($1, $2, $3)`, [f.a.assignedProjectId, seo, ws]),
      );
      const p = await people(f.a.assignedProjectId);
      expect(p[mo.member]).toEqual({ direct: false, manager: false });
      expect(p[pia.member]).toEqual({ direct: false, manager: false });
      expect(p[f.a.members.manager]).toEqual({ direct: true, manager: true });
    });
  });

  describe("a team never widens access", () => {
    beforeEach(async () => {
      // Pia reaches X through SEO; Pax is on X directly; Z is a project neither is on.
      await addToTeam(seo, pia.member);
      await addToTeam(seo, mo.member);
      await attach(projX, seo);
      await db.sql(`insert into public.project_members (project_id, member_id, workspace_id) values ($1, $2, $3)`, [projX, pax.member, ws]);
      await db.sql(`insert into public.project_rates (project_id, workspace_id, rate_cents) values ($1, $2, 15000)`, [projX, ws]);
      await db.sql(
        `insert into public.retainer_terms (workspace_id, project_id, effective_from, monthly_minutes, monthly_fee_cents) values ($1, $2, '2026-01-01', 600, 100000)`,
        [ws, projY],
      );
      for (const [member, minutes] of [[pia.member, 60], [pax.member, 90], [f.a.members.owner, 30]] as const) {
        await db.sql(
          `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note) values ($1, $2, $3, $4, '2026-03-03', $5, 'x')`,
          [ws, member, projX, f.a.taskIds[0], minutes],
        );
      }
      await db.sql(
        `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note) values ($1, $2, $3, $4, '2026-03-03', 45, 'y')`,
        [ws, f.a.members.owner, projY, f.a.taskIds[0]],
      );
    });

    const view = (user: string, project: string) =>
      db.asUser(user, async (sql) => {
        const listed = (await sql(`select id, assigned, sees_all, month_minutes from public.project_list($1, '2026-03-03')`, [ws]))
          .map((r) => r.id as string);
        const entries = (await sql(`select minutes from public.time_entries where project_id = $1 order by minutes`, [project])).map(
          (r) => r.minutes,
        );
        const rates = await sql(`select rate_cents from public.project_rates`);
        const terms = await sql(`select monthly_fee_cents from public.retainer_terms`);
        const money = await sql(`select entry_id from public.time_entry_money`);
        const [{ log }] = await sql(`select app.can_log_to($1) as log`, [project]);
        return { listedX: listed.includes(projX), listedY: listed.includes(projY), entries, rates, terms, money, log };
      });

    it("a member on a team sees exactly what a directly assigned member sees", async () => {
      const viaTeam = await view(pia.user, projX);
      const direct = await view(pax.user, projX);
      expect(viaTeam).toEqual({ ...direct, entries: [60] });
      expect(direct.entries).toEqual([90]);
      expect(viaTeam).toMatchObject({ listedX: true, listedY: false, rates: [], terms: [], money: [], log: true });
    });

    it("a team member cannot log time to or read projects the team is not on", async () => {
      const onY = await view(pia.user, projY);
      expect(onY).toMatchObject({ listedY: false, entries: [], log: false });
      await expect(
        db.asUser(pia.user, (sql) =>
          sql(
            `insert into public.time_entries (workspace_id, member_id, project_id, task_id, entry_date, minutes, note) values ($1, $2, $3, $4, '2026-03-04', 30, 'n')`,
            [ws, pia.member, projY, f.a.taskIds[0]],
          ),
        ),
      ).rejects.toThrow(RLS);
    });

    it("a manager on a team does not become the project's manager", async () => {
      const r = await db.asUser(mo.user, async (sql) => {
        const [{ manages }] = await sql(`select app.manages_project($1) as manages`, [projX]);
        const updated = await sql(`update public.projects set name = 'X2' where id = $1 returning id`, [projX]);
        const others = await sql(`select minutes from public.time_entries where project_id = $1 and member_id <> $2`, [projX, mo.member]);
        const [{ sees }] = await sql(`select sees_all as sees from public.project_list($1, '2026-03-03') where id = $2`, [ws, projX]);
        return { manages, updated, others, sees };
      });
      expect(r).toEqual({ manages: false, updated: [], others: [], sees: false });
    });
  });

  describe("notices to a team", () => {
    it("adds only team members who manage the project; other team members get nothing", async () => {
      await addToTeam(seo, f.a.members.manager);
      await addToTeam(seo, pia.member);
      await addToTeam(seo, mo.member);
      const [{ id: contract }] = await db.sql(
        `insert into public.project_contracts (workspace_id, project_id, starts_on, ends_on) values ($1, $2, '2026-01-01', '2026-12-31') returning id`,
        [ws, f.a.assignedProjectId],
      );
      const recipients = async () =>
        (await db.sql(`select r::text as id from app.notice_recipients($1) r`, [contract])).map((r) => r.id as string).sort();
      await db.sql(`update public.workspaces set notice_managers = false where id = $1`, [ws]);
      const base = [f.a.members.owner, f.a.members.admin].sort();
      expect(await recipients()).toEqual(base);
      await db.sql(`update public.workspaces set notice_team_id = $1 where id = $2`, [seo, ws]);
      expect(await recipients()).toEqual([...base, f.a.members.manager].sort());
      await db.sql(`update public.teams set archived_at = now() where id = $1`, [seo]);
      expect(await recipients()).toEqual(base);
    });
  });
});
