import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { projectMonthFee } from "@/domain/reports/revenue";
import { documentTotals } from "@/domain/invoices/totals";
import { makeDb, type Row, type TestDb } from "./harness";
import { insertEntry, seedTwoWorkspaces, type Fixture } from "./fixtures";

// Invoices, estimates and expenses (migration 0053): modules, roles, totals, locks, revenue,
// public links and the send limit.

let db: TestDb;
let f: Fixture;

beforeEach(async () => {
  db = await makeDb();
  f = await seedTwoWorkspaces(db);
});
afterEach(async () => {
  await db.close();
});

const OFF = /off in this workspace|row-level security|permission denied/;
const NOPE = /row-level security|permission denied|Only an owner or admin/;

async function modules(ws: string, on: boolean) {
  await db.sql("update public.workspaces set invoices_enabled = $2, estimates_enabled = $2, expenses_enabled = $2 where id = $1", [ws, on]);
}

const as = (user: string, query: string, params: unknown[] = []) => db.asUser(user, (sql) => sql(query, params));

async function newInvoice(user: string, extra: Partial<{ discount: number; tax: number; number: string }> = {}): Promise<string> {
  const rows = await as(
    user,
    `insert into public.invoices (workspace_id, client_id, number, issue_date, due_date, discount_percent, tax_percent)
     values ($1, $2, $3, '2026-11-01', '2026-12-01', $4, $5) returning id`,
    [f.a.workspaceId, f.a.clientId, extra.number ?? "", extra.discount ?? null, extra.tax ?? null],
  );
  return rows[0].id as string;
}

async function addLine(user: string, invoice: string, l: { qty: string; price: string; taxed?: boolean; project?: string | null; month?: string | null }) {
  const rows = await as(
    user,
    `insert into public.invoice_line_items (workspace_id, invoice_id, description, quantity, unit_price_cents, taxed, project_id, revenue_month)
     values ($1, $2, 'Work', $3, $4, $5, $6, $7) returning id, amount_cents`,
    [f.a.workspaceId, invoice, l.qty, l.price, l.taxed ?? false, l.project ?? null, l.month ?? null],
  );
  return rows[0] as Row;
}

const invoiceRow = async (id: string) => (await db.sql("select * from public.invoices where id = $1", [id]))[0];

describe("modules", () => {
  it("are off by default, and refuse every write while off", async () => {
    const w = await db.sql("select invoices_enabled, estimates_enabled, expenses_enabled from public.workspaces where id = $1", [f.a.workspaceId]);
    expect(w[0]).toEqual({ invoices_enabled: false, estimates_enabled: false, expenses_enabled: false });
    await expect(newInvoice(f.a.users.owner)).rejects.toThrow(OFF);
    await expect(
      as(f.a.users.owner, "insert into public.estimates (workspace_id, client_id, number, issue_date) values ($1, $2, '', '2026-11-01')", [f.a.workspaceId, f.a.clientId]),
    ).rejects.toThrow(OFF);
    const cat = (await db.sql("select id from public.expense_categories where workspace_id = $1 and name = 'Travel'", [f.a.workspaceId]))[0].id;
    await expect(
      as(f.a.users.member, "insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, amount_cents) values ($1, $2, $3, $4, '2026-11-03', 1000)", [
        f.a.workspaceId, f.a.members.member, f.a.openProjectId, cat,
      ]),
    ).rejects.toThrow(OFF);
  });

  it("are switched only by an owner or admin", async () => {
    for (const role of ["manager", "member"] as const) {
      // The workspaces policy lets only owners and admins update, so the row is not touched.
      await as(f.a.users[role], "update public.workspaces set invoices_enabled = true where id = $1", [f.a.workspaceId]);
      const w = await db.sql("select invoices_enabled from public.workspaces where id = $1", [f.a.workspaceId]);
      expect(w[0].invoices_enabled).toBe(false);
    }
    await as(f.a.users.admin, "update public.workspaces set expenses_enabled = true where id = $1", [f.a.workspaceId]);
    const log = await db.sql("select detail from public.audit_log where workspace_id = $1 and action = 'modules'", [f.a.workspaceId]);
    expect(log[0].detail).toEqual({ invoices: false, estimates: false, expenses: true });
  });

  it("refuse the server functions while off", async () => {
    await modules(f.a.workspaceId, true);
    const inv = await newInvoice(f.a.users.owner);
    await modules(f.a.workspaceId, false);
    for (const q of [
      "select public.delete_invoice($1)",
      "select public.document_token('invoice', $1)",
      "select public.mark_document_sent('invoice', $1)",
      "select public.place_on_invoice($1, '[]', '[]')",
      "select * from public.reserve_document_send('invoice', $1, 'send', '[{\"email\":\"a@example.com\",\"typed\":true}]', 's', 'b', true, false)",
    ]) {
      await expect(as(f.a.users.owner, q, [inv])).rejects.toThrow(/off in this workspace/);
    }
    const job = await db.asService((sql) => sql("select * from public.reserve_document_send_job($1, 'reminder', '[{\"email\":\"a@example.com\"}]', 's', 'b')", [inv]));
    expect(job[0].refusal).toBe("module_off");
  });
});

