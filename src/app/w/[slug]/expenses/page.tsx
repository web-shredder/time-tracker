import type { Metadata } from "next";
import { todayIn } from "@/domain/week";
import { isIsoDate } from "@/domain/zoned";
import { modulePage } from "@/server/invoicing/context";
import { expensesCsv, listExpenses } from "@/server/invoicing/expenses";
import { loadDocMembers } from "@/server/invoicing/pages";
import { listExpenseCategories } from "@/server/invoicing/settings";
import { logoUrl } from "@/server/logos/url";
import { loadPicker, loadWorkspace } from "@/server/time-data";
import { EmptyState } from "@/ui/EmptyState";
import listStyles from "../_lists/lists.module.css";
import { periodRange, type Period } from "./expenseMath";
import { ExpensesScreen, type ExpenseScreenRow } from "./ExpensesScreen";

export const metadata: Metadata = { title: "Expenses" };

// Reads the session and the query string, so the page renders per request.
export const instant = false;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ExpensesPage({ params, searchParams }: PageProps<"/w/[slug]/expenses">) {
  const { slug } = await params;
  const query = await searchParams;
  // The app's not-found page while the Expenses module is off.
  const ctx = await modulePage(slug, "expenses");
  const workspace = await loadWorkspace(ctx.db, ctx.workspaceId);
  const today = todayIn(workspace.timezone);

  const period: Period = query.period === "week" ? "week" : "month";
  const dateParam = typeof query.date === "string" ? query.date : "";
  const anchor = isIsoDate(dateParam) ? dateParam : today;
  const { from, to } = periodRange(period, anchor, workspace.weekStartsOn);
  const seesPeople = ctx.role !== "member";
  const personParam = typeof query.person === "string" && UUID.test(query.person) ? query.person : "";
  const projectParam = typeof query.project === "string" && UUID.test(query.project) ? query.project : "";

  const [list, categories, picker, members, locks] = await Promise.all([
    listExpenses(ctx, { from, to, memberId: seesPeople ? personParam || undefined : undefined, projectId: projectParam || undefined }),
    listExpenseCategories(ctx),
    loadPicker(ctx.db, ctx.workspaceId, ctx.memberId, { memberId: ctx.memberId, role: ctx.role }),
    seesPeople ? loadDocMembers(ctx.db, ctx.workspaceId) : Promise.resolve([]),
    ctx.db.from("month_locks").select("month").eq("workspace_id", ctx.workspaceId).gte("month", `${from.slice(0, 7)}-01`).lte("month", to),
  ]);
  if (!list.ok) {
    return (
      <div className={listStyles.page}>
        <h1 className={listStyles.title}>Expenses</h1>
        <div role="alert">
          <EmptyState title="Expenses did not load" description={list.error} />
        </div>
      </div>
    );
  }

  const rows: ExpenseScreenRow[] = list.expenses.map(({ client_logo_path, ...r }) => ({ ...r, client_logo_url: logoUrl(client_logo_path) }));
  const projectName = projectParam ? (rows.find((r) => r.project_id === projectParam)?.project_name ?? picker.projects.find((p) => p.id === projectParam)?.name ?? "") : "";

  return (
    <ExpensesScreen
      slug={slug}
      role={ctx.role}
      viewerId={ctx.memberId}
      today={today}
      weekStartsOn={workspace.weekStartsOn}
      period={period}
      from={from}
      to={to}
      rows={rows}
      csv={expensesCsv(list.expenses)}
      closedMonths={(locks.data ?? []).map((l) => String(l.month).slice(0, 10))}
      categories={categories}
      projects={picker.projects}
      people={members.sort((a, b) => a.name.localeCompare(b.name))}
      personId={seesPeople ? personParam : ""}
      project={projectParam ? { id: projectParam, name: projectName } : null}
    />
  );
}
