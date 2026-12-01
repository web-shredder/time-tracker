"use server";

import { atLeast, context, type Result } from "./act";
import { logoUrl } from "./logos/url";
import { REPORT_PAGES } from "@/domain/search";

// The command menu's search. One action reads clients, projects, people, tasks, teams and project
// groups with the caller's own session, so row-level security decides what comes back, and then
// keeps only what the caller's role uses: a member gets the projects they can log to, the project
// groups and the reports; clients, people, tasks and teams are for owners, admins and managers,
// whose screens list them. A project group opens the Projects screen filtered by it; a team opens
// the Team screen's Teams tab on that team.

export type SearchHit = {
  kind: "client" | "project" | "person" | "task" | "team" | "group" | "report";
  id: string;
  label: string;
  /** The client of a project, the email of a person, the group of a task. */
  detail?: string;
  href: string;
  logoUrl?: string | null;
  avatarUrl?: string | null;
  archived?: boolean;
  /** A team's or project group's color, 1 to 10. */
  color?: number;
};

type GroupRow = { id: string; name: string; color: number; archived_at: string | null };

function groupHits(base: string, teams: GroupRow[], groups: GroupRow[], teamSizes: Map<string, number>, groupSizes: Map<string, number>): SearchHit[] {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    ...teams.map((t) => ({
      kind: "team" as const,
      id: t.id,
      label: t.name,
      detail: plural(teamSizes.get(t.id) ?? 0, "person", "people"),
      href: `${base}/team?tab=teams&team=${t.id}`,
      color: Number(t.color),
      archived: t.archived_at !== null,
    })),
    ...groups.map((g) => ({
      kind: "group" as const,
      id: g.id,
      label: g.name,
      detail: plural(groupSizes.get(g.id) ?? 0, "project", "projects"),
      href: `${base}/projects?pgroup=${g.id}`,
      color: Number(g.color),
      archived: g.archived_at !== null,
    })),
  ];
}

const sizes = (rows: Record<string, unknown>[] | null, key: string) => {
  const out = new Map<string, number>();
  for (const r of rows ?? []) out.set(r[key] as string, (out.get(r[key] as string) ?? 0) + 1);
  return out;
};

const LIMIT = 8;