describe("invoices by role", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  it("lets owners and admins write, and keeps managers and members out", async () => {
    const inv = await newInvoice(f.a.users.admin);
    await addLine(f.a.users.owner, inv, { qty: "2", price: "10000", project: f.a.assignedProjectId, month: "2026-11-01" });
    for (const role of ["manager", "member"] as const) {
      await expect(newInvoice(f.a.users[role])).rejects.toThrow(NOPE);
      expect(await as(f.a.users[role], "select id from public.invoices")).toEqual([]);
      expect(await as(f.a.users[role], "select id from public.invoice_line_items")).toEqual([]);
      const upd = await as(f.a.users[role], "update public.invoices set subject = 'x' where id = $1 returning id", [inv]);
      expect(upd).toEqual([]);
    }
    // A manager reads invoices of projects they manage only when the workspace allows it.
    await db.sql("update public.workspace_billing_settings set managers_read_documents = true where workspace_id = $1", [f.a.workspaceId]);
    expect(await as(f.a.users.manager, "select id from public.invoices")).toHaveLength(1);
    expect(await as(f.a.users.member, "select id from public.invoices")).toEqual([]);
    await expect(newInvoice(f.a.users.manager)).rejects.toThrow(NOPE);
  });

  it("never lets the API role read the public token", async () => {
    await newInvoice(f.a.users.owner);
    await expect(as(f.a.users.owner, "select public_token from public.invoices")).rejects.toThrow(/permission denied/);
    await expect(as(f.a.users.owner, "select * from public.invoices")).rejects.toThrow(/permission denied/);
  });

  it("isolates workspaces", async () => {
    await modules(f.b.workspaceId, true);
    const inv = await newInvoice(f.a.users.owner);
    await db.sql("update public.members set role = 'owner' where id = $1", [f.b.memberId]);
    expect(await as(f.b.userId, "select id from public.invoices where id = $1", [inv])).toEqual([]);
    await expect(
      as(f.b.userId, "insert into public.invoice_line_items (workspace_id, invoice_id, quantity, unit_price_cents) values ($1, $2, 1, 100)", [f.b.workspaceId, inv]),
    ).rejects.toThrow();
    await expect(db.sql("update public.invoices set workspace_id = $2 where id = $1", [inv, f.b.workspaceId])).rejects.toThrow(/another workspace/);
  });
});

describe("numbers and totals", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  it("numbers from the workspace counter and prefix, skipping numbers in use", async () => {
    await db.sql("update public.workspace_billing_settings set invoice_prefix = 'INV-', invoice_next_number = 7 where workspace_id = $1", [f.a.workspaceId]);
    await newInvoice(f.a.users.owner, { number: "INV-8" });
    const a = await newInvoice(f.a.users.owner);
    const b = await newInvoice(f.a.users.owner);
    const c = await newInvoice(f.a.users.owner);
    expect([(await invoiceRow(a)).number, (await invoiceRow(b)).number, (await invoiceRow(c)).number]).toEqual(["INV-7", "INV-9", "INV-10"]);
    await expect(newInvoice(f.a.users.owner, { number: "inv-9" })).rejects.toThrow(/duplicate|unique/);
  });

  it("stores the same totals as the pure function, from the hand-computed case", async () => {
    const inv = await newInvoice(f.a.users.owner, { discount: 10, tax: 8.25 });
    const l1 = await addLine(f.a.users.owner, inv, { qty: "10", price: "15000" });
    const l2 = await addLine(f.a.users.owner, inv, { qty: "1", price: "4999", taxed: true });
    expect([l1.amount_cents, l2.amount_cents].map(Number)).toEqual([150_000, 4999]);
    const r = await invoiceRow(inv);
    const ts = documentTotals([{ amountCents: 150_000, taxed: false, taxed2: false }, { amountCents: 4999, taxed: true, taxed2: false }], { discountPercent: 10, taxPercent: 8.25 });
    expect([r.subtotal_cents, r.discount_cents, r.tax_cents, r.tax2_cents, r.total_cents].map(Number)).toEqual([
      ts.subtotalCents, ts.discountCents, ts.taxCents, ts.tax2Cents, ts.totalCents,
    ]);
    expect(Number(r.total_cents)).toBe(139_870);
    // Changing the percents recomputes.
    await as(f.a.users.owner, "update public.invoices set discount_percent = null where id = $1", [inv]);
    expect(Number((await invoiceRow(inv)).total_cents)).toBe(154_999 + 412); // 4999 x 8.25% = 412.4175
  });

  it("moves open to paid by payments, refuses overpayment, and back to open when a payment goes", async () => {
    const inv = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, inv, { qty: "1", price: "10000" });
    await expect(
      as(f.a.users.owner, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 100, '2026-11-02')", [f.a.workspaceId, inv]),
    ).rejects.toThrow(/Mark this invoice as sent/);
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    expect((await invoiceRow(inv)).state).toBe("open");
    await expect(
      as(f.a.users.owner, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 10001, '2026-11-02')", [f.a.workspaceId, inv]),
    ).rejects.toThrow(/more than the amount due/);
    await expect(
      as(f.a.users.member, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 100, '2026-11-02')", [f.a.workspaceId, inv]),
    ).rejects.toThrow(NOPE);
    await as(f.a.users.admin, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 4000, '2026-11-05')", [f.a.workspaceId, inv]);
    const p2 = await as(f.a.users.admin, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 6000, '2026-11-09') returning id", [f.a.workspaceId, inv]);
    let r = await invoiceRow(inv);
    expect([r.state, Number(r.due_cents), r.paid_date && new Date(r.paid_date as string).toISOString().slice(0, 10)]).toEqual(["paid", 0, "2026-11-09"]);
    await as(f.a.users.admin, "delete from public.invoice_payments where id = $1", [p2[0].id]);
    r = await invoiceRow(inv);
    expect([r.state, Number(r.due_cents), r.paid_date]).toEqual(["open", 6000, null]);
    // Written off, then reopened.
    await as(f.a.users.owner, "update public.invoices set state = 'closed' where id = $1", [inv]);
    await expect(addLine(f.a.users.owner, inv, { qty: "1", price: "1" })).rejects.toThrow(/written off/);
    await as(f.a.users.owner, "update public.invoices set state = 'open' where id = $1", [inv]);
    const events = await db.sql("select event from public.document_events where invoice_id = $1 order by created_at, event", [inv]);
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["created", "marked_sent", "payment", "paid", "payment_deleted", "closed", "reopened"]));
    const audit = await db.sql("select detail from public.audit_log where entity = 'invoice' and entity_id = $1 and action = 'state'", [inv]);
    expect(audit.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(audit)).not.toMatch(/cents|amount/);
  });
});

