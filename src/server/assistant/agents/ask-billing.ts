import { tool, type Tool } from "ai";
import { z } from "zod";
import { formatCurrency } from "@/domain/invoices/totals";
import type { AssistantContext } from "./shared";

// Ask's read tools for invoices, estimates, uninvoiced work and expenses. Each runs with the
// person's own session through the shared invoicing functions, so row-level security decides:
// invoices and estimates for owners and admins (and a manager when the workspace allows it),
// expenses for their person, a manager's projects, or everyone for owners and admins. A tool is
// given only while its module is on. None of them writes, and the assistant never sends a
// document.

type R<T> = { ok: true; value: T } | { ok: false; error: string };

export type BillingAskData = {
  invoices(filter: { state?: string; clientId?: string; from?: string; to?: string }): Promise<R<
    { number: string; client: string; issueDate: string; dueDate: string; state: string; totalCents: number; dueCents: number; currency: string; id: string }[]
  >>;
  estimates(filter: { state?: string; clientId?: string }): Promise<R<{ number: string; client: string; issueDate: string; state: string; totalCents: number; currency: string; id: string }[]>>;
  uninvoiced(): Promise<R<{ client: string; project: string; type: string; hours: number; amountCents: number; expenseCents: number; months: string[] }[]>>;
  expenses(filter: { from: string; to: string; groupBy: "person" | "project" | "category" | "client" }): Promise<R<{ groups: { name: string; count: number; cents: number; billableCents: number }[]; totalCents: number; count: number }>>;
};

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD");

export function billingAskTools(ctx: AssistantContext, data: BillingAskData | undefined) {
  const m = ctx.modules;
  if (!m || !data) return {};
  const money = (c: number, cur = "USD") => formatCurrency(c, cur);
  const link = (path: string) => `/w/${ctx.slug}/${path}`;
  // Each tool keeps its own input type; the map only needs to hold them.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: Record<string, Tool<any, any>> = {};
  if (m.invoices) {
    tools.invoices = tool({
      description:
        "Invoices the person may read (owners and admins; a manager only when the workspace allows it), newest first, with client, dates, state (draft, sent, paid, written off, or overdue when sent and past due), total and amount due. Filters: state (draft, open, overdue, paid, closed), clientId, issue date from and to.",
      inputSchema: z.object({
        state: z.enum(["draft", "open", "overdue", "paid", "closed", "all"]).optional(),
        clientId: z.string().uuid().optional(),
        from: date.optional(),
        to: date.optional(),
      }),
      execute: async (f) => {
        const r = await data.invoices(f);
        if (!r.ok) return { error: r.error };
        const rows = r.value.slice(0, 40);
        const open = r.value.filter((i) => i.state === "open");
        return {
          count: r.value.length,
          openDue: money(open.reduce((s, i) => s + i.dueCents, 0), r.value[0]?.currency),
          overdue: open.filter((i) => i.dueDate < ctx.today).length,
          invoices: rows.map((i) => ({
            number: i.number,
            client: i.client,
            issued: i.issueDate,
            due: i.dueDate,
            state: i.state === "closed" ? "written off" : i.state === "open" ? (i.dueDate < ctx.today ? "overdue" : "sent") : i.state,
            total: money(i.totalCents, i.currency),
            amountDue: i.state === "open" ? money(i.dueCents, i.currency) : null,
            link: link(`invoices/${i.id}`),
          })),
          more: r.value.length > rows.length ? `${r.value.length - rows.length} more on the Invoices screen.` : null,
        };
      },
    });
    tools.uninvoiced = tool({
      description:
        "Billable work on no invoice, by client and project, to today: hourly projects' hours at rate, retainer months with time and no sent invoice (their monthly fees), fixed fees not yet invoiced, and billable expenses. Owners and admins.",
      inputSchema: z.object({}),
      execute: async () => {
        const r = await data.uninvoiced();
        if (!r.ok) return { error: r.error };
        return {
          total: money(r.value.reduce((s, x) => s + x.amountCents + x.expenseCents, 0)),
          projects: r.value.slice(0, 40).map((x) => ({ ...x, amount: money(x.amountCents), expenses: x.expenseCents ? money(x.expenseCents) : null })),
          link: link("invoices?view=uninvoiced"),
        };
      },
    });
  }
  if (m.estimates) {
    tools.estimates = tool({
      description: "Estimates the person may read (owners and admins; a manager only when allowed), newest first, with client, issue date, state (draft, sent, accepted, declined) and total. Filters: state, clientId.",
      inputSchema: z.object({ state: z.enum(["draft", "sent", "accepted", "declined", "all"]).optional(), clientId: z.string().uuid().optional() }),
      execute: async (f) => {
        const r = await data.estimates(f);
        if (!r.ok) return { error: r.error };
        return {
          count: r.value.length,
          estimates: r.value.slice(0, 40).map((e) => ({ number: e.number, client: e.client, issued: e.issueDate, state: e.state, total: money(e.totalCents, e.currency), link: link(`estimates/${e.id}`) })),
        };
      },
    });
  }
  if (m.expenses) {
    tools.expenses = tool({
      description:
        "Expenses in a date range that the person may read (their own; a manager's projects; everyone for owners and admins), totaled by person, project, category or client, with the billable part.",
      inputSchema: z.object({ from: date, to: date, groupBy: z.enum(["person", "project", "category", "client"]).default("project") }),
      execute: async (f) => {
        const r = await data.expenses(f);
        if (!r.ok) return { error: r.error };
        return {
          range: `${f.from} to ${f.to}`,
          total: money(r.value.totalCents),
          count: r.value.count,
          groups: r.value.groups.slice(0, 40).map((g) => ({ name: g.name, count: g.count, total: money(g.cents), billable: money(g.billableCents) })),
          link: link("expenses"),
        };
      },
    });
  }
  return tools;
}
