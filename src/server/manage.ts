"use server";

import type { ManageLookup } from "@/domain/assistant/manage-resolve";
import { context, dbMessage, fail, NO_PERMISSION, type Result } from "./act";
import { loadProjectFees } from "./project-fees";
import { loadGroups } from "./group-data";
import { logoUrl } from "./logos/url";

/**
 * The records the assistant panel resolves a Manage proposal against: every client with the
 * number of projects making it inactive would archive (its active projects) or making it active
 * would restore (the projects archived with it) and its parent, every project with its people,
 * managers and teams, every active person, and the teams and project groups. Read with the
 * person's own session; a member gets an empty lookup.
 */
export async function manageLookup(slug: string): Promise<Result<{ lookup: ManageLookup }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  if (m.role === "member") return { ok: true, lookup: { role: m.role, me: m.memberId, clients: [], projects: [], people: [] } };
  const [clients, projects, people, groups] = await Promise.all([
    db.from("clients").select("id, name, archived_at, logo_path, parent_id").eq("workspace_id", m.workspaceId).order("name"),
    db
      .from("projects")
      .select("id, name, type, client_id, archived_at, project_members(member_id, is_manager), project_teams(team_id)")
      .eq("workspace_id", m.workspaceId),
    db.from("members").select("id, name, email, role, avatar_url").eq("workspace_id", m.workspaceId).is("archived_at", null).order("name"),
    loadGroups(db, m.workspaceId).catch(() => null),
  ]);
  if (clients.error) return fail(dbMessage(clients.error));
  if (projects.error) return fail(dbMessage(projects.error));
  if (people.error) return fail(dbMessage(people.error));
  if (!groups) return fail("The teams and groups could not be read. Try again.");

  type P = {
    id: string;
    name: string;
    type: string;
    client_id: string;
    archived_at: string | null;
    project_members: { member_id: string; is_manager: boolean }[];
    project_teams: { team_id: string }[];
  };
  const list = (projects.data ?? []) as P[];
  const clientRows = (clients.data ?? []) as { id: string; name: string; archived_at: string | null; logo_path: string | null; parent_id: string | null }[];
  const clientName = new Map(clientRows.map((x) => [x.id, x.name]));
  const same = (a: string | null, b: string | null) => a !== null && b !== null && new Date(a).getTime() === new Date(b).getTime();

  return {
    ok: true,
    lookup: {
      role: m.role,
      me: m.memberId,
      clients: clientRows.map((x) => ({
        id: x.id,
        name: x.name,
        archived: x.archived_at !== null,
        logoUrl: logoUrl(x.logo_path),
        activeProjects: list.filter((p) => p.client_id === x.id && p.archived_at === null).length,
        archivedWithClient: list.filter((p) => p.client_id === x.id && same(p.archived_at, x.archived_at)).length,
        parentId: x.parent_id,
      })),
      projects: list.map((p) => ({
        id: p.id,
        name: p.name,
        clientId: p.client_id,
        clientName: clientName.get(p.client_id) ?? "",
        type: p.type,
        archived: p.archived_at !== null,
        peopleIds: (p.project_members ?? []).map((pm) => pm.member_id),
        managerIds: (p.project_members ?? []).filter((pm) => pm.is_manager).map((pm) => pm.member_id),
        teamIds: (p.project_teams ?? []).map((t) => t.team_id),
      })),
      people: ((people.data ?? []) as { id: string; name: string; email: string; role: ManageLookup["role"]; avatar_url: string | null }[]).map((p) => ({
        id: p.id,
        name: p.name || p.email,
        email: p.email,
        role: p.role,
        avatarUrl: p.avatar_url,
      })),
      teams: groups.teams.map((t) => ({ id: t.id, name: t.name, archived: t.archived, memberIds: t.memberIds })),
      projectGroups: groups.projectGroups.map((g) => ({ id: g.id, name: g.name, archived: g.archived, projectIds: g.projectIds })),
    },
  };
}

/** The teams on a project, for a change that adds or removes one. */
export async function projectTeams(slug: string, projectId: string): Promise<Result<{ teamIds: string[] }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const { data, error } = await db.from("project_teams").select("team_id").eq("workspace_id", m.workspaceId).eq("project_id", projectId);
  if (error) return fail(dbMessage(error));
  return { ok: true, teamIds: (data ?? []).map((r) => r.team_id as string) };
}

/** The people on a project with their manager flag and project rate, for a change that adds or removes people. */
export async function projectPeople(slug: string, projectId: string): Promise<Result<{ rows: { memberId: string; isManager: boolean; rateCents: number | null }[] }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const [members, rates] = await Promise.all([
    db.from("project_members").select("member_id, is_manager").eq("workspace_id", m.workspaceId).eq("project_id", projectId),
    db.from("project_member_rates").select("member_id, rate_cents").eq("workspace_id", m.workspaceId).eq("project_id", projectId),
  ]);
  if (members.error) return fail(dbMessage(members.error));
  if (rates.error) return fail(dbMessage(rates.error));
  const rate = new Map((rates.data ?? []).map((r) => [r.member_id as string, r.rate_cents as number]));
  return {
    ok: true,
    rows: (members.data ?? []).map((r) => ({ memberId: r.member_id as string, isManager: r.is_manager as boolean, rateCents: rate.get(r.member_id as string) ?? null })),
  };
}

/** A fixed-fee or hourly project's saved budget fields, for a change that sets only some of them. */
export async function projectBudgetFields(
  slug: string,
  projectId: string,
): Promise<Result<{ budget: { feeCents: number | null; budgetMinutes: number | null; startsOn: string | null; endsOn: string | null }; source: "set" | "estimated" }>> {
  const c = await context(slug, "manager");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const { data, error } = await db
    .from("projects")
    .select("budget_minutes, budget_minutes_source, starts_on, ends_on")
    .eq("workspace_id", m.workspaceId)
    .eq("id", projectId)
    .maybeSingle();
  if (error) return fail(dbMessage(error));
  if (!data) return fail("That project no longer exists.");
  // The fee or cap through project_fees (migration 0051): owner, admin and a managing manager only.
  if (!(m.role === "owner" || m.role === "admin" || m.role === "manager")) return fail(NO_PERMISSION);
  const fees = await loadProjectFees(db, m.workspaceId, [projectId], m).catch(() => null);
  if (!fees) return fail("The project's fee could not be read. Try again.");
  if (!fees.has(projectId)) return fail("Only owners, admins and the project's managers can change its budget.");
  const feeRow = { budget_cents: fees.get(projectId) ?? null };
  return {
    ok: true,
    budget: {
      feeCents: feeRow.budget_cents === null ? null : Number(feeRow.budget_cents),
      budgetMinutes: data.budget_minutes === null ? null : Number(data.budget_minutes),
      startsOn: (data.starts_on as string | null) ?? null,
      endsOn: (data.ends_on as string | null) ?? null,
    },
    source: data.budget_minutes_source === "estimated" ? "estimated" : "set",
  };
}
