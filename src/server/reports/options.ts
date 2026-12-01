import "server-only";
import type { Role } from "@/lib/session";
import { atLeast, context } from "../act";
import { loadGroups, type Groups } from "../group-data";
import { logoUrl } from "../logos/url";

// A thin loader beside the report loaders: the names, logos and photos the report screens draw
// next to the figures, the options of the Time report's filter row, and the retainers that have
// no terms yet (for the Retainers report's empty state). Reads with the caller's own client, so
// row-level security decides which rows come back.

export type ReportClient = { id: string; name: string; logoUrl: string | null; inactive: boolean };
export type ReportProject = { id: string; name: string; clientId: string; type: string; archived: boolean };
export type ReportTask = { id: string; name: string };
export type ReportPerson = { id: string; name: string; avatarUrl: string | null };

export type ReportOptions = {
  role: Role;
  memberId: string;
  clients: ReportClient[];
  projects: ReportProject[];
  tasks: ReportTask[];
  people: ReportPerson[];
  /** Projects the caller manages (project_members.is_manager), for the entry edit check. */
  managedProjectIds: string[];
  /** Retainer projects with no terms row, which the Retainers report leaves out. */
  retainersWithoutTerms: { id: string; name: string; clientId: string }[];
  /** Teams, project groups, task groups and client parents, for the group filters and roll-ups. */
  groups: Groups;
};

export async function loadReportOptions(slug: string): Promise<ReportOptions> {
  const c = await context(slug);
  if (!c.ok) throw new Error(c.error);
  const { db, m } = c.ctx;
  const ws = m.workspaceId;
  const seesTerms = atLeast(m.role, "manager");
  const [clients, projects, tasks, people, managed, terms, groups] = await Promise.all([
    db.from("clients").select("id, name, logo_path, archived_at").eq("workspace_id", ws).order("name"),
    db.from("projects").select("id, name, client_id, type, archived_at").eq("workspace_id", ws).order("name"),
    db.from("tasks").select("id, name").eq("workspace_id", ws).order("name"),
    db.from("members").select("id, name, email, avatar_url").eq("workspace_id", ws).order("name"),
    db.from("project_members").select("project_id").eq("member_id", m.memberId).eq("is_manager", true),
    seesTerms
      ? db.from("retainer_terms").select("project_id").eq("workspace_id", ws)
      : Promise.resolve({ data: [] as { project_id: string }[], error: null }),
    loadGroups(db, ws),
  ]);
  for (const [what, r] of [
    ["clients", clients],
    ["projects", projects],
    ["tasks", tasks],
    ["people", people],
    ["managed projects", managed],
    ["retainer terms", terms],
  ] as const) {
    if (r.error) throw new Error(`Could not read ${what}: ${r.error.message}`);
  }
  const withTerms = new Set((terms.data ?? []).map((t) => t.project_id as string));
  const projectRows: ReportProject[] = (projects.data ?? []).map((p) => ({
    id: p.id as string,
    name: p.name as string,
    clientId: p.client_id as string,
    type: p.type as string,
    archived: p.archived_at !== null,
  }));
  return {
    role: m.role,
    memberId: m.memberId,
    clients: (clients.data ?? []).map((x) => ({ id: x.id as string, name: x.name as string, logoUrl: logoUrl(x.logo_path as string | null), inactive: x.archived_at !== null })),
    projects: projectRows,
    tasks: (tasks.data ?? []).map((t) => ({ id: t.id as string, name: t.name as string })),
    people: (people.data ?? []).map((p) => ({
      id: p.id as string,
      name: (p.name as string) || (p.email as string),
      avatarUrl: (p.avatar_url as string | null) ?? null,
    })),
    managedProjectIds: (managed.data ?? []).map((r) => r.project_id as string),
    retainersWithoutTerms: seesTerms
      ? projectRows
          .filter((p) => p.type === "retainer" && !p.archived && !withTerms.has(p.id))
          .map((p) => ({ id: p.id, name: p.name, clientId: p.clientId }))
      : [],
    groups,
  };
}
