import type { Metadata } from "next";
import { todayIn } from "@/domain/week";
import { logoUrl } from "@/server/logos/url";
import { atLeast } from "@/server/act";
import { loadProjectList } from "@/server/lists";
import { loadWorkspace } from "@/server/time-data";
import { pageAccess, readFailed } from "../_manage/access";
import { ProjectsScreen, type ProjectListRow } from "./ProjectsScreen";
import { loadGroups } from "@/server/group-data";
import { loadBudgetRowsFor } from "@/server/reports/projects";
import { PROJECT_STATUS_WORDS } from "@/domain/reports/projects";

export const metadata: Metadata = { title: "Projects" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function ProjectsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { m, db } = await pageAccess(slug, "member");
  const workspace = await loadWorkspace(db, m.workspaceId);
  const today = todayIn(workspace.timezone);

  const [items, clients, groups, budgetRows] = await Promise.all([
    loadProjectList(db, m.workspaceId, today),
    db.from("clients").select("id, name, archived_at, logo_path").eq("workspace_id", m.workspaceId).order("name"),
    loadGroups(db, m.workspaceId),
    // Hours to date against each hours budget: owner, admin and the projects a manager manages.
    atLeast(m.role, "manager") ? loadBudgetRowsFor(db, m.workspaceId, today, m.role, null) : Promise.resolve([]),
  ]);
  const budgetOf = new Map(budgetRows.map((b) => [b.projectId, b]));
  if (clients.error) readFailed("clients", clients.error.message);

  const byId = new Map((clients.data ?? []).map((c) => [c.id as string, c]));
  const rows: ProjectListRow[] = items.map((p) => {
    const c = byId.get(p.clientId);
    return {
      ...p,
      clientName: (c?.name as string | undefined) ?? "",
      clientLogoUrl: logoUrl((c?.logo_path as string | null | undefined) ?? null),
      clientArchived: c ? c.archived_at !== null : false,
      clientParentName: p.clientParentId ? ((byId.get(p.clientParentId)?.name as string | undefined) ?? null) : null,
      budget: (() => {
        const b = budgetOf.get(p.id);
        return b ? { usedMinutes: b.usedMinutes, budgetMinutes: b.budgetMinutes, estimated: b.budgetSource === "estimated", statusWord: PROJECT_STATUS_WORDS[b.status] } : null;
      })(),
    };
  });

  return (
    <ProjectsScreen
      slug={slug}
      rows={rows}
      clients={(clients.data ?? []).map((c) => ({ id: c.id as string, name: c.name as string, archived: c.archived_at !== null }))}
      role={m.role}
      canCreate={atLeast(m.role, "manager")}
      seesFees={atLeast(m.role, "manager")}
      today={today}
      projectGroups={groups.projectGroups.map(({ id, name, color, archived, sortOrder, projectIds }) => ({ id, name, color, archived, sortOrder, projectIds }))}
      teams={groups.teams.map(({ id, name, color, archived }) => ({ id, name, color, archived }))}
    />
  );
}
