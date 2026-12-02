import "server-only";
import { projectMonthFee, type FeeSource } from "@/domain/reports/revenue";
import type { ProjectType } from "@/domain/reports/filter";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Membership, Role } from "@/lib/session";
import { logoUrl } from "./logos/url";

// Readers for the Clients and Team screens. They return the fields those pages build today
// (src/app/w/[slug]/clients/page.tsx and team/page.tsx), plus the logo and photo fields, so the
// pages can switch to them without changing their row shapes.

export type ClientListRow = {
  id: string;
  name: string;
  archived: boolean;
  activeProjects: number;
  archivedProjects: number;
  /** The client's website host, like example.com, or null. */
  websiteDomain: string | null;
  /** Public URL of the client's logo, or null. */
  logoUrl: string | null;
  logoSource: "fetched" | "uploaded" | null;
  /** The parent client's id, or null for a top-level client. */
  parentId: string | null;
};

/** Every client in the workspace with project counts and logo, sorted by name. */
export async function loadClientList(db: SupabaseClient, workspaceId: string): Promise<ClientListRow[]> {
  const { data, error } = await db
    .from("clients")
    .select("id, name, archived_at, website_domain, logo_path, logo_source, parent_id, projects(id, archived_at)")
    .eq("workspace_id", workspaceId)
    .order("name");
  if (error) throw new Error(`Could not read clients: ${error.message}`);
  return (data ?? []).map((c) => {
    const projects = (c.projects ?? []) as { archived_at: string | null }[];
    return {
      id: c.id as string,
      name: c.name as string,
      archived: c.archived_at !== null,
      activeProjects: projects.filter((p) => p.archived_at === null).length,
      archivedProjects: projects.filter((p) => p.archived_at !== null).length,
      websiteDomain: (c.website_domain as string | null) ?? null,
      logoUrl: logoUrl(c.logo_path as string | null),
      logoSource: (c.logo_source as ClientListRow["logoSource"]) ?? null,
      parentId: (c.parent_id as string | null) ?? null,
    };
  });
}

export type TeamListRow = {
  id: string;
  name: string;
  email: string;
  role: Role;
  weeklyMinutes: number;
  /** The "Tracks time" setting: off leaves the person out of capacity and utilization. */
  tracksTime: boolean;
  archived: boolean;
  invited: boolean;
  isMe: boolean;
  /** The person's profile photo URL, or null. */
  avatarUrl: string | null;
};

/** Every member row in the workspace, sorted by name. */
export async function loadTeamList(db: SupabaseClient, m: Membership): Promise<TeamListRow[]> {
  const { data, error } = await db
    .from("members")
    .select("id, name, email, role, weekly_capacity_minutes, tracks_time, archived_at, user_id, avatar_url")
    .eq("workspace_id", m.workspaceId)
    // A removed person (migration 0040) is an anonymized row kept for their entries, not a person to manage.
    .is("removed_at", null)
    .order("name");
  if (error) throw new Error(`Could not read people: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: r.id as string,
    name: (r.name as string) || (r.email as string),
    email: r.email as string,
    role: r.role as Role,
    weeklyMinutes: r.weekly_capacity_minutes as number,
    tracksTime: r.tracks_time !== false,
    archived: r.archived_at !== null,
    invited: r.user_id === null,
    isMe: r.id === m.memberId,
    avatarUrl: (r.avatar_url as string | null) ?? null,
  }));
}

export type ProjectPerson = { id: string; name: string; avatarUrl: string | null };

export type ProjectListItem = {
  id: string;
  clientId: string;
  name: string;
  type: string;
  archived: boolean;
  openToAll: boolean;
  /** The caller is on the project's people. */
  assigned: boolean;
  /** The figures count every person's entries; false when they count only the caller's own. */
  seesAll: boolean;
  monthMinutes: number;
  myMonthMinutes: number;
  /** Current retainer terms; null for roles that may not see fees. */
  allottedMinutes: number | null;
  /** This month's fee by the revenue rule: the billed amount, else a retainer's standing fee. */
  monthlyFeeCents: number | null;
  /** "billed", "standing" or "none". */
  feeSource: FeeSource;
  budgetMinutes: number | null;
  budgetCents: number | null;
  startsOn: string | null;
  endsOn: string | null;
  lastEntryOn: string | null;
  peopleCount: number;
  people: ProjectPerson[];
  /** The project's groups, in group order. */
  groupIds: string[];
  /** The teams assigned to the project. */
  teamIds: string[];
  /** The client's parent client, or null for a top-level client. */
  clientParentId: string | null;
};

/** The list's fee for this month: the revenue rule without hours at rate, which the list does not show. */
function listFee(type: ProjectType, billedCents: number | null, standingFeeCents: number | null): { monthlyFeeCents: number | null; feeSource: FeeSource } {
  const fee = projectMonthFee({ type, billedCents, standingFeeCents });
  return fee.source === "rate" ? { monthlyFeeCents: null, feeSource: "none" } : { monthlyFeeCents: fee.cents, feeSource: fee.source };
}

/**
 * Every project the caller may list, with this month's hours, the current terms, the last entry
 * the first four people, the project's groups and teams and the client's parent, from one query
 * (public.project_list, migrations 0024, 0025 and 0030).
 */
export async function loadProjectList(db: SupabaseClient, workspaceId: string, today: string): Promise<ProjectListItem[]> {
  const month = `${today.slice(0, 7)}-01`;
  const [{ data, error }, billed] = await Promise.all([
    db.rpc("project_list", { p_ws: workspaceId, p_month: today }),
    // Billed amounts this month; row-level security returns them to owner, admin and a manager of the project.
    db.from("project_billings").select("project_id, amount_cents").eq("workspace_id", workspaceId).eq("month", month),
  ]);
  if (error) throw new Error(`Could not read projects: ${error.message}`);
  if (billed.error) throw new Error(`Could not read billed amounts: ${billed.error.message}`);
  const billedOf = new Map((billed.data ?? []).map((b) => [b.project_id as string, Number(b.amount_cents)]));
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    clientId: r.client_id as string,
    name: r.name as string,
    type: r.type as string,
    archived: r.archived as boolean,
    openToAll: r.open_to_all as boolean,
    assigned: r.assigned as boolean,
    seesAll: r.sees_all as boolean,
    monthMinutes: Number(r.month_minutes ?? 0),
    myMonthMinutes: Number(r.my_month_minutes ?? 0),
    allottedMinutes: r.allotted_minutes === null ? null : Number(r.allotted_minutes),
    ...listFee(r.type as ProjectType, billedOf.get(r.id as string) ?? null, r.monthly_fee_cents === null ? null : Number(r.monthly_fee_cents)),
    budgetMinutes: r.budget_minutes === null ? null : Number(r.budget_minutes),
    // The fee or cap: owner, admin and a manager-role person who manages the project (sees_all,
    // the same rule as canSeeProjectFees); a manager flag on the member role is not enough.
    budgetCents: r.budget_cents === null || r.sees_all !== true ? null : Number(r.budget_cents),
    startsOn: (r.starts_on as string | null) ?? null,
    endsOn: (r.ends_on as string | null) ?? null,
    lastEntryOn: (r.last_entry_on as string | null) ?? null,
    peopleCount: Number(r.people_count ?? 0),
    people: ((r.people as { id: string; name: string; avatarUrl: string | null }[] | null) ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      avatarUrl: p.avatarUrl ?? null,
    })),
    groupIds: (r.group_ids as string[] | null) ?? [],
    teamIds: (r.team_ids as string[] | null) ?? [],
    clientParentId: (r.client_parent_id as string | null) ?? null,
  }));
}