/** Escapes % and _ for an ilike pattern. */
function like(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function searchWorkspace(slug: string, query: string): Promise<Result<{ hits: SearchHit[] }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const text = typeof query === "string" ? query.trim().replace(/\s+/g, " ").slice(0, 80) : "";
  if (!text) return { ok: true, hits: [] };
  // The longest word narrows the database read; every word is matched in the browser (matchWords).
  const word = text.split(" ").sort((a, b) => b.length - a.length)[0];
  const manager = atLeast(m.role, "manager");
  const base = `/w/${slug}`;

  const empty = Promise.resolve({ data: [], error: null });
  const [clients, projects, byClient, people, tasks, mine, teams, teamMembers, groups, links] = await Promise.all([
    manager
      ? db.from("clients").select("id, name, logo_path, archived_at").eq("workspace_id", m.workspaceId).ilike("name", like(word)).limit(40)
      : Promise.resolve({ data: [], error: null }),
    db
      .from("projects")
      .select("id, name, archived_at, open_to_all, client:clients!inner(name, logo_path)")
      .eq("workspace_id", m.workspaceId)
      .ilike("name", like(word))
      .limit(60),
    db
      .from("projects")
      .select("id, name, archived_at, open_to_all, client:clients!inner(name, logo_path)")
      .eq("workspace_id", m.workspaceId)
      .ilike("client.name", like(word))
      .limit(60),
    manager
      ? db.from("members").select("id, name, email, avatar_url, archived_at").eq("workspace_id", m.workspaceId).or(`name.ilike.${like(word)},email.ilike.${like(word)}`).limit(30)
      : Promise.resolve({ data: [], error: null }),
    manager
      ? db.from("tasks").select("id, name, task_group").eq("workspace_id", m.workspaceId).is("archived_at", null).ilike("name", like(word)).limit(30)
      : Promise.resolve({ data: [], error: null }),
    manager ? Promise.resolve({ data: [], error: null }) : db.from("project_members").select("project_id").eq("member_id", m.memberId),
    manager ? db.from("teams").select("id, name, color, archived_at").eq("workspace_id", m.workspaceId).ilike("name", like(word)).limit(20) : empty,
    manager ? db.from("team_members").select("team_id").eq("workspace_id", m.workspaceId).limit(5000) : empty,
    db.from("project_groups").select("id, name, color, archived_at").eq("workspace_id", m.workspaceId).ilike("name", like(word)).limit(20),
    db.from("project_group_links").select("group_id").eq("workspace_id", m.workspaceId).limit(10000),
  ]);
  for (const r of [clients, projects, byClient, people, tasks, mine, teams, teamMembers, groups, links]) if (r.error) return { ok: false, error: "Search failed. Try again." };

  const assigned = new Set(((mine.data ?? []) as { project_id: string }[]).map((r) => r.project_id));
  type ProjectRow = { id: string; name: string; archived_at: string | null; open_to_all: boolean; client: { name: string; logo_path: string | null } | null };
  const projectRows = new Map<string, ProjectRow>();
  for (const p of [...((projects.data ?? []) as unknown as ProjectRow[]), ...((byClient.data ?? []) as unknown as ProjectRow[])]) projectRows.set(p.id, p);

  const hits: SearchHit[] = [];
  for (const cl of (clients.data ?? []) as { id: string; name: string; logo_path: string | null; archived_at: string | null }[]) {
    hits.push({ kind: "client", id: cl.id, label: cl.name, href: `${base}/projects?client=${cl.id}`, logoUrl: logoUrl(cl.logo_path), archived: cl.archived_at !== null });
  }
  for (const p of projectRows.values()) {
    if (!manager && !(p.open_to_all || assigned.has(p.id))) continue;
    hits.push({
      kind: "project",
      id: p.id,
      label: p.name,
      detail: p.client?.name ?? "",
      href: `${base}/projects/${p.id}`,
      logoUrl: logoUrl(p.client?.logo_path ?? null),
      archived: p.archived_at !== null,
    });
  }
  for (const r of (people.data ?? []) as { id: string; name: string; email: string; avatar_url: string | null; archived_at: string | null }[]) {
    hits.push({ kind: "person", id: r.id, label: r.name || r.email, detail: r.email, href: `${base}/time?person=${r.id}`, avatarUrl: r.avatar_url, archived: r.archived_at !== null });
  }
  for (const t of (tasks.data ?? []) as { id: string; name: string; task_group: string | null }[]) {
    hits.push({ kind: "task", id: t.id, label: t.name, detail: t.task_group ?? "", href: `${base}/tasks` });
  }
  hits.push(
    ...groupHits(
      base,
      (teams.data ?? []) as GroupRow[],
      (groups.data ?? []) as GroupRow[],
      sizes(teamMembers.data as Record<string, unknown>[] | null, "team_id"),
      sizes(links.data as Record<string, unknown>[] | null, "group_id"),
    ),
  );
  for (const r of REPORT_PAGES) {
    if (r.minRole === "manager" && !manager) continue;
    hits.push({ kind: "report", id: r.path, label: r.label, href: `${base}/${r.path}` });
  }
  // The browser ranks and trims; the cap here keeps the response small.
  return { ok: true, hits: hits.slice(0, LIMIT * 20) };
}

/**
 * Everything the command menu can find for this person, loaded once per page view so matching
 * runs in the browser as the person types. The same role rules as searchWorkspace.
 */