describe("billed entries and expenses", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  it("locks billed entries while the invoice is sent, shows why, and releases them on removal or deletion", async () => {
    const [t1] = f.a.taskIds;
    const e = await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: f.a.openProjectId, taskId: t1, date: "2026-11-03", minutes: 90 });
    const inv = await newInvoice(f.a.users.owner);
    const line = await addLine(f.a.users.owner, inv, { qty: "1.5", price: "15000", project: f.a.openProjectId, month: "2026-11-01" });
    await expect(as(f.a.users.manager, "select public.place_on_invoice($1, $2, '[]')", [inv, JSON.stringify([{ entry_id: e, line_item_id: line.id }])])).rejects.toThrow(NOPE);
    await as(f.a.users.owner, "select public.place_on_invoice($1, $2, '[]')", [inv, JSON.stringify([{ entry_id: e, line_item_id: line.id }])]);
    // Placed twice: refused.
    const inv2 = await newInvoice(f.a.users.owner);
    const line2 = await addLine(f.a.users.owner, inv2, { qty: "1", price: "1" });
    await expect(as(f.a.users.owner, "select public.place_on_invoice($1, $2, '[]')", [inv2, JSON.stringify([{ entry_id: e, line_item_id: line2.id }])])).rejects.toThrow();

    // Draft: still editable.
    await as(f.a.users.member, "update public.time_entries set note = 'draft edit' where id = $1", [e]);
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    await expect(as(f.a.users.member, "update public.time_entries set minutes = 30 where id = $1", [e])).rejects.toThrow(/billed on invoice/);
    await expect(as(f.a.users.owner, "delete from public.time_entries where id = $1", [e])).rejects.toThrow(/billed on invoice/);
    const marks = await as(f.a.users.member, "select * from public.entry_invoice_marks($1, $2)", [f.a.workspaceId, [e]]);
    expect(marks[0]).toMatchObject({ entry_id: e, invoice_id: null, state: "open" });

    // Removing it from the invoice (owner or admin) releases it.
    await expect(as(f.a.users.member, "delete from public.invoice_time_entries where entry_id = $1 returning entry_id", [e])).resolves.toEqual([]);
    await as(f.a.users.admin, "delete from public.invoice_time_entries where entry_id = $1", [e]);
    await as(f.a.users.member, "update public.time_entries set minutes = 30 where id = $1", [e]);

    // Placed again, then the sent invoice is deleted with its number: released.
    const line3 = await addLine(f.a.users.owner, inv, { qty: "1", price: "1", project: f.a.openProjectId });
    await as(f.a.users.owner, "select public.place_on_invoice($1, $2, '[]')", [inv, JSON.stringify([{ entry_id: e, line_item_id: line3.id }])]);
    await expect(as(f.a.users.owner, "select public.delete_invoice($1)", [inv])).rejects.toThrow(/Type the invoice number/);
    await expect(as(f.a.users.owner, "delete from public.invoices where id = $1", [inv])).rejects.toThrow(/Only a draft/);
    const num = (await invoiceRow(inv)).number;
    await as(f.a.users.owner, "select public.delete_invoice($1, $2)", [inv, num]);
    expect(await db.sql("select * from public.invoice_time_entries where entry_id = $1", [e])).toEqual([]);
    await as(f.a.users.member, "update public.time_entries set minutes = 45 where id = $1", [e]);
  });

  it("keeps expenses to their person, a manager's projects and owners and admins, with units, locks and the receipt column closed", async () => {
    const cats = await db.sql("select id, name from public.expense_categories where workspace_id = $1", [f.a.workspaceId]);
    const travel = cats.find((c) => c.name === "Travel")!.id;
    const miles = cats.find((c) => c.name === "Mileage")!.id;
    const own = await as(
      f.a.users.member,
      "insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, amount_cents) values ($1, $2, $3, $4, '2026-11-03', 12050) returning id",
      [f.a.workspaceId, f.a.members.member, f.a.assignedProjectId, travel],
    );
    const mile = await as(
      f.a.users.member,
      "insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, units, amount_cents) values ($1, $2, $3, $4, '2026-11-04', 42.5, 0) returning amount_cents, unit_price_cents",
      [f.a.workspaceId, f.a.members.member, f.a.assignedProjectId, miles],
    );
    expect([Number(mile[0].amount_cents), Number(mile[0].unit_price_cents)]).toEqual([2975, 70]); // 42.5 x 70
    // Someone else's expense: refused for a member.
    await expect(
      as(f.a.users.member, "insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, amount_cents) values ($1, $2, $3, $4, '2026-11-03', 100)", [
        f.a.workspaceId, f.a.members.admin, f.a.openProjectId, travel,
      ]),
    ).rejects.toThrow(NOPE);
    await db.sql(
      "insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, amount_cents) values ($1, $2, $3, $4, '2026-11-05', 5000)",
      [f.a.workspaceId, f.a.members.admin, f.a.openProjectId, travel],
    );
    expect(await as(f.a.users.member, "select id from public.expenses")).toHaveLength(2);
    expect(await as(f.a.users.manager, "select id from public.expenses")).toHaveLength(2); // the managed project's
    expect(await as(f.a.users.admin, "select id from public.expenses")).toHaveLength(3);
    // The receipt and invoice columns are the server's.
    await expect(as(f.a.users.member, "update public.expenses set receipt_path = 'x' where id = $1", [own[0].id])).rejects.toThrow(/permission denied/);
    await expect(as(f.a.users.owner, "update public.expenses set invoice_id = null where id = $1", [own[0].id])).rejects.toThrow(/permission denied/);
    // Closed month.
    await db.sql("insert into public.month_locks (workspace_id, month) values ($1, '2026-11-01')", [f.a.workspaceId]);
    await expect(as(f.a.users.member, "update public.expenses set notes = 'late' where id = $1", [own[0].id])).rejects.toThrow(/month_locked/);
    await expect(as(f.a.users.owner, "delete from public.expenses where id = $1", [own[0].id])).rejects.toThrow(/month_locked/);
  });
});

