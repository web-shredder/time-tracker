import type { Metadata } from "next";
import { atLeast } from "@/server/act";
import { costVisibleTo } from "@/domain/reports/cost";
import { pageAccess, readFailed } from "../_manage/access";
import { loadTeamList } from "@/server/lists";
import { weekStartOf } from "@/domain/reports/dates";
import { todayIn } from "@/domain/week";
import { listMissingTime } from "@/server/reports/capacity";
import { loadWorkspace } from "@/server/time-data";
import { isDate } from "@/server/act";
import { invitationEmailsOn, workspaceInvitationLink } from "@/server/invitations/deliver";
import { TeamScreen, type TeamInvitation, type TeamRate, type WeekTimeData } from "./TeamScreen";
import type { TeamView } from "./TeamsTab";
import { loadGroups } from "@/server/group-data";
import { logoUrl } from "@/server/logos/url";

export const metadata: Metadata = { title: "Team" };

// Reads the session, so the page renders per request.
export const instant = false;

export default async function TeamPage({ params, searchParams }: PageProps<"/w/[slug]/team">) {
  const { slug } = await params;
  const query = await searchParams;
  const { m, db } = await pageAccess(slug, "manager");
  const seesRates = atLeast(m.role, "admin");
  // Cost rates come from salaries: an owner only. Row-level security returns billable rows alone
  // to an admin; the filter here keeps the query honest about that.
  const seesCost = costVisibleTo(m.role);
  const workspace = await loadWorkspace(db, m.workspaceId);
  const currentWeek = weekStartOf(todayIn(workspace.timezone), workspace.weekStartsOn);
  const weekParam = typeof query.week === "string" && isDate(query.week) ? query.week : currentWeek;
  const weekStart = weekStartOf(weekParam, workspace.weekStartsOn);

  const [rows, rates, missing, groups, projectTeams, sends] = await Promise.all([
    loadTeamList(db, m),
    seesRates
      ? db
          .from("member_rates")
          .select("id, member_id, kind, cents, effective_from")
          .eq("workspace_id", m.workspaceId)
          .in("kind", seesCost ? ["billable", "cost"] : ["billable"])
          .order("effective_from", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    listMissingTime(slug, weekStart),
    loadGroups(db, m.workspaceId),
    db
      .from("project_teams")
      .select("team_id, project:projects!inner(id, name, archived_at, client:clients!inner(name, logo_path))")
      .eq("workspace_id", m.workspaceId),
    // The newest invitation email per person (migration 0043), for "Invitation sent <date>".
    db
      .from("invitation_sends")
      .select("member_id, created_at, status")
      .eq("workspace_id", m.workspaceId)
      .neq("status", "no_provider")
      .order("created_at", { ascending: false })
      .limit(500),
  ]);
  if (rates.error) readFailed("rates", rates.error.message);
  if (projectTeams.error) readFailed("team projects", projectTeams.error.message);
  const invitations: Record<string, TeamInvitation> = {};
  for (const r of sends.data ?? []) {
    const id = r.member_id as string;
    if (!invitations[id]) invitations[id] = { at: r.created_at as string, sent: r.status === "sent" || r.status === "sending" };
  }

  type PT = { team_id: string; project: { id: string; name: string; archived_at: string | null; client: { name: string; logo_path: string | null } } };
  const teamProjects = new Map<string, TeamView["projects"]>();
  for (const r of (projectTeams.data ?? []) as unknown as PT[]) {
    const list = teamProjects.get(r.team_id) ?? [];
    list.push({
      id: r.project.id,
      name: r.project.name,
      clientName: r.project.client.name,
      clientLogoUrl: logoUrl(r.project.client.logo_path),
      archived: r.project.archived_at !== null,
    });
    teamProjects.set(r.team_id, list);
  }
  const teams: TeamView[] = groups.teams.map((t) => ({
    ...t,
    projects: (teamProjects.get(t.id) ?? []).sort((a, b) => a.clientName.localeCompare(b.clientName) || a.name.localeCompare(b.name)),
  }));

  const rateRows: TeamRate[] = (rates.data ?? []).filter((r) => seesCost || r.kind === "billable").map((r) => ({
    id: r.id as string,
    memberId: r.member_id as string,
    kind: r.kind as "billable" | "cost",
    cents: r.cents as number,
    effectiveFrom: r.effective_from as string,
  }));

  // The sign-in link an owner or admin copies for a person who has not signed in.
  const invitationLink = seesRates ? await workspaceInvitationLink(slug) : null;

  const week: WeekTimeData = missing.ok ? missing : { ok: false, error: missing.error, weekStart };

  return <TeamScreen slug={slug} teams={teams} rows={rows} rates={rateRows} role={m.role} seesRates={seesRates} seesCost={seesCost} week={week} currentWeek={currentWeek} workspaceName={m.name} invitations={invitations} emailOn={invitationEmailsOn()} invitationLink={invitationLink} />;
}
