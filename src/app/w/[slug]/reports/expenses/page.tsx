import type { Metadata } from "next";
import { todayIn } from "@/domain/week";
import { isIsoDate } from "@/domain/zoned";
import { modulePage } from "@/server/invoicing/context";
import { expensesCsv, groupExpenses, listExpenses, type ExpenseGroupBy } from "@/server/invoicing/expenses";
import { logoUrl } from "@/server/logos/url";
import { loadWorkspace } from "@/server/time-data";
import { param, presetRange } from "../_parts/format";
import { ReportError } from "../_parts/states";
import { ExpensesReport, type ExpenseReportGroup } from "./ExpensesReport";

export const metadata: Metadata = { title: "Expenses report" };

export const instant = false;

const GROUP_BYS: ExpenseGroupBy[] = ["person", "project", "category", "client"];

/** Expenses grouped by person, project, category or client: owner, admin and managers, with the Expenses module on. */
export default async function ExpensesReportPage({ params, searchParams }: PageProps<"/w/[slug]/reports/expenses">) {
  const { slug } = await params;
  const query = await searchParams;
  // The not-found page for members and while the module is off.
  const ctx = await modulePage(slug, "expenses", "manager");
  const workspace = await loadWorkspace(ctx.db, ctx.workspaceId);
  const today = todayIn(workspace.timezone);

  let from = param(query.from);
  let to = param(query.to);
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) ({ from, to } = presetRange("this-month", today, workspace.weekStartsOn));
  const groupBy = (GROUP_BYS as string[]).includes(param(query.group)) ? (param(query.group) as ExpenseGroupBy) : "project";

  const list = await listExpenses(ctx, { from, to });
  if (!list.ok) return <ReportError title="Expenses" message={list.error} />;

  const groups: ExpenseReportGroup[] = groupExpenses(list.expenses, groupBy).map(({ logoPath, ...g }) => ({ ...g, logoUrl: logoUrl(logoPath) }));
  const rows = list.expenses.map(({ client_logo_path, ...r }) => ({ ...r, client_logo_url: logoUrl(client_logo_path) }));

  return (
    <ExpensesReport
      slug={slug}
      from={from}
      to={to}
      today={today}
      weekStartsOn={workspace.weekStartsOn}
      groupBy={groupBy}
      groups={groups}
      rows={rows}
      csv={expensesCsv(list.expenses)}
    />
  );
}