describe("revenue", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  const billing = async (project: string, month: string) =>
    (await db.sql("select amount_cents, typed_cents, invoiced_cents from public.project_billings where project_id = $1 and month = $2", [project, month]))[0] ?? null;

  it("counts a sent invoice before the typed amount and the standing fee, and only while Invoices is on", async () => {
    const p = f.a.assignedProjectId;
    await as(f.a.users.admin, "insert into public.project_billings (workspace_id, project_id, month, amount_cents) values ($1, $2, '2026-11-01', 450000)", [f.a.workspaceId, p]);
    const inv = await newInvoice(f.a.users.owner, { discount: 10 });
    await addLine(f.a.users.owner, inv, { qty: "1", price: "500000", project: p, month: "2026-11-01" });
    await addLine(f.a.users.owner, inv, { qty: "1", price: "4999", project: p, month: "2026-11-01", taxed: true });
    // A draft does not count.
    expect(await billing(p, "2026-11-01")).toEqual({ amount_cents: 450000, typed_cents: 450000, invoiced_cents: null });
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    // 500000 x 0.9 + 4999 x 0.9 (4499.1 -> 4499) = 454499; taxes are not revenue.
    expect(await billing(p, "2026-11-01")).toEqual({ amount_cents: 454499, typed_cents: 450000, invoiced_cents: 454499 });
    // A typed change keeps the invoiced amount in front.
    await as(f.a.users.admin, "update public.project_billings set amount_cents = 1 where project_id = $1 and month = '2026-11-01'", [p]);
    expect(await billing(p, "2026-11-01")).toEqual({ amount_cents: 454499, typed_cents: 1, invoiced_cents: 454499 });
    // Removing the typed amount keeps the invoiced one.
    await as(f.a.users.admin, "delete from public.project_billings where project_id = $1 and month = '2026-11-01'", [p]);
    expect(await billing(p, "2026-11-01")).toEqual({ amount_cents: 454499, typed_cents: null, invoiced_cents: 454499 });
    // Invoices off: the invoiced amount stops counting; on again: back.
    await modules(f.a.workspaceId, false);
    expect(await billing(p, "2026-11-01")).toBeNull();
    await modules(f.a.workspaceId, true);
    expect(await billing(p, "2026-11-01")).toEqual({ amount_cents: 454499, typed_cents: null, invoiced_cents: 454499 });
    // Back to draft: gone again.
    await as(f.a.users.owner, "update public.invoices set state = 'draft' where id = $1", [inv]);
    expect(await billing(p, "2026-11-01")).toBeNull();
  });

  it("returns months to the typed amount when a sent invoice is deleted", async () => {
    const p = f.a.openProjectId;
    await as(f.a.users.admin, "insert into public.project_billings (workspace_id, project_id, month, amount_cents) values ($1, $2, '2026-10-01', 7000)", [f.a.workspaceId, p]);
    const inv = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, inv, { qty: "2", price: "5000", project: p, month: "2026-10-01" });
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    expect(Number((await billing(p, "2026-10-01")).amount_cents)).toBe(10_000);
    await as(f.a.users.owner, "select public.delete_invoice($1, $2)", [inv, (await invoiceRow(inv)).number]);
    expect(await billing(p, "2026-10-01")).toEqual({ amount_cents: 7000, typed_cents: 7000, invoiced_cents: null });
  });

  it("has the same precedence in SQL and TypeScript", async () => {
    const cases: [string, number | null, number | null, number | null, number | null][] = [
      ["retainer", 520000, 450000, 500000, null],
      ["retainer", null, 450000, 500000, null],
      ["retainer", null, null, 500000, null],
      ["retainer", null, null, null, null],
      ["hourly", null, null, null, 22500],
      ["hourly", 0, 20000, null, 22500],
      ["fixed_fee", null, 1200000, null, null],
      ["fixed_fee", null, null, null, null],
      ["internal", null, null, null, null],
    ];
    for (const [type, invoiced, typed, standing, rate] of cases) {
      const sql = (await db.sql("select * from app.project_month_fee($1::public.project_type, $2, $3, $4, $5)", [type, invoiced, typed, standing, rate]))[0];
      const ts = projectMonthFee({ type: type as "retainer", invoicedCents: invoiced, billedCents: typed, standingFeeCents: standing, billableCentMinutes: rate === null ? null : rate * 60 });
      expect({ cents: sql.fee_cents === null ? null : Number(sql.fee_cents), source: sql.source }, `${type} ${invoiced} ${typed} ${standing} ${rate}`).toEqual(ts);
    }
  });
});