export async function commandIndex(slug: string): Promise<Result<{ hits: SearchHit[] }>> {
  const c = await context(slug, "member");
  if (!c.ok) return c;
  const { db, m } = c.ctx;
  const manager = atLeast(m.role, "manager");
  const base = `/w/${slug}`;
  const empty = Promise.resolve({ data: [], error: null });
  const [clients, projects, people, tasks, mine, teams, teamMembers, groups, links] = await Promise.all([
    manager ? db.from("clients").select("id, name, logo_path, archived_at").eq("workspace_id", m.workspaceId).limit(2000) : empty,
    db.from("projects").select("id, name, archived_at, open_to_all, client:clients!inner(name, logo_path)").eq("workspace_id", m.workspaceId).limit(5000),
    manager ? db.from("members").select("id, name, email, avatar_url, archived_at").eq("workspace_id", m.workspaceId).limit(2000) : empty,
    manager ? db.from("tasks").select("id, name, task_group").eq("workspace_id", m.workspaceId).is("archived_at", null).limit(2000) : empty,
    manager ? empty : db.from("project_members").select("project_id").eq("member_id", m.memberId),
    manager ? db.from("teams").select("id, name, color, archived_at").eq("workspace_id", m.workspaceId).limit(500) : empty,
    manager ? db.from("team_members").select("team_id").eq("workspace_id", m.workspaceId).limit(5000) : empty,
    db.from("project_groups").select("id, name, color, archived_at").eq("workspace_id", m.workspaceId).limit(500),
    db.from("project_group_links").select("group_id").eq("workspace_id", m.workspaceId).limit(10000),
  ]);
  for (const r of [clients, projects, people, tasks, mine, teams, teamMembers, groups, links]) if (r.error) return { ok: false, error: "Search failed. Try again." };
  const assigned = new Set(((mine.data ?? []) as { project_id: string }[]).map((r) => r.project_id));
  const hits: SearchHit[] = [];
  for (const cl of (clients.data ?? []) as { id: string; name: string; logo_path: string | null; archived_at: string | null }[]) {
    hits.push({ kind: "client", id: cl.id, label: cl.name, href: `${base}/projects?client=${cl.id}`, logoUrl: logoUrl(cl.logo_path), archived: cl.archived_at !== null });
  }
  type ProjectRow = { id: string; name: string; archived_at: string | null; open_to_all: boolean; client: { name: string; logo_path: string | null } | null };
  for (const p of (projects.data ?? []) as unknown as ProjectRow[]) {
    if (!manager && !(p.open_to_all || assigned.has(p.id))) continue;
    hits.push({ kind: "project", id: p.id, label: p.name, detail: p.client?.name ?? "", href: `${base}/projects/${p.id}`, logoUrl: logoUrl(p.client?.logo_path ?? null), archived: p.archived_at !== null });
  }
  for (const r of (people.data ?? []) as { id: string; name: string; email: string; avatar_url: string | null; archived_at: string | null }[]) {
    hits.push({ kind: "person", id: r.id, label: r.name || r.email, detail: r.email, href: `${base}/time?person=${r.id}`, avatarUrl: r.avatar_url, archived: r.archived_at !== null });
  }
  for (const t of (tasks.data ?? []) as { id: string; name: string; task_group: string | null }[]) {
    hits.push({ kind: "task", id: t.id, label: t.name, detail: t.task_group ?? "", href: `${base}/tasks` });
  }
  hits.push(
    ...groupHits(
      base,
      (teams.data ?? []) as GroupRow[],
      (groups.data ?? []) as GroupRow[],
      sizes(teamMembers.data as Record<string, unknown>[] | null, "team_id"),
      sizes(links.data as Record<string, unknown>[] | null, "group_id"),
    ),
  );
  for (const r of REPORT_PAGES) {
    if (r.minRole === "manager" && !manager) continue;
    hits.push({ kind: "report", id: r.path, label: r.label, href: `${base}/${r.path}` });
  }
  return { ok: true, hits };
}
