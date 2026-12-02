import { csvLine } from "@/domain/reports/time";
import type { ZipFile } from "./zip";

// "Download all data": the business tables of one workspace as CSV files for a ZIP. Every read
// goes through the caller's own database client, so row-level security decides what is included:
// cost rates (member_rates of kind cost and time_entry_costs) reach an owner only. The reads use
// plain columns and pages of PAGE rows, so a workspace with any number of entries is read and
// written a page at a time. Calendar data is personal and not included; assistant conversations
// are not stored.

export const PAGE = 1000;

/** The part of a Supabase query builder the export uses. */
type Query = PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }> & {
  eq(column: string, value: unknown): Query;
  in(column: string, values: unknown[]): Query;
  order(column: string, options?: { ascending?: boolean }): Query;
  range(from: number, to: number): Query;
};
export type ExportDb = {
  from(table: string): { select(columns: string): Query };
  /** public.project_fees: the fee or cap of each project the caller may see (migration 0051). */
  rpc?(fn: "project_fees", args: { p_ws: string }): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type ExportInput = {
  db: ExportDb;
  workspaceId: string;
  workspaceName: string;
  owner: boolean;
  /** The optional modules that are on; their files are added only then. Absent: all off. */
  modules?: { invoices: boolean; estimates: boolean; expenses: boolean };
};

async function* pages(db: ExportDb, table: string, columns: string, workspaceId: string, order: string[]): AsyncGenerator<Record<string, unknown>[]> {
  for (let from = 0; ; from += PAGE) {
    let q = db.from(table).select(columns).eq("workspace_id", workspaceId);
    for (const o of order) q = q.order(o);
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read ${table}: ${error.message}`);
    const rows = data ?? [];
    if (rows.length) yield rows;
    if (rows.length < PAGE) return;
  }
}

async function all(db: ExportDb, table: string, columns: string, workspaceId: string, order: string[]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for await (const rows of pages(db, table, columns, workspaceId, order)) out.push(...rows);
  return out;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const hours = (minutes: unknown) => (minutes === null || minutes === undefined ? "" : (Number(minutes) / 60).toFixed(2));
const money = (cents: unknown) => (cents === null || cents === undefined ? "" : (Number(cents) / 100).toFixed(2));
const yesNo = (v: unknown) => (v ? "Yes" : "No");
const line = (cells: (string | number | boolean | null | undefined)[]) => `${csvLine(cells)}\r\n`;

function nameMap(rows: Record<string, unknown>[]): Map<string, string> {
  return new Map(rows.map((r) => [String(r.id), str(r.name)]));
}

/** The files of the export, each read when the ZIP writer reaches it. */
export async function* exportFiles(input: ExportInput): AsyncGenerator<ZipFile> {
  const { db, workspaceId: ws, owner } = input;

  // Small tables first; their names label the rows of the larger ones.
  const clients = await all(db, "clients", "id, name, parent_id, website_domain, archived_at, created_at", ws, ["name", "id"]);
  const projectRows = await all(db, "projects", "id, client_id, name, type, budget_minutes, starts_on, ends_on, open_to_all, archived_at, created_at", ws, ["name", "id"]);
  // The fee or cap is not selectable from projects (migration 0051); project_fees returns it under the fee rule.
  // Before 0051 is applied the function is missing and the column is still selectable (export is owner and admin only).
  let fees: { data: unknown; error: { message: string } | null } = db.rpc ? await db.rpc("project_fees", { p_ws: ws }) : { data: [], error: null };
  if (fees.error && /project_fees|PGRST202/.test(fees.error.message)) {
    const old = await all(db, "projects", "id, budget_cents", ws, ["id"]);
    fees = { data: old.map((r) => ({ project_id: String(r.id), budget_cents: (r.budget_cents as number | null) ?? null })), error: null };
  }
  if (fees.error) throw new Error(`project_fees: ${fees.error.message}`);
  const feeOf = new Map(((fees.data ?? []) as { project_id: string; budget_cents: number | null }[]).map((r) => [r.project_id, r.budget_cents]));
  const projects: Record<string, unknown>[] = projectRows.map((p) => ({ ...p, budget_cents: feeOf.get(String(p.id)) ?? null }));
  const groups = await all(db, "task_groups", "id, name", ws, ["id"]);
  const tasks = await all(db, "tasks", "id, name, description, group_id, billable_default, archived_at, created_at", ws, ["name", "id"]);
  const people = await all(db, "members", "id, name, email, role, weekly_capacity_minutes, tracks_time, archived_at, removed_at, created_at", ws, ["name", "id"]);
  const clientName = nameMap(clients);
  const projectName = nameMap(projects);
  const projectClient = new Map(projects.map((p) => [String(p.id), clientName.get(String(p.client_id)) ?? ""]));
  const taskName = nameMap(tasks);
  const groupName = nameMap(groups);
  const personName = nameMap(people);

  yield {
    name: "clients.csv",
    chunks: [
      line(["Client ID", "Client", "Parent client", "Website domain", "Active", "Created"]),
      ...clients.map((c) => line([str(c.id), str(c.name), clientName.get(str(c.parent_id)) ?? "", str(c.website_domain), yesNo(!c.archived_at), str(c.created_at)])),
    ],
  };
  yield {
    name: "projects.csv",
    chunks: [
      line(["Project ID", "Client", "Project", "Type", "Budget hours", "Budget amount", "Start date", "End date", "Open to the whole workspace", "Archived", "Created"]),
      ...projects.map((p) =>
        line([str(p.id), projectClient.get(str(p.id)) ?? "", str(p.name), str(p.type), hours(p.budget_minutes), money(p.budget_cents), str(p.starts_on), str(p.ends_on), yesNo(p.open_to_all), yesNo(p.archived_at), str(p.created_at)]),
      ),
    ],
  };
  yield {
    name: "tasks.csv",
    chunks: [
      line(["Task ID", "Task", "Task group", "Description", "Billable by default", "Archived", "Created"]),
      ...tasks.map((t) => line([str(t.id), str(t.name), groupName.get(str(t.group_id)) ?? "", str(t.description), yesNo(t.billable_default), yesNo(t.archived_at), str(t.created_at)])),
    ],
  };

  const rates = await all(db, "member_rates", "member_id, kind, cents, effective_from", ws, ["member_id", "kind", "effective_from"]);
  yield {
    name: "people.csv",
    chunks: [
      line(["Person ID", "Name", "Email", "Role", "Weekly capacity hours", "Tracks time", "Archived", "Created"]),
      ...people.map((m) =>
        line([str(m.id), str(m.name), m.removed_at ? "" : str(m.email), str(m.role), hours(m.weekly_capacity_minutes), yesNo(m.tracks_time), yesNo(m.archived_at), str(m.created_at)]),
      ),
    ],
  };
  yield {
    name: "rates.csv",
    chunks: [
      line(["Person", "Rate type", "Rate per hour", "Effective from"]),
      ...rates
        .filter((r) => owner || r.kind === "billable")
        .map((r) => line([personName.get(str(r.member_id)) ?? "", r.kind === "cost" ? "Cost rate" : "Billable rate", money(r.cents), str(r.effective_from)])),
    ],
  };

  yield {
    name: "time_entries.csv",
    chunks: (async function* () {
      const head = ["Entry ID", "Date", "Client", "Project", "Task", "Person", "Hours", "Minutes", "Start", "End", "Note", "Billable", "Billable rate"];
      if (owner) head.push("Cost rate");
      yield line(head);
      for await (const rows of pages(db, "time_entries", "id, entry_date, member_id, project_id, task_id, minutes, note, billable, starts_at, ends_at", ws, ["entry_date", "id"])) {
        const ids = rows.map((r) => str(r.id));
        const billable = await db.from("time_entry_money").select("entry_id, billable_rate_cents").in("entry_id", ids);
        if (billable.error) throw new Error(`Could not read time_entry_money: ${billable.error.message}`);
        const rate = new Map((billable.data ?? []).map((r) => [str(r.entry_id), r.billable_rate_cents]));
        let cost = new Map<string, unknown>();
        if (owner) {
          const c = await db.from("time_entry_costs").select("entry_id, cost_rate_cents").in("entry_id", ids);
          if (c.error) throw new Error(`Could not read time_entry_costs: ${c.error.message}`);
          cost = new Map((c.data ?? []).map((r) => [str(r.entry_id), r.cost_rate_cents]));
        }
        let text = "";
        for (const e of rows) {
          const cells = [
            str(e.id), str(e.entry_date), projectClient.get(str(e.project_id)) ?? "", projectName.get(str(e.project_id)) ?? "",
            taskName.get(str(e.task_id)) ?? "", personName.get(str(e.member_id)) ?? "", hours(e.minutes), str(e.minutes),
            str(e.starts_at), str(e.ends_at), str(e.note), yesNo(e.billable), money(rate.get(str(e.id))),
          ];
          if (owner) cells.push(money(cost.get(str(e.id))));
          text += line(cells);
        }
        yield text;
      }
    })(),
  };

  const terms = await all(db, "retainer_terms", "project_id, effective_from, monthly_minutes, monthly_fee_cents, rollover_months", ws, ["project_id", "effective_from"]);
  yield {
    name: "retainer_terms.csv",
    chunks: [
      line(["Client", "Project", "Effective from", "Monthly hours", "Monthly fee", "Rollover months"]),
      ...terms.map((t) => line([projectClient.get(str(t.project_id)) ?? "", projectName.get(str(t.project_id)) ?? "", str(t.effective_from), hours(t.monthly_minutes), money(t.monthly_fee_cents), str(t.rollover_months)])),
    ],
  };
  const contracts = await all(db, "project_contracts", "project_id, starts_on, ends_on, renewal, renewal_term_months, notice_days, owner_member_id, notes, document_url", ws, ["project_id", "starts_on"]);
  yield {
    name: "contracts.csv",
    chunks: [
      line(["Client", "Project", "Start date", "End date", "Renewal", "Renewal term months", "Notice period days", "Responsible person", "Notes", "Signed agreement"]),
      ...contracts.map((c) =>
        line([projectClient.get(str(c.project_id)) ?? "", projectName.get(str(c.project_id)) ?? "", str(c.starts_on), str(c.ends_on), str(c.renewal), str(c.renewal_term_months), str(c.notice_days), personName.get(str(c.owner_member_id)) ?? "", str(c.notes), str(c.document_url)]),
      ),
    ],
  };
  const billings = await all(db, "project_billings", "project_id, month, amount_cents, note", ws, ["project_id", "month"]);
  yield {
    name: "billings.csv",
    chunks: [
      line(["Client", "Project", "Month", "Billed", "Note"]),
      ...billings.map((b) => line([projectClient.get(str(b.project_id)) ?? "", projectName.get(str(b.project_id)) ?? "", str(b.month).slice(0, 7), money(b.amount_cents), str(b.note)])),
    ],
  };

  const teams = await all(db, "teams", "id, name, archived_at", ws, ["name", "id"]);
  const teamPeople = await all(db, "team_members", "team_id, member_id", ws, ["team_id", "member_id"]);
  const teamProjects = await all(db, "project_teams", "team_id, project_id", ws, ["team_id", "project_id"]);
  const joinNames = (ids: string[], names: Map<string, string>) => ids.map((id) => names.get(id) ?? "").filter(Boolean).sort().join("; ");
  yield {
    name: "teams.csv",
    chunks: [
      line(["Team", "Archived", "People", "Projects"]),
      ...teams.map((t) =>
        line([
          str(t.name),
          yesNo(t.archived_at),
          joinNames(teamPeople.filter((x) => str(x.team_id) === str(t.id)).map((x) => str(x.member_id)), personName),
          joinNames(teamProjects.filter((x) => str(x.team_id) === str(t.id)).map((x) => str(x.project_id)), projectName),
        ]),
      ),
    ],
  };
  const projectGroups = await all(db, "project_groups", "id, name, archived_at", ws, ["name", "id"]);
  const links = await all(db, "project_group_links", "group_id, project_id", ws, ["group_id", "project_id"]);
  yield {
    name: "project_groups.csv",
    chunks: [
      line(["Project group", "Archived", "Projects"]),
      ...projectGroups.map((g) =>
        line([str(g.name), yesNo(g.archived_at), joinNames(links.filter((x) => str(x.group_id) === str(g.id)).map((x) => str(x.project_id)), projectName)]),
      ),
    ],
  };
  const holidays = await all(db, "workspace_holidays", "holiday_on, name", ws, ["holiday_on"]);
  yield {
    name: "holidays.csv",
    chunks: [line(["Date", "Holiday"]), ...holidays.map((h) => line([str(h.holiday_on), str(h.name)]))],
  };

  // Client contacts, when the workspace has any; then the files of the modules that are on. With
  // every module off and no contacts the archive is the same as before these existed.
  const contacts = await all(db, "client_contacts", "client_id, name, email, title, phone", ws, ["client_id", "email"]);
  if (contacts.length) {
    const clientName = nameMap(await all(db, "clients", "id, name", ws, ["id"]));
    yield {
      name: "contacts.csv",
      chunks: [line(["Client", "Name", "Email", "Title", "Phone"]), ...contacts.map((c) => line([clientName.get(str(c.client_id)) ?? "", str(c.name), str(c.email), str(c.title), str(c.phone)]))],
    };
  }
  const m = input.modules;
  if (m?.invoices || m?.estimates) {
    const clientName = nameMap(await all(db, "clients", "id, name", ws, ["id"]));
    if (m.invoices) {
      const invoices = await all(db, "invoices", "id, number, client_id, issue_date, due_date, state, currency, subject, purchase_order, subtotal_cents, discount_cents, tax_cents, tax2_cents, total_cents, paid_cents, due_cents, sent_at, paid_date", ws, ["issue_date", "number"]);
      const number = new Map(invoices.map((i) => [str(i.id), str(i.number)]));
      yield {
        name: "invoices.csv",
        chunks: [
          line(["Number", "Client", "Issue date", "Due date", "State", "Currency", "Subject", "Purchase order", "Subtotal", "Discount", "Tax", "Second tax", "Total", "Paid", "Due", "Sent", "Paid date"]),
          ...invoices.map((i) => line([str(i.number), clientName.get(str(i.client_id)) ?? "", str(i.issue_date), str(i.due_date), i.state === "closed" ? "written off" : i.state === "open" ? "sent" : str(i.state), str(i.currency), str(i.subject), str(i.purchase_order), money(i.subtotal_cents), money(i.discount_cents), money(i.tax_cents), money(i.tax2_cents), money(i.total_cents), money(i.paid_cents), money(i.due_cents), str(i.sent_at).slice(0, 10), str(i.paid_date)])),
        ],
      };
      const lines = await all(db, "invoice_line_items", "invoice_id, position, kind, description, quantity, unit_price_cents, amount_cents, taxed, taxed2, project_id, revenue_month", ws, ["invoice_id", "position"]);
      yield {
        name: "invoice_lines.csv",
        chunks: [
          line(["Invoice", "Item", "Description", "Quantity", "Unit price", "Amount", "Taxed", "Second tax", "Project", "Revenue month"]),
          ...lines.map((l) => line([number.get(str(l.invoice_id)) ?? "", str(l.kind), str(l.description), str(l.quantity), (Number(l.unit_price_cents) / 100).toFixed(4), money(l.amount_cents), yesNo(l.taxed), yesNo(l.taxed2), projectName.get(str(l.project_id)) ?? "", str(l.revenue_month).slice(0, 7)])),
        ],
      };
      const payments = await all(db, "invoice_payments", "invoice_id, amount_cents, paid_date, note", ws, ["paid_date"]);
      yield {
        name: "invoice_payments.csv",
        chunks: [line(["Invoice", "Amount", "Date received", "Note"]), ...payments.map((x) => line([number.get(str(x.invoice_id)) ?? "", money(x.amount_cents), str(x.paid_date), str(x.note)]))],
      };
    }
    if (m.estimates) {
      const estimates = await all(db, "estimates", "id, number, client_id, issue_date, state, currency, subject, total_cents, decided_by_name, accepted_at, declined_at", ws, ["issue_date", "number"]);
      yield {
        name: "estimates.csv",
        chunks: [
          line(["Number", "Client", "Issue date", "State", "Currency", "Subject", "Total", "Answered by", "Accepted", "Declined"]),
          ...estimates.map((e) => line([str(e.number), clientName.get(str(e.client_id)) ?? "", str(e.issue_date), str(e.state), str(e.currency), str(e.subject), money(e.total_cents), str(e.decided_by_name), str(e.accepted_at).slice(0, 10), str(e.declined_at).slice(0, 10)])),
        ],
      };
    }
  }
  if (m?.expenses) {
    const expenses = await all(db, "expenses", "spent_date, member_id, project_id, category_id, units, amount_cents, billable, notes, receipt_path, invoice_id", ws, ["spent_date"]);
    const categories = nameMap(await all(db, "expense_categories", "id, name", ws, ["id"]));
    yield {
      name: "expenses.csv",
      chunks: [
        line(["Date", "Person", "Client", "Project", "Category", "Units", "Amount", "Billable", "On an invoice", "Receipt", "Notes"]),
        ...expenses.map((x) => line([str(x.spent_date), personName.get(str(x.member_id)) ?? "", projectClient.get(str(x.project_id)) ?? "", projectName.get(str(x.project_id)) ?? "", categories.get(str(x.category_id)) ?? "", str(x.units), money(x.amount_cents), yesNo(x.billable), yesNo(x.invoice_id), yesNo(x.receipt_path), str(x.notes)])),
      ],
    };
  }

  yield { name: "README.txt", chunks: [readme(input)] };
}

function readme(input: ExportInput): string {
  const { workspaceName, owner } = input;
  const lines = [
    `Data export of the workspace "${workspaceName}", made ${new Date().toISOString()}.`,
    "",
    "Each file is a CSV with a header row, UTF-8, lines ending in CRLF. Hours have two decimals;",
    "amounts are in the workspace's currency with two decimals. A cell that starts with =, +, -, @,",
    "a tab or a carriage return has a leading single quote, so a spreadsheet does not run it as a formula.",
    "",
    "clients.csv          Clients, their parent client and whether each is active.",
    "projects.csv         Projects with client, type, budget, dates and whether each is archived.",
    "tasks.csv            Tasks with their task group, description and billable default.",
    "people.csv           People with role, weekly capacity and status. A removed person is listed as",
    "                     \"Removed person\" with no email address; their kept entries refer to that row.",
    owner
      ? "rates.csv            Billable and cost rates per person, from their effective date."
      : "rates.csv            Billable rates per person, from their effective date. Cost rates are for owners only.",
    owner
      ? "time_entries.csv     Every entry: date, client, project, task, person, duration, note, billable, and the billable and cost rate stored on the entry."
      : "time_entries.csv     Every entry: date, client, project, task, person, duration, note, billable, and the billable rate stored on the entry.",
    "retainer_terms.csv   Monthly hours, fee and rollover of each retainer from its start month.",
    "contracts.csv        Contracts with dates, renewal, notice period and responsible person.",
    "billings.csv         Billed amounts per project per month.",
    "teams.csv            Teams with their people and projects.",
    "project_groups.csv   Project groups with their projects.",
    "holidays.csv         The workspace's holidays.",
    ...(input.modules?.invoices ? ["invoices.csv         Invoices; invoice_lines.csv their lines; invoice_payments.csv the payments recorded."] : []),
    ...(input.modules?.estimates ? ["estimates.csv        Estimates and their answers."] : []),
    ...(input.modules?.expenses ? ["expenses.csv         Expenses. Receipt files are not included; open them in the app."] : []),
    "",
    "Not included: Google Calendar data (personal to each person) and assistant conversations (not stored).",
  ];
  return lines.join("\r\n") + "\r\n";
}