describe("public links, estimates and sending", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  it("serves a sent document by its token only, counts views, and hides it when the module is off", async () => {
    const inv = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, inv, { qty: "1", price: "10000" });
    const token = (await as(f.a.users.owner, "select public.document_token('invoice', $1) as t", [inv]))[0].t as string;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await expect(as(f.a.users.member, "select public.document_token('invoice', $1)", [inv])).rejects.toThrow(/Only an owner or admin/);
    await expect(as(f.a.users.owner, "select public.public_document('invoice', $1)", [token])).rejects.toThrow(/permission denied/);
    const svc = (q: string, p: unknown[]) => db.asService((sql) => sql(q, p));
    expect((await svc("select public.public_document('invoice', $1) as d", [token]))[0].d).toBeNull(); // a draft
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    const doc = (await svc("select public.public_document('invoice', $1) as d", [token]))[0].d as Record<string, unknown>;
    expect(doc).toMatchObject({ number: expect.any(String), total_cents: 10000 });
    expect(JSON.stringify(doc)).not.toMatch(/cost|margin/);
    expect((await svc("select public.public_document('invoice', $1) as d", [token.replace(/.$/, (c) => (c === "0" ? "1" : "0"))]))[0].d).toBeNull();
    expect((await svc("select public.public_document('invoice', 'x') as d", []))[0].d).toBeNull();
    expect((await svc("select public.public_document('estimate', $1) as d", [token]))[0].d).toBeNull();
    await svc("select public.public_document('invoice', $1, false)", [token]);
    expect((await invoiceRow(inv)).view_count).toBe(1);
    // Rotating the token stops the old link.
    await as(f.a.users.owner, "select public.rotate_document_token('invoice', $1)", [inv]);
    expect((await svc("select public.public_document('invoice', $1) as d", [token]))[0].d).toBeNull();
    const fresh = (await as(f.a.users.owner, "select public.document_token('invoice', $1) as t", [inv]))[0].t;
    await modules(f.a.workspaceId, false);
    expect((await svc("select public.public_document('invoice', $1) as d", [fresh]))[0].d).toBeNull();
  });

  it("accepts or declines a sent estimate once, with the typed name and a hashed address", async () => {
    const e = (await as(f.a.users.owner, "insert into public.estimates (workspace_id, client_id, number, issue_date) values ($1, $2, '', '2026-11-01') returning id", [f.a.workspaceId, f.a.clientId]))[0].id;
    await as(f.a.users.owner, "insert into public.estimate_line_items (workspace_id, estimate_id, quantity, unit_price_cents) values ($1, $2, 3, 25000)", [f.a.workspaceId, e]);
    expect(Number((await db.sql("select total_cents from public.estimates where id = $1", [e]))[0].total_cents)).toBe(75_000);
    const token = (await as(f.a.users.owner, "select public.document_token('estimate', $1) as t", [e]))[0].t;
    const decide = (d: string, name: string) => db.asService((sql) => sql("select public.decide_estimate($1, $2, $3, '203.0.113.9') as r", [token, d, name]));
    expect((await decide("accepted", "Pat"))[0].r).toBe("invalid"); // a draft has no public page
    await as(f.a.users.owner, "select public.mark_document_sent('estimate', $1)", [e]);
    expect((await decide("accepted", " "))[0].r).toBe("name");
    expect((await decide("accepted", "Pat Client"))[0].r).toBe("accepted");
    expect((await decide("declined", "Someone"))[0].r).toBe("decided");
    const row = (await db.sql("select state, decided_by_name, decided_ip_hash from public.estimates where id = $1", [e]))[0];
    expect(row.state).toBe("accepted");
    expect(row.decided_by_name).toBe("Pat Client");
    expect(row.decided_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.decided_ip_hash).not.toContain("203.0.113.9");
    await expect(as(f.a.users.owner, "insert into public.estimate_line_items (workspace_id, estimate_id, quantity, unit_price_cents) values ($1, $2, 1, 1)", [f.a.workspaceId, e])).rejects.toThrow(/accepted/);
  });

  it("holds sends to the workspace's and the installation's daily limits, whatever the caller passes", async () => {
    await db.sql("update public.workspace_billing_settings set daily_send_limit = 3 where workspace_id = $1", [f.a.workspaceId]);
    await db.sql("insert into public.client_contacts (workspace_id, client_id, name, email) values ($1, $2, 'Pat', 'pat@example.com')", [f.a.workspaceId, f.a.clientId]);
    const inv = await newInvoice(f.a.users.owner);
    const typed = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ email: `p${i}@example.com`, typed: true })));
    const send = (user: string, recipients: string, kind = "send", copy = false) =>
      as(user, "select * from public.reserve_document_send('invoice', $1, $2, $3, 'Subject', 'Body', true, $4)", [inv, kind, recipients, copy]);
    const first = await send(f.a.users.owner, typed(2));
    expect(first[0].refusal).toBeNull();
    expect((await send(f.a.users.owner, typed(2)))[0].refusal).toBe("workspace");
    // The copy to the sender counts too.
    expect((await send(f.a.users.owner, typed(1), "send", true))[0].refusal).toBe("workspace");
    await db.asService((sql) => sql("select public.finish_document_send($1, 'sent', null)", [first[0].id]));
    expect((await invoiceRow(inv)).state).toBe("open");
    // Members and managers are refused, also with the manager setting on.
    await db.sql("update public.workspace_billing_settings set managers_read_documents = true where workspace_id = $1", [f.a.workspaceId]);
    for (const role of ["member", "manager"] as const) {
      await expect(send(f.a.users[role], typed(1))).rejects.toThrow(/Only an owner or admin/);
    }
    // No argument carries a limit: the old nine-argument form does not exist.
    await expect(
      as(f.a.users.owner, "select * from public.reserve_document_send('invoice', $1, 'send', $2, 's', 'b', true, false, 100000)", [inv, typed(1)]),
    ).rejects.toThrow(/does not exist/);
    expect((await send(f.a.users.owner, typed(1)))[0].refusal).toBeNull();
    // The installation limit lives where the API role cannot change it.
    await expect(as(f.a.users.owner, "select public.sync_document_send_limit(100000)")).rejects.toThrow(/permission denied/);
    await expect(as(f.a.users.owner, "update app.install_settings set document_emails_per_day = 100000")).rejects.toThrow(/permission denied/);
    await db.sql("update public.workspace_billing_settings set daily_send_limit = 500 where workspace_id = $1", [f.a.workspaceId]);
    await db.asService((sql) => sql("select public.sync_document_send_limit(3)"));
    expect((await send(f.a.users.owner, typed(1)))[0].refusal).toBe("installation");
  });

  it("refuses recipients outside the rules and documents in the wrong state", async () => {
    await db.sql("insert into public.client_contacts (workspace_id, client_id, name, email) values ($1, $2, 'Pat', 'pat@example.com')", [f.a.workspaceId, f.a.clientId]);
    const inv = await newInvoice(f.a.users.owner);
    const send = (recipients: unknown, kind = "send", subject = "Subject") =>
      as(f.a.users.owner, "select * from public.reserve_document_send('invoice', $1, $2, $3, $4, 'Body', true, false)", [inv, kind, JSON.stringify(recipients), subject]);
    expect((await send([{ email: "pat@example.com" }]))[0].refusal).toBeNull(); // a saved contact
    expect((await send([{ email: "PAT@example.com" }]))[0].refusal).toBeNull();
    expect((await send([{ email: "stranger@example.com" }]))[0].refusal).toBe("recipients"); // neither saved nor typed
    expect((await send([{ email: "not an address", typed: true }]))[0].refusal).toBe("recipients");
    expect((await send([{ email: "a@example.com>, <evil@example.com", typed: true }]))[0].refusal).toBe("recipients");
    expect((await send([]))[0].refusal).toBe("recipients");
    expect((await send(Array.from({ length: 11 }, (_, i) => ({ email: `p${i}@example.com`, typed: true }))))[0].refusal).toBe("recipients");
    expect((await send({ email: "pat@example.com" }))[0].refusal).toBe("recipients");
    expect((await send([{ email: "pat@example.com" }], "send", "x".repeat(201)))[0].refusal).toBe("text");
    expect((await send([{ email: "pat@example.com" }], "thank_you"))[0].refusal).toBe("state"); // not paid
    expect((await send([{ email: "pat@example.com" }], "reminder"))[0].refusal).toBe("state"); // a draft
    // Stored recipients keep only the name and address.
    const m = await db.sql("select recipients from public.document_messages where invoice_id = $1 order by created_at limit 1", [inv]);
    void m;
    expect((await db.sql("select recipients from public.document_messages where invoice_id = $1 order by created_at limit 1", [inv]))[0].recipients).toEqual([{ name: "", email: "pat@example.com" }]);
  });

});

