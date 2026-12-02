import type { Metadata } from "next";
import { logoUrl } from "@/server/logos/url";
import { notFound } from "next/navigation";
import { atLeast, isId } from "@/server/act";
import type { ProjectType } from "@/server/projects";
import { pageAccess, readFailed } from "../../_manage/access";
import { todayIn } from "@/domain/week";
import { loadWorkspace } from "@/server/time-data";
import { ProjectScreen, type ProjectData } from "./ProjectScreen";
import { loadGroups } from "@/server/group-data";
import { monthStart } from "@/server/act";
import { loadProjectBillings } from "@/server/billings";
import { loadProjectAsana } from "@/server/asana/project";
import { loadProjectUsage } from "@/server/usage/project";
import { loadBudgetRowsFor } from "@/server/reports/projects";
import { costVisibleTo } from "@/domain/reports/cost";
import { canSeeProjectFees } from "@/domain/projects/fees";
import { loadProjectFees } from "@/server/project-fees";

export const metadata: Metadata = { title: "Project" };

// Reads the session, so the page renders per request.
export const instant = false;

const BILLABLE = ["retainer", "fixed_fee", "hourly"];

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, id } = await params;
  const { tab, month } = await searchParams;
  const { m, db } = await pageAccess(slug, "member");
  if (!isId(id)) notFound();
  const ws = m.workspaceId;
  const seesMoney = atLeast(m.role, "manager");

  const { data: p, error } = await db
    .from("projects")
    .select("id, name, type, client_id, budget_minutes, budget_minutes_source, starts_on, ends_on, open_to_all, archived_at")
    .eq("workspace_id", ws)
    .eq("id", id)
    .maybeSingle();
  if (error) readFailed("the project", error.message);
  if (!p) notFound();

  const none = Promise.resolve({ data: [] as Record<string, unknown>[], error: null });
  // Contracts: row-level security returns rows to owners, admins and a managing manager only.
  const contractsVisible = seesMoney && BILLABLE.includes(p.type as string);
  const [clients, projectTasks, tasks, projectMembers, members, projectRate, memberRates, terms, contracts, workspace] = await Promise.all([
    db.from("clients").select("id, name, archived_at, logo_path").eq("workspace_id", ws).order("name"),
    db.from("project_tasks").select("task_id, billable").eq("workspace_id", ws).eq("project_id", id),
    db.from("tasks").select("id, name, billable_default, archived_at").eq("workspace_id", ws).order("name"),
    db.from("project_members").select("member_id, is_manager, direct").eq("workspace_id", ws).eq("project_id", id),
    db.from("members").select("id, name, email, role, archived_at, avatar_url").eq("workspace_id", ws).order("name"),
    seesMoney ? db.from("project_rates").select("rate_cents").eq("workspace_id", ws).eq("project_id", id) : none,
    seesMoney
      ? db.from("project_member_rates").select("member_id, rate_cents").eq("workspace_id", ws).eq("project_id", id)
      : none,
    seesMoney && p.type === "retainer"
      ? db
          .from("retainer_terms")
          .select("id, effective_from, monthly_minutes, monthly_fee_cents, rollover_months")
          .eq("workspace_id", ws)
          .eq("project_id", id)
          .order("effective_from")
      : none,
    contractsVisible
      ? db
          .from("project_contracts")
          .select("id, starts_on, ends_on, renewal, renewal_term_months, notice_days, owner_member_id, notes, document_url, renewed_from")
          .eq("workspace_id", ws)
          .eq("project_id", id)
          .order("starts_on")
      : none,
    loadWorkspace(db, ws),
  ]);
  const today = todayIn(workspace.timezone);
  const monthFrom = monthStart(typeof month === "string" ? month : today) ?? monthStart(today)!;
  const nextMonth = (() => {
    const [y, mo] = monthFrom.split("-").map(Number);
    return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`;
  })();
  const [groups, projectTeams, groupLinks, hides, taskGroupOf, monthEntries] = await Promise.all([
    loadGroups(db, ws),
    db.from("project_teams").select("team_id").eq("workspace_id", ws).eq("project_id", id),
    db.from("project_group_links").select("group_id").eq("workspace_id", ws).eq("project_id", id),
    db.from("project_task_group_hides").select("group_id").eq("workspace_id", ws).eq("project_id", id),
    db.from("tasks").select("id, group_id, sort_order").eq("workspace_id", ws),
    db
      .from("time_entries")
      .select("task_id, minutes")
      .eq("workspace_id", ws)
      .eq("project_id", id)
      .gte("entry_date", monthFrom)
      .lt("entry_date", nextMonth)
      .limit(20000),
  ]);
  for (const [what, r] of [
    ["project teams", projectTeams],
    ["project groups", groupLinks],
    ["hidden task groups", hides],
    ["task groups", taskGroupOf],
    ["entries", monthEntries],
  ] as const) {
    if (r.error) readFailed(what, r.error.message);
  }
  const groupOfTask = new Map((taskGroupOf.data ?? []).map((t) => [t.id as string, (t.group_id as string | null) ?? null]));
  const minutesByGroup = new Map<string, number>();
  for (const e of monthEntries.data ?? []) {
    const g = groupOfTask.get(e.task_id as string) ?? "";
    minutesByGroup.set(g, (minutesByGroup.get(g) ?? 0) + (e.minutes as number));
  }
  for (const [what, r] of [
    ["clients", clients],
    ["project tasks", projectTasks],
    ["tasks", tasks],
    ["project people", projectMembers],
    ["people", members],
    ["the project rate", projectRate],
    ["project rates", memberRates],
    ["retainer terms", terms],
    ["contracts", contracts],
  ] as const) {
    if (r.error) readFailed(what, r.error.message);
  }

  const memberRows = (members.data ?? []) as {
    id: string;
    name: string;
    email: string;
    role: string;
    archived_at: string | null;
    avatar_url: string | null;
  }[];
  const managesItEarly = (projectMembers.data ?? []).some((r) => r.member_id === m.memberId && r.is_manager && m.role === "manager");
  const managesIt = (projectMembers.data ?? []).some((r) => r.member_id === m.memberId && r.is_manager);
  const canEdit = atLeast(m.role, "admin") || (m.role === "manager" && managesIt);
  const rateFor = new Map((memberRates.data ?? []).map((r) => [r.member_id as string, r.rate_cents as number]));
  // Billed amounts: owner and admin, and a manager of the project, on client work.
  const billingVisible = BILLABLE.includes(p.type as string) && (atLeast(m.role, "admin") || managesItEarly);
  const billing = billingVisible ? await loadProjectBillings(slug, id) : null;
  // Fees and the budget block: owner, admin and the project's managers (report_project_budgets).
  const seesFee = canSeeProjectFees(m.role, managesIt);
  const dated = p.type === "fixed_fee" || p.type === "hourly";
  const [asana, usage, budgetRows, fee] = await Promise.all([
    loadProjectAsana(slug, db, ws, id, { from: monthFrom, to: nextMonth }, atLeast(m.role, "admin")),
    loadProjectUsage(slug, db, m, id, monthFrom, today),
    seesFee && dated ? loadBudgetRowsFor(db, ws, today, m.role, [id]) : Promise.resolve([]),
    // The fee or cap is not selectable from projects (migration 0051); project_fees applies the fee rule.
    seesFee ? loadProjectFees(db, ws, [id], m) : Promise.resolve(new Map<string, number | null>()),
  ]);
  const budgetCents = fee.get(id) ?? null;
  const taskRows = (tasks.data ?? []) as { id: string; name: string; billable_default: boolean; archived_at: string | null }[];

  const data: ProjectData = {
    project: {
      id: p.id as string,
      name: p.name as string,
      type: p.type as ProjectType,
      clientId: p.client_id as string,
      openToAll: p.open_to_all as boolean,
      archived: p.archived_at !== null,
      budgetMinutes: seesMoney ? (p.budget_minutes as number | null) : null,
      budgetSource: seesMoney ? ((p.budget_minutes_source as "set" | "estimated" | null) ?? null) : null,
      budgetCents: seesFee && budgetCents !== null ? Number(budgetCents) : null,
      startsOn: p.starts_on as string | null,
      endsOn: p.ends_on as string | null,
    },
    clients: (clients.data ?? []).map((c) => ({
      id: c.id as string,
      name: c.name as string,
      archived: c.archived_at !== null,
      logoUrl: logoUrl(c.logo_path as string | null),
    })),
    tasks: (projectTasks.data ?? []).map((pt) => ({ taskId: pt.task_id as string, billable: pt.billable !== false })),
    teams: groups.teams.map(({ id, name, color, archived, memberIds }) => ({ id, name, color, archived, memberIds })),
    teamIds: (projectTeams.data ?? []).map((r) => r.team_id as string),
    projectGroups: groups.projectGroups.map(({ id, name, color, archived }) => ({ id, name, color, archived })),
    groupIds: (groupLinks.data ?? []).map((r) => r.group_id as string),
    taskGroups: groups.taskGroups.map(({ id, name, kind, sortOrder }) => ({ id, name, kind, sortOrder })),
    taskGroupOf: Object.fromEntries(groupOfTask),
    taskOrder: Object.fromEntries((taskGroupOf.data ?? []).map((t) => [t.id as string, (t.sort_order as number | null) ?? 999])),
    hiddenGroupIds: (hides.data ?? []).map((r) => r.group_id as string),
    month: monthFrom,
    monthByGroup: [...minutesByGroup.entries()].map(([groupId, minutes]) => ({ groupId: groupId || null, minutes })),
    seesAllEntries: atLeast(m.role, "admin") || managesItEarly,
    allTasks: taskRows.map((t) => ({ id: t.id, name: t.name, billableDefault: t.billable_default, archived: t.archived_at !== null })),
    people: (projectMembers.data ?? []).map((pm) => ({
      memberId: pm.member_id as string,
      isManager: pm.is_manager as boolean,
      direct: pm.direct !== false,
      rateCents: rateFor.get(pm.member_id as string) ?? null,
    })),
    allPeople: memberRows.map((r) => ({ id: r.id, name: r.name || r.email, email: r.email, role: r.role, archived: r.archived_at !== null, avatarUrl: r.avatar_url ?? null })),
    projectRateCents: ((projectRate.data ?? [])[0]?.rate_cents as number | undefined) ?? null,
    terms: (terms.data ?? []).map((t) => ({
      id: t.id as string,
      startsOn: t.effective_from as string,
      monthlyMinutes: t.monthly_minutes as number,
      monthlyFeeCents: t.monthly_fee_cents as number | null,
      rolloverMonths: t.rollover_months as number,
    })),
    contracts: (contracts.data ?? []).map((c) => ({
      id: c.id as string,
      startsOn: c.starts_on as string,
      endsOn: (c.ends_on as string | null) ?? null,
      renewal: c.renewal as "auto" | "manual" | "none",
      renewalTermMonths: (c.renewal_term_months as number | null) ?? null,
      noticeDays: c.notice_days as number,
      ownerMemberId: (c.owner_member_id as string | null) ?? null,
      notes: (c.notes as string) ?? "",
      documentUrl: (c.document_url as string | null) ?? null,
      renewedFrom: (c.renewed_from as string | null) ?? null,
    })),
    billing: billing && billing.ok ? { months: billing.months, currentMonth: billing.currentMonth, canEdit: atLeast(m.role, "admin") } : null,
    asana,
    budget: budgetRows[0] ?? null,
    contractPeople: memberRows.map((r) => ({ id: r.id, name: r.name || r.email, avatarUrl: r.avatar_url, archived: r.archived_at !== null })),
    today,
  };

  return (
    <ProjectScreen
      slug={slug}
      data={data}
      canEdit={canEdit}
      canSetManager={atLeast(m.role, "admin")}
      seesMoney={seesMoney}
      showContract={contractsVisible && canEdit}
      initialTab={typeof tab === "string" ? tab : undefined}
      usage={usage}
      seesCost={costVisibleTo(m.role)}
    />
  );
}
