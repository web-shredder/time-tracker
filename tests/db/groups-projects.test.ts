// Project groups (migration 0027): policies per role and workspace isolation, and the report
// filters by team and project group checked against hand-computed figures on the report fixture.
// The filters turn a team into its people and a group into its projects and intersect them with
// the filter's own lists (expandGroups), so a filter can only narrow what a person reads.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expandGroups } from "../../src/domain/groups/filter";
import type { EntryFilter } from "../../src/domain/reports/filter";
import type { TimeGroupSql } from "../../src/domain/reports/time";
import { makeDb, type Row, type TestDb } from "./harness";
import { callAs, seedReports, type ReportFixture } from "./reports-fixture";

const RLS = /row-level security|permission denied|violates/i;

describe("project groups", () => {
  let db: TestDb;
  let f: ReportFixture;
  const g = { retainers: randomUUID(), builds: randomUUID(), empty: randomUUID() };
  const t = { delivery: randomUUID(), leads: randomUUID(), empty: randomUUID() };
  let lookup: { teamMembers: Map<string, string[]>; groupProjects: Map<string, string[]> };

  beforeAll(async () => {
    db = await makeDb();
    f = await seedReports(db);
    const { ws, projects: pr, people: p } = f;
    await db.sql(`
      insert into public.project_groups (id, workspace_id, name, color, sort_order) values
        ('${g.retainers}', '${ws}', 'Retainers', 1, 1), ('${g.builds}', '${ws}', 'Builds', 2, 2), ('${g.empty}', '${ws}', 'Empty', 3, 3);
      insert into public.project_group_links (project_id, group_id, workspace_id) values
        ('${pr.acmeRetainer}', '${g.retainers}', '${ws}'), ('${pr.birchRetainer}', '${g.retainers}', '${ws}'),
        ('${pr.acmeSite}', '${g.builds}', '${ws}'), ('${pr.birchLaunch}', '${g.builds}', '${ws}'),
        ('${pr.acmeRetainer}', '${g.builds}', '${ws}');
      insert into public.teams (id, workspace_id, name) values
        ('${t.delivery}', '${ws}', 'Delivery'), ('${t.leads}', '${ws}', 'Leads'), ('${t.empty}', '${ws}', 'Empty');
      insert into public.team_members (team_id, member_id, workspace_id) values
        ('${t.delivery}', '${p.mia}', '${ws}'), ('${t.delivery}', '${p.arlo}', '${ws}'), ('${t.leads}', '${p.olive}', '${ws}');
    `);
    const links = await db.sql(`select group_id, project_id from public.project_group_links`);
    const members = await db.sql(`select team_id, member_id from public.team_members`);
    const collect = (rows: Row[], key: string, value: string) => {
      const out = new Map<string, string[]>();
      for (const r of rows) out.set(r[key] as string, [...(out.get(r[key] as string) ?? []), r[value] as string]);
      return out;
    };
    lookup = { teamMembers: collect(members, "team_id", "member_id"), groupProjects: collect(links, "group_id", "project_id") };
  });

  afterAll(async () => {
    await db.close();
  });

  describe("policies", () => {
    it("every role reads groups and links; another workspace reads none", async () => {
      for (const user of [f.users.owner, f.users.admin, f.users.manager, f.users.member]) {
        const rows = await db.asUser(user, (sql) => sql(`select name from public.project_groups order by sort_order`));
        expect(rows.map((r) => r.name)).toEqual(["Retainers", "Builds", "Empty"]);
      }
      const other = await db.asUser(f.users.outsider, async (sql) => [
        ...(await sql(`select id from public.project_groups`)),
        ...(await sql(`select group_id from public.project_group_links`)),
      ]);
      expect(other).toEqual([]);
    });

    it("owners and admins manage groups; managers and members cannot", async () => {
      for (const user of [f.users.owner, f.users.admin]) {
        await db.asUser(user, async (sql) => {
          const [row] = await sql(`insert into public.project_groups (workspace_id, name) values ($1, $2) returning id`, [f.ws, `New ${user}`]);
          await sql(`update public.project_groups set name = name || '!' where id = $1`, [row.id]);
          await sql(`delete from public.project_groups where id = $1`, [row.id]);
        });
      }
      for (const user of [f.users.manager, f.users.member]) {
        await expect(db.asUser(user, (sql) => sql(`insert into public.project_groups (workspace_id, name) values ($1, 'Nope')`, [f.ws]))).rejects.toThrow(RLS);
        const r = await db.asUser(user, (sql) => sql(`update public.project_groups set name = 'Nope' where id = $1 returning id`, [g.empty]));
        expect(r).toEqual([]);
      }
    });

    it("a manager links groups only on projects they manage; a member never", async () => {
      await db.asUser(f.users.manager, async (sql) => {
        await sql(`insert into public.project_group_links (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.projects.acmeSite, g.empty, f.ws]);
        const r = await sql(`delete from public.project_group_links where project_id = $1 and group_id = $2 returning group_id`, [f.projects.acmeSite, g.empty]);
        expect(r).toHaveLength(1);
      });
      await expect(
        db.asUser(f.users.manager, (sql) =>
          sql(`insert into public.project_group_links (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.projects.birchRetainer, g.empty, f.ws]),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        db.asUser(f.users.member, (sql) =>
          sql(`insert into public.project_group_links (project_id, group_id, workspace_id) values ($1, $2, $3)`, [f.projects.birchRetainer, g.empty, f.ws]),
        ),
      ).rejects.toThrow(RLS);
    });

    it("a link cannot point at another workspace's group or project, and rows cannot move", async () => {
      const [other] = await db.sql(`select id from public.projects where workspace_id = $1`, [f.other.ws]);
      await expect(
        db.sql(`insert into public.project_group_links (project_id, group_id, workspace_id) values ($1, $2, $3)`, [other.id, g.empty, f.ws]),
      ).rejects.toThrow();
      await expect(db.sql(`update public.project_groups set workspace_id = $1 where id = $2`, [f.other.ws, g.empty])).rejects.toThrow(
        /cannot move to another workspace/,
      );
    });
  });

  describe("report filters", () => {
    const range: EntryFilter = { from: "2026-08-01", to: "2026-10-31" };

    const total = async (user: string, filter: EntryFilter) => {
      const narrowed = expandGroups(filter, lookup);
      const rows = await callAs<TimeGroupSql>(db, user, "report_time_groups", {
        p_ws: f.ws,
        p_from: narrowed.from,
        p_to: narrowed.to,
        p_group1: "client",
        p_client_ids: narrowed.clientIds ?? null,
        p_project_ids: narrowed.projectIds ?? null,
        p_task_ids: narrowed.taskIds ?? null,
        p_member_ids: narrowed.memberIds ?? null,
        p_billable: narrowed.billable ?? null,
        p_project_types: narrowed.projectTypes ?? null,
      });
      return rows.reduce((s, r) => s + Number(r.minutes), 0);
    };

    it("filters by project group", async () => {
      // Acme retainer 700 + 300 + 200 + 900 + 300 = 2400; Birch retainer 200 + 60 + 480 + 200 = 940.
      expect(await total(f.users.owner, { ...range, projectGroupIds: [g.retainers] })).toBe(3340);
      // Acme site build 240 + 120 + 60 = 420; Birch launch 600; Acme retainer 2400.
      expect(await total(f.users.owner, { ...range, projectGroupIds: [g.builds] })).toBe(3420);
      // Both groups: every project of either group, each counted once.
      expect(await total(f.users.owner, { ...range, projectGroupIds: [g.retainers, g.builds] })).toBe(3340 + 420 + 600);
    });

    it("filters by team", async () => {
      // Mia: Birch retainer 880, time off 240 (August), Acme site build 120. Arlo: Acme site build 240.
      expect(await total(f.users.owner, { ...range, teamIds: [t.delivery] })).toBe(1480);
      expect(await total(f.users.owner, { ...range, teamIds: [t.delivery], projectGroupIds: [g.retainers] })).toBe(880);
    });

    it("an empty team or group matches nothing", async () => {
      expect(await total(f.users.owner, { ...range, teamIds: [t.empty] })).toBe(0);
      expect(await total(f.users.owner, { ...range, projectGroupIds: [g.empty] })).toBe(0);
    });

    it("intersects with the filter's own people and projects", async () => {
      expect(await total(f.users.owner, { ...range, teamIds: [t.delivery], memberIds: [f.people.olive] })).toBe(0);
      expect(await total(f.users.owner, { ...range, projectGroupIds: [g.retainers], projectIds: [f.projects.birchRetainer] })).toBe(940);
    });

    it("never widens what a person reads", async () => {
      // Mia reads her own entries only, so a filter by Olive's team returns nothing.
      expect(await total(f.users.member, { ...range, teamIds: [t.leads] })).toBe(0);
      expect(await total(f.users.member, { ...range, projectGroupIds: [g.retainers] })).toBe(880);
      // Max reads every entry on Acme retainer (he manages it) and his own 60 on Birch retainer.
      expect(await total(f.users.manager, { ...range, projectGroupIds: [g.retainers] })).toBe(2460);
    });
  });
});