describe("expense billable flag", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  async function add(user: string, member: string, project: string, billable: boolean) {
    const travel = (await db.sql("select id from public.expense_categories where workspace_id = $1 and name = 'Travel'", [f.a.workspaceId]))[0].id;
    const rows = await as(
      user,
      "insert into public.expenses (workspace_id, member_id, project_id, category_id, spent_date, amount_cents, billable) values ($1, $2, $3, $4, '2026-11-03', 1000, $5) returning id, billable",
      [f.a.workspaceId, member, project, travel, billable],
    );
    return rows[0] as { id: string; billable: boolean };
  }

  it("follows the entry rule: members get the default and cannot flip it; owners, admins and managing managers set it", async () => {
    // A member: false is replaced by the default on insert, and a flip on update is ignored.
    const mine = await add(f.a.users.member, f.a.members.member, f.a.assignedProjectId, false);
    expect(mine.billable).toBe(true);
    await as(f.a.users.member, "update public.expenses set billable = false where id = $1", [mine.id]);
    expect((await db.sql("select billable from public.expenses where id = $1", [mine.id]))[0].billable).toBe(true);
    // A member with the manager flag on a project is not trusted: the flag needs the manager role.
    await db.sql("insert into public.project_members (project_id, member_id, workspace_id, is_manager) values ($1, $2, $3, true)", [f.a.openProjectId, f.a.members.member, f.a.workspaceId]);
    const flagged = await add(f.a.users.member, f.a.members.member, f.a.openProjectId, false);
    expect(flagged.billable).toBe(true);
    await as(f.a.users.member, "update public.expenses set billable = false where id = $1", [flagged.id]);
    expect((await db.sql("select billable from public.expenses where id = $1", [flagged.id]))[0].billable).toBe(true);
    // A manager-role person who manages the project, an admin and an owner set it.
    const byManager = await add(f.a.users.manager, f.a.members.member, f.a.assignedProjectId, false);
    expect(byManager.billable).toBe(false);
    await as(f.a.users.manager, "update public.expenses set billable = true where id = $1", [byManager.id]);
    expect((await db.sql("select billable from public.expenses where id = $1", [byManager.id]))[0].billable).toBe(true);
    for (const role of ["admin", "owner"] as const) {
      const x = await add(f.a.users[role], f.a.members.member, f.a.openProjectId, false);
      expect(x.billable).toBe(false);
    }
    // A manager on a project they do not manage is not trusted (and may not add for others there).
    const own = await add(f.a.users.manager, f.a.members.manager, f.a.openProjectId, false);
    expect(own.billable).toBe(true);
  });

  it("is never billable on internal or time-off projects", async () => {
    const internal = (await db.sql("insert into public.projects (workspace_id, client_id, name, type, open_to_all) values ($1, $2, 'Admin', 'internal', true) returning id", [f.a.workspaceId, f.a.clientId]))[0].id as string;
    expect((await add(f.a.users.owner, f.a.members.owner, internal, true)).billable).toBe(false);
    expect((await add(f.a.users.member, f.a.members.member, internal, true)).billable).toBe(false);
  });
});

describe("automatic sends go only to addresses an owner or admin chose (0055)", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  const job = (inv: string, kind: string, recipients: unknown) =>
    db.asService((sql) => sql("select * from public.reserve_document_send_job($1, $2, $3, 's', 'b')", [inv, kind, JSON.stringify(recipients)]));
  const chosen = async (inv: string, kind: string) =>
    ((await db.asService((sql) => sql("select public.invoice_chosen_recipients($1, $2) as r", [inv, kind])))[0].r as string[]);

  it("reminds only the addresses of the last owner or admin send, whatever a manager does to contacts", async () => {
    await db.sql("insert into public.client_contacts (workspace_id, client_id, name, email) values ($1, $2, 'Pat', 'pat@example.com')", [f.a.workspaceId, f.a.clientId]);
    const inv = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, inv, { qty: "1", price: "1000" });
    const sent = await as(f.a.users.admin, "select * from public.reserve_document_send('invoice', $1, 'send', '[{\"email\":\"pat@example.com\"}]', 's', 'b', true, false)", [inv]);
    await db.asService((sql) => sql("select public.finish_document_send($1, 'sent', null)", [sent[0].id]));
    // A manager changes the contact's address and adds another contact.
    await as(f.a.users.manager, "update public.client_contacts set email = 'attacker@example.com' where email = 'pat@example.com'");
    await as(f.a.users.manager, "insert into public.client_contacts (workspace_id, client_id, name, email) values ($1, $2, 'New', 'new@example.com')", [f.a.workspaceId, f.a.clientId]);
    expect((await db.sql("select email from public.client_contacts where client_id = $1 order by email", [f.a.clientId])).map((r) => r.email)).toEqual(["attacker@example.com", "new@example.com"]);
    expect(await chosen(inv, "reminder")).toEqual(["pat@example.com"]);
    expect((await job(inv, "reminder", [{ email: "attacker@example.com" }]))[0].refusal).toBe("not_chosen");
    expect((await job(inv, "reminder", [{ email: "new@example.com" }]))[0].refusal).toBe("not_chosen");
    expect((await job(inv, "reminder", [{ email: "pat@example.com" }, { email: "new@example.com" }]))[0].refusal).toBe("not_chosen");
    expect((await job(inv, "reminder", [{ email: "pat@example.com" }]))[0].refusal).toBeNull();
    // A send by a manager never counts as chosen (managers cannot send; a row with a manager as sender is ignored).
    await db.sql("insert into public.document_messages (workspace_id, invoice_id, kind, recipients, subject, body, sent_by, status) values ($1, $2, 'send', '[{\"email\":\"attacker@example.com\"}]', 's', 'b', $3, 'sent')", [f.a.workspaceId, inv, f.a.members.manager]);
    expect(await chosen(inv, "reminder")).toEqual(["pat@example.com"]);
  });

  it("sends a recurring invoice only to its schedule's addresses, and has nothing to send to without them", async () => {
    await db.sql("insert into public.client_contacts (workspace_id, client_id, name, email) values ($1, $2, 'Pat', 'pat@example.com')", [f.a.workspaceId, f.a.clientId]);
    const sched = (await db.sql(
      "insert into public.recurring_invoices (workspace_id, client_id, mode, project_id, frequency, anchor_on, next_on, auto_send, recipients) values ($1, $2, 'retainer', $3, 'monthly', '2026-11-01', '2026-11-01', true, '[{\"email\":\"pat@example.com\"}]') returning id",
      [f.a.workspaceId, f.a.clientId, f.a.assignedProjectId],
    ))[0].id;
    const inv = (await db.sql("insert into public.invoices (workspace_id, client_id, number, issue_date, due_date, recurring_id, kind) values ($1, $2, '', '2026-11-01', '2026-12-01', $3, 'recurring') returning id", [f.a.workspaceId, f.a.clientId, sched]))[0].id as string;
    await db.sql("insert into public.invoice_line_items (workspace_id, invoice_id, quantity, unit_price_cents) values ($1, $2, 1, 500000)", [f.a.workspaceId, inv]);
    await as(f.a.users.manager, "update public.client_contacts set email = 'attacker@example.com' where email = 'pat@example.com'");
    expect((await job(inv, "send", [{ email: "attacker@example.com" }]))[0].refusal).toBe("not_chosen");
    expect((await job(inv, "send", [{ email: "pat@example.com" }]))[0].refusal).toBeNull();
    // An invoice the schedule did not make has no chosen addresses for a send.
    const other = await newInvoice(f.a.users.owner);
    expect(await chosen(other, "send")).toEqual([]);
    expect((await job(other, "send", [{ email: "pat@example.com" }]))[0].refusal).toBe("not_chosen");
  });

  it("raises one in-app notice to owners and admins when nothing was sent", async () => {
    const inv = await newInvoice(f.a.users.owner);
    await db.asService((sql) => sql("select public.raise_invoice_notice($1, 'Reminder not sent', 'No address left.', '2026-12-01')", [inv]));
    await db.asService((sql) => sql("select public.raise_invoice_notice($1, 'Reminder not sent', 'No address left.', '2026-12-01')", [inv]));
    const n = await db.sql("select id, kind, invoice_id from public.notices where invoice_id = $1", [inv]);
    expect(n).toHaveLength(1);
    const readers = await db.sql("select m.role, r.email_status from public.notice_reads r join public.members m on m.id = r.member_id where r.notice_id = $1 order by m.role", [n[0].id]);
    expect(readers.map((r) => r.role).sort()).toEqual(["admin", "owner"]);
    expect(readers.every((r) => r.email_status === "skipped")).toBe(true);
    await expect(as(f.a.users.owner, "select public.raise_invoice_notice($1, 't', 'b', '2026-12-01')", [inv])).rejects.toThrow(/permission denied/);
  });
});

describe("the functions a signed-in owner or admin calls (0056)", () => {
  beforeEach(() => modules(f.a.workspaceId, true));

  it("creates an invoice from time with its lines and placed entries, and lists what is left", async () => {
    const [t1] = f.a.taskIds;
    await db.sql("insert into public.member_rates (workspace_id, member_id, kind, cents, effective_from) values ($1, $2, 'billable', 15000, '2026-01-01')", [f.a.workspaceId, f.a.members.member]);
    const e1 = await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: f.a.openProjectId, taskId: t1, date: "2026-11-03", minutes: 90 });
    const e2 = await insertEntry(db, { workspaceId: f.a.workspaceId, memberId: f.a.members.member, projectId: f.a.openProjectId, taskId: t1, date: "2026-11-04", minutes: 30 });
    const left = await as(f.a.users.admin, "select * from public.uninvoiced_entries($1, $2, '2026-11-01', '2026-11-30')", [f.a.workspaceId, [f.a.openProjectId]]);
    expect(left.map((r) => [r.minutes, r.rate_cents])).toEqual([[90, 15000], [30, 15000]]);
    const payload = {
      client_id: f.a.clientId, number: "", issue_date: "2026-12-01", due_date: "2026-12-31", payment_term: "net_30", kind: "time",
      period_start: "2026-11-01", period_end: "2026-11-30",
      lines: [{ kind: "Service", description: "A open", quantity: "2", unit_price_cents: "15000", project_id: f.a.openProjectId, revenue_month: "2026-11-01", source: "time", entry_ids: [e1, e2], expense_ids: [] }],
    };
    const id = (await as(f.a.users.admin, "select public.create_invoice($1, $2) as id", [f.a.workspaceId, JSON.stringify(payload)]))[0].id as string;
    expect(Number((await invoiceRow(id)).total_cents)).toBe(30_000);
    expect((await db.sql("select entry_id from public.invoice_time_entries where invoice_id = $1 order by entry_id", [id])).length).toBe(2);
    expect(await as(f.a.users.admin, "select * from public.uninvoiced_entries($1, $2, '2026-11-01', '2026-11-30')", [f.a.workspaceId, [f.a.openProjectId]])).toEqual([]);
    await expect(as(f.a.users.manager, "select public.create_invoice($1, $2)", [f.a.workspaceId, JSON.stringify(payload)])).rejects.toThrow(NOPE);
    await modules(f.a.workspaceId, false);
    await expect(as(f.a.users.admin, "select public.create_invoice($1, $2)", [f.a.workspaceId, JSON.stringify({ ...payload, lines: [] })])).rejects.toThrow(/off in this workspace/);
  });

  it("saves the lines of an invoice and an estimate in order, adding, changing and removing", async () => {
    const inv = await newInvoice(f.a.users.owner);
    const a = await addLine(f.a.users.owner, inv, { qty: "1", price: "1000" });
    await addLine(f.a.users.owner, inv, { qty: "1", price: "2000" });
    await as(f.a.users.admin, "select public.save_document_lines('invoice', $1, $2)", [inv, JSON.stringify([
      { quantity: "3", unit_price_cents: "500", description: "New first" },
      { id: a.id, quantity: "2", unit_price_cents: "1000", description: "Changed" },
    ])]);
    const lines = await db.sql("select description, amount_cents from public.invoice_line_items where invoice_id = $1 order by position", [inv]);
    expect(lines.map((l) => [l.description, Number(l.amount_cents)])).toEqual([["New first", 1500], ["Changed", 2000]]);
    expect(Number((await invoiceRow(inv)).total_cents)).toBe(3500);
    const est = (await as(f.a.users.owner, "insert into public.estimates (workspace_id, client_id, number, issue_date) values ($1, $2, '', '2026-11-01') returning id", [f.a.workspaceId, f.a.clientId]))[0].id;
    await as(f.a.users.owner, "select public.save_document_lines('estimate', $1, $2)", [est, JSON.stringify([{ quantity: "4", unit_price_cents: "2500", description: "Audit" }])]);
    expect(Number((await db.sql("select total_cents from public.estimates where id = $1", [est]))[0].total_cents)).toBe(10_000);
    // A manager cannot see the invoice, so the function does not find it and changes nothing.
    await expect(as(f.a.users.manager, "select public.save_document_lines('invoice', $1, '[]')", [inv])).rejects.toThrow(/no longer exists/);
    expect((await db.sql("select count(*)::int as n from public.invoice_line_items where invoice_id = $1", [inv]))[0].n).toBe(2);
  });

  it("turns an accepted estimate into a draft invoice once, linked to a project of the client", async () => {
    const est = (await as(f.a.users.owner, "insert into public.estimates (workspace_id, client_id, number, issue_date) values ($1, $2, '', '2026-11-01') returning id", [f.a.workspaceId, f.a.clientId]))[0].id as string;
    await as(f.a.users.owner, "select public.save_document_lines('estimate', $1, $2)", [est, JSON.stringify([{ quantity: "1", unit_price_cents: "800000", description: "Build" }])]);
    await expect(as(f.a.users.owner, "select public.convert_estimate($1, '2026-12-01', '2026-12-31')", [est])).rejects.toThrow(/Only an accepted estimate/);
    await as(f.a.users.owner, "select public.mark_document_sent('estimate', $1)", [est]);
    await as(f.a.users.owner, "update public.estimates set state = 'accepted' where id = $1", [est]);
    await expect(as(f.a.users.manager, "select public.convert_estimate($1, '2026-12-01', '2026-12-31')", [est])).rejects.toThrow(/Only an owner or admin/);
    await expect(as(f.a.users.owner, "select public.convert_estimate($1, '2026-12-01', '2026-12-31', $2)", [est, f.b.projectId])).rejects.toThrow(/project of this client/);
    const id = (await as(f.a.users.admin, "select public.convert_estimate($1, '2026-12-01', '2026-12-31', $2) as id", [est, f.a.openProjectId]))[0].id as string;
    const r = await invoiceRow(id);
    expect([r.state, r.kind, Number(r.total_cents), r.estimate_id]).toEqual(["draft", "estimate", 800_000, est]);
    expect((await db.sql("select project_id, revenue_month from public.invoice_line_items where invoice_id = $1", [id]))[0].project_id).toBe(f.a.openProjectId);
    await expect(as(f.a.users.admin, "select public.convert_estimate($1, '2026-12-01', '2026-12-31')", [est])).rejects.toThrow(/already has an invoice/);
    const ev = await db.sql("select event from public.document_events where estimate_id = $1 and event = 'converted'", [est]);
    expect(ev).toHaveLength(1);
  });
});

describe("the daily job with Invoices off", () => {
  it("finds no reminders or thank-you notes in a workspace whose module is off, and finds them when on", async () => {
    await modules(f.a.workspaceId, true);
    const inv = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, inv, { qty: "1", price: "1000" });
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    await as(f.a.users.owner, "update public.invoices set reminder_days = 1 where id = $1", [inv]);
    const due = () => db.asService((sql) => sql("select * from public.due_invoice_messages('2027-01-15')"));
    expect((await due()).map((r) => r.invoice_id)).toContain(inv);
    await modules(f.a.workspaceId, false);
    expect((await due()).map((r) => r.invoice_id)).not.toContain(inv);
  });
});

describe("no statement without a WHERE clause (Supabase safeupdate)", () => {
  it("has no DELETE or UPDATE without WHERE in the functions this work defines", async () => {
    const rows = await db.sql(`
      select p.proname, pg_get_functiondef(p.oid) as def
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'app') and p.prokind = 'f'
         and (p.proname like '%invoice%' or p.proname like '%estimate%' or p.proname like '%document%' or p.proname like '%expense%' or p.proname like '%billing%')`);
    const bad: string[] = [];
    for (const r of rows) {
      const statements = String(r.def).split(";");
      for (const st of statements) {
        if (/\b(delete\s+from|update)\s+[\w."]+/i.test(st) && /^\s*(delete|update)\b/im.test(st.trim()) && !/\bwhere\b/i.test(st) && !/\bset_config\b/i.test(st)) bad.push(`${r.proname}: ${st.trim().slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("deleting an invoice with payments (0060)", () => {
  it("deletes a sent invoice that has payments, with its number, and returns its months to the typed amounts", async () => {
    await modules(f.a.workspaceId, true);
    const inv = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, inv, { qty: "1", price: "10000", project: f.a.openProjectId, month: "2026-11-01" });
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [inv]);
    await as(f.a.users.owner, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 4000, '2026-11-20')", [f.a.workspaceId, inv]);
    const number = (await invoiceRow(inv)).number;
    await as(f.a.users.admin, "select public.delete_invoice($1, $2)", [inv, number]);
    expect(await db.sql("select id from public.invoices where id = $1", [inv])).toEqual([]);
    expect(await db.sql("select * from public.project_billings where project_id = $1 and month = '2026-11-01'", [f.a.openProjectId])).toEqual([]);
    // As the service role too (the seed and the jobs).
    const other = await newInvoice(f.a.users.owner);
    await addLine(f.a.users.owner, other, { qty: "1", price: "500" });
    await as(f.a.users.owner, "select public.mark_document_sent('invoice', $1)", [other]);
    await as(f.a.users.owner, "insert into public.invoice_payments (workspace_id, invoice_id, amount_cents, paid_date) values ($1, $2, 500, '2026-11-20')", [f.a.workspaceId, other]);
    await db.asService((sql) => sql("delete from public.invoices where id = $1", [other]));
    expect(await db.sql("select id from public.invoices where id = $1", [other])).toEqual([]);
  });
});
