import type { SupabaseClient } from "@supabase/supabase-js";
import { DEMO_TIMEZONE, type DemoPlan } from "@/domain/demo/sample";
import { addMonths, isWeekday, monthEndOf, monthOf } from "@/domain/reports/dates";
import { addDays, zonedToUtc } from "@/domain/zoned";
import { clearBilling, must, samplePdfReceipt, sampleWriter, turnOnBilling, type SampleLine } from "@/server/invoicing/sample-writer";

// The public demo's invoices, estimates and expenses (docs/setup/DEMO.md): the three modules on,
// invented contacts at the clients' example domains, invoices in each state (draft, sent, due
// soon, late, partly paid, paid, written off), estimates in each state, two recurring schedules
// that only make drafts, and expenses from last month and this month with one receipt. Dates are
// from today, so the daily refresh keeps some invoices late and others due soon. Nothing is
// emailed and no invoice message is written: sent invoices are marked sent directly.

type Db = SupabaseClient;

export type DemoBillingResult = { contacts: number; invoices: number; billedEntries: number; estimates: number; schedules: number; expenses: number; receipt: boolean };

/** A fixed receipt path, so each run replaces the same file instead of adding one. */
const RECEIPT_NAME = "00000000-0000-4000-8000-00000000dec0.pdf";

const CONTACTS: [client: string, name: string, email: string, title: string][] = [
  ["copperleaf", "Nadia Strand", "nadia.strand@copperleaf.example", "Marketing director"],
  ["copperleaf", "Accounts payable", "billing@copperleaf.example", "Accounts payable"],
  ["marigold", "Hollis Grey", "hollis@marigold.example", "Owner"],
  ["orbitwell", "Renata Vosk", "renata.vosk@orbitwell.example", "Practice operations"],
  ["orbitwell", "Orbitwell accounts", "accounts@orbitwell.example", "Accounts payable"],
  ["tidewater", "Calder Finch", "calder.finch@tidewater.example", "Office manager"],
  ["kestrel", "Imogen Hale", "imogen.hale@kestrel.example", "Head of marketing"],
  ["juniper", "Wren Adair", "wren.adair@juniper.example", "Brand manager"],
  ["halden", "Gideon Ware", "gideon.ware@halden.example", "Finance director"],
  ["larkspur", "Marisol Quint", "marisol@larkspur.example", "Practice manager"],
  ["fenwick", "Bastian Rook", "bastian@fenwick.example", "Owner"],
  ["quillon", "Odette Marsh", "odette.marsh@quillon.example", "Publisher"],
  ["ashgrove", "Esme Calloway", "esme.calloway@ashgrove.example", "Managing broker"],
];

function monthLabel(month: string): string {
  return new Date(`${month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

export async function seedDemoBilling(
  db: Db,
  o: { wsId: string; today: string; plan: DemoPlan; clients: Map<string, string>; projects: Map<string, string>; people: Map<string, string> },
): Promise<DemoBillingResult> {
  const { wsId, today, plan, clients, projects, people } = o;
  const current = monthOf(today);
  const m = (n: number) => addMonths(current, n);
  const at = (date: string, minutes = 10 * 60) => new Date(zonedToUtc(date, minutes, DEMO_TIMEZONE));
  const client = (key: string) => clients.get(key)!;
  const project = (key: string) => projects.get(key)!;

  await turnOnBilling(db, wsId);
  await clearBilling(db, wsId);
  must(
    await db.from("workspace_billing_settings").upsert({
      workspace_id: wsId,
      invoice_prefix: "BC-",
      invoice_next_number: 1180,
      estimate_prefix: "EST-",
      estimate_next_number: 74,
      payment_term: "net_30",
      tax_name: "Sales tax",
      address: "2150 Example Avenue, Suite 400\nSpringfield, IL 62704",
      tax_id: "00-0000000",
      invoice_notes: "Thank you for your business.",
      estimate_notes: "Valid for 30 days.",
      payment_instructions: "Pay by bank transfer to Example Bank, account 000000000, routing 000000000. Put the invoice number in the reference.",
      payment_url: "https://pay.example.com/bramblecote",
    }),
    "set the demo's billing settings",
  );
  must(
    await db.from("client_contacts").insert(CONTACTS.map(([c, name, email, title]) => ({ workspace_id: wsId, client_id: client(c), name, email, title }))),
    "add the demo's contacts",
  );

  const w = await sampleWriter(db, wsId);
  const expenseCat = w.category("Expense");
  // A retainer month's fee as the demo bills it (plan.billings), so invoiced amounts match the reports.
  const fee = (key: string, month: string) => {
    const billed = plan.billings.find((b) => b.project === key && b.month === month);
    if (billed) return billed.cents;
    const term = [...(plan.terms[key] ?? [])].filter((t) => t.from <= month).at(-1);
    return term?.feeCents ?? 0;
  };
  const retainerLine = (key: string, name: string, month: string): SampleLine => ({
    description: `${name}: ${monthLabel(month)} retainer`,
    quantity: "1",
    price: String(fee(key, month)),
    projectId: project(key),
    month,
    source: "retainer",
  });
  const retainer = (key: string, clientKey: string, name: string, month: string, issue: string, extra: Partial<Parameters<typeof w.invoice>[0]> = {}) =>
    w.invoice({ clientId: client(clientKey), issue, due: addDays(issue, 30), subject: `${name}, ${monthLabel(month)}`, kind: "retainer", periodStart: month, periodEnd: monthEndOf(month), lines: [retainerLine(key, name, month)], ...extra });
  // When each document was made, sent, paid, decided or written off, applied after the writes
  // (the database stamps them with the time of the seed run).
  const history: { kind: "invoice" | "estimate"; id: string; created: string; sent?: string; paid?: string; decided?: string; declined?: boolean; closed?: string }[] = [];
  let invoices = 0;
  /** Marks an invoice sent on its issue date and pays it (in full unless a share is given). */
  async function sendAndPay(inv: { id: string }, issue: string, o: { paid?: string; note?: string; share?: number; closed?: string } = {}) {
    await w.markSent(inv.id, at(issue));
    if (o.paid) {
      const total = await w.totalOf(inv.id);
      await w.pay(inv.id, o.share ? Math.round((total * o.share) / 100) * 100 : total, o.paid, o.note ?? "");
    }
    if (o.closed) await w.writeOff(inv.id);
    history.push({ kind: "invoice", id: inv.id, created: addDays(issue, -1), sent: issue, paid: o.paid, closed: o.closed });
    invoices++;
  }

  // Paid: Copperleaf's search retainer three months back, by bank transfer.
  await sendAndPay(await retainer("seo", "copperleaf", "Search retainer", m(-3), m(-2)), m(-2), { paid: addDays(m(-2), 18), note: "Bank transfer" });
  // Paid: Marigold's social retainer two months back, by card.
  await sendAndPay(await retainer("social", "marigold", "Social and content retainer", m(-2), m(-1)), m(-1), { paid: addDays(m(-1), 11), note: "Card payment" });
  // Paid: a Website rebuild installment, three months back.
  await sendAndPay(
    await w.invoice({
      clientId: client("orbitwell"), issue: m(-2), due: addDays(m(-2), 30), subject: `Website rebuild, installment for ${monthLabel(m(-3))}`, kind: "fixed_fee", po: "PO-0000-17",
      lines: [{ description: `Website rebuild: monthly installment, ${monthLabel(m(-3))}`, quantity: "1", price: "1200000", projectId: project("rebuild"), month: m(-3), source: "fixed_fee" }],
    }),
    m(-2),
    { paid: addDays(m(-2), 26), note: "Bank transfer" },
  );
  // Late with a partial payment: Fenwick's search retainer two months back.
  await sendAndPay(await retainer("cycles", "fenwick", "Search retainer", m(-2), addDays(today, -48)), addDays(today, -48), { paid: addDays(today, -25), note: "Check, first part", share: 0.4 });
  // Late: Quillon's content retainer two months back.
  await sendAndPay(await retainer("books", "quillon", "Content retainer", m(-2), addDays(today, -41)), addDays(today, -41));
  // Sent, due in a few days: the last Website rebuild installment.
  await sendAndPay(
    await w.invoice({
      clientId: client("orbitwell"), issue: addDays(today, -26), due: addDays(today, 4), subject: `Website rebuild, installment for ${monthLabel(m(-1))}`, kind: "fixed_fee", po: "PO-0000-17",
      lines: [{ description: `Website rebuild: monthly installment, ${monthLabel(m(-1))}`, quantity: "1", price: "1200000", projectId: project("rebuild"), month: m(-1), source: "fixed_fee" }],
    }),
    addDays(today, -26),
  );
  // Not yet due: last month's Product launch campaign time, grouped by task, with its entries
  // billed and two expenses on one expense line; marked sent after the expenses are added below.
  const launchLines = await w.billableTime(project("launch"), "Product launch campaign", m(-1), monthEndOf(m(-1)));
  const launchIssue = addDays(today, -5);
  const launch = await w.invoice({
    clientId: client("kestrel"), issue: launchIssue, due: addDays(launchIssue, 30), subject: `Product launch campaign, ${monthLabel(m(-1))}`, kind: "time", po: "PO-0000-88",
    periodStart: m(-1), periodEnd: monthEndOf(m(-1)),
    lines: launchLines.map((l) => ({ description: l.description, quantity: l.quantity, price: l.unitPriceCents, projectId: project("launch"), month: m(-1), source: "time" as const })),
  });
  const billedEntries = await w.billEntries(launch, launchLines);
  // Sent this week: Copperleaf's search retainer for last month.
  await sendAndPay(await retainer("seo", "copperleaf", "Search retainer", m(-1), addDays(today, -2)), addDays(today, -2));
  // Drafts: Larkspur's retainer for last month and a Brand guidelines milestone.
  for (const draft of [
    await retainer("dental", "larkspur", "Local search retainer", m(-1), today),
    await w.invoice({
      clientId: client("juniper"), issue: today, due: addDays(today, 30), subject: "Brand guidelines, second milestone", kind: "fixed_fee",
      lines: [{ description: "Brand guidelines: second milestone, half of the fee", quantity: "1", price: "600000", projectId: project("brand"), month: current, source: "fixed_fee" }],
    }),
  ]) {
    history.push({ kind: "invoice", id: draft.id, created: today });
    invoices++;
  }
  // Written off: Ashgrove's website care retainer five months back.
  await sendAndPay(await retainer("realty", "ashgrove", "Website care retainer", m(-5), m(-4)), m(-4), { closed: addDays(m(-4), 75) });

  // Estimates in each state.
  const estimates: (Parameters<typeof w.estimate>[0] & { decided?: string })[] = [
    { clientId: client("marigold"), subject: "Spring menu launch content", state: "draft", issue: addDays(today, -2),
      lines: [{ description: "Menu photography direction and shot list", quantity: "1", price: "180000" }, { description: "Launch posts, two platforms", quantity: "16", price: "22500" }] },
    { clientId: client("kestrel"), subject: "Trade show landing pages", state: "sent", issue: addDays(today, -9),
      lines: [{ description: "Landing page design and build", quantity: "3", price: "280000" }, { description: "Lead form and analytics setup", quantity: "1", price: "95000" }] },
    { clientId: client("halden"), subject: "Search audit across three brands", state: "sent", issue: addDays(today, -16),
      lines: [{ description: "Technical audit, per brand", quantity: "3", price: "420000" }, { description: "Findings workshop", quantity: "1", price: "150000" }] },
    { clientId: client("orbitwell"), subject: "Website rebuild, phase two", state: "accepted", by: "Renata Vosk", issue: addDays(today, -34), decided: addDays(today, -29),
      lines: [{ description: "Patient portal pages", quantity: "60", price: "15000" }, { description: "Location page templates", quantity: "24", price: "15000" }, { description: "Launch support", quantity: "10", price: "15000" }] },
    { clientId: client("ashgrove"), subject: "Listing video series", state: "declined", by: "Esme Calloway", issue: addDays(today, -27), decided: addDays(today, -20),
      lines: [{ description: "Video scripts and shot lists", quantity: "6", price: "65000" }, { description: "Editing and captions", quantity: "6", price: "90000" }] },
  ];
  for (const e of estimates) {
    const id = await w.estimate(e);
    history.push({ kind: "estimate", id, created: addDays(e.issue, -1), sent: e.state === "draft" ? undefined : e.issue, decided: e.decided, declined: e.state === "declined" });
  }

  // Recurring schedules: two retainers' fees on the first of each month, drafts only (the daily
  // invoice job skips the public demo).
  const schedules = [
    { client: "copperleaf", project: "seo" },
    { client: "marigold", project: "social" },
  ];
  must(
    await db.from("recurring_invoices").insert(
      schedules.map((s) => ({ workspace_id: wsId, client_id: client(s.client), mode: "retainer", project_id: project(s.project), frequency: "monthly", anchor_on: m(1), next_on: m(1), auto_send: false })),
    ),
    "add the demo's recurring schedules",
  );

  // Expenses from last month and this month (this month's are never after today).
  const ecats = must(await db.from("expense_categories").select("id, name").eq("workspace_id", wsId), "read expense categories") as { id: string; name: string }[];
  const ec = (name: string) => ecats.find((x) => x.name === name)!.id;
  // A weekday of the month (a weekend moves to the Friday before, or the Monday after at the
  // month's start), never after today.
  const day = (month: string, d: number) => {
    let date = addDays(month, d - 1);
    if (!isWeekday(date)) date = addDays(date, new Date(`${date}T00:00:00Z`).getUTCDay() === 6 ? -1 : -2);
    if (date < month) date = addDays(month, new Date(`${month}T00:00:00Z`).getUTCDay() === 6 ? 2 : 1);
    return date > today ? today : date;
  };
  const EXPENSES: [person: string, project: string, category: string, date: string, cents: number | null, units: number | null, notes: string, billable: boolean][] = [
    ["priya", "seo", "Software and subscriptions", day(m(-1), 2), 14900, null, "Rank tracking, monthly", false],
    ["mateo", "rebuild", "Travel", day(m(-1), 4), 21480, null, "Train to the Orbitwell workshop", true],
    ["mateo", "rebuild", "Meals", day(m(-1), 4), 8650, null, "Workshop lunch for five", true],
    ["priya", "launch", "Advertising and media", day(m(-1), 6), 45000, null, "Promoted launch posts", true],
    ["theo", "launch", "Printing and supplies", day(m(-1), 9), 12875, null, "Printed launch kits", true],
    ["selene", "brand", "Stock images and fonts", day(m(-1), 11), 18900, null, "Display font license", true],
    ["avery", "bizdev", "Meals", day(m(-1), 15), 9240, null, "Prospect lunch", false],
    ["jonah", "dental", "Mileage", day(m(-1), 17), null, 36, "Office photo visit", true],
    ["jonah", "local", "Mileage", day(m(-1), 21), null, 24, "Clinic listing photos", true],
    ["mateo", "realty", "Software and subscriptions", day(m(-1), 23), 4900, null, "Form plugin license", true],
    ["selene", "books", "Contractors", day(m(-1), 25), 65000, null, "Freelance copy edit", true],
    ["avery", "bizdev", "Travel", day(m(-1), 28), 38600, null, "Conference train fare", false],
    ["priya", "seo", "Software and subscriptions", day(current, 1), 14900, null, "Rank tracking, monthly", false],
    ["theo", "social", "Stock images and fonts", day(current, 2), 5900, null, "Stock photos, five images", true],
    ["mateo", "rebuild", "Contractors", day(current, 3), 96000, null, "Freelance accessibility testing", true],
  ];
  const added: string[] = [];
  for (const [who, proj, category, date, cents, units, notes, billable] of EXPENSES) {
    const row = must(
      await db
        .from("expenses")
        .insert({ workspace_id: wsId, member_id: people.get(who)!, project_id: project(proj), category_id: ec(category), spent_date: date, amount_cents: cents ?? 0, units, notes, billable })
        .select("id")
        .single(),
      `add the expense ${notes}`,
    ) as { id: string };
    added.push(row.id);
  }
  // The two launch expenses are on the launch invoice as one expense line.
  const exLine = must(
    await db
      .from("invoice_line_items")
      .insert({ workspace_id: wsId, invoice_id: launch.id, position: 99, category_id: expenseCat?.id ?? null, kind: expenseCat?.name ?? "Expense", description: "Product launch campaign: Expenses", quantity: 1, unit_price_cents: 45000 + 12875, project_id: project("launch"), revenue_month: m(-1), source: "expense" })
      .select("id")
      .single(),
    "add the expense line",
  ) as { id: string };
  must(await db.from("expenses").update({ invoice_id: launch.id, invoice_line_item_id: exLine.id }).in("id", [added[3], added[4]]), "bill the launch expenses");
  await sendAndPay(launch, launchIssue);

  // A receipt on the train fare: an invented PDF, stored at one fixed path that each run replaces.
  const receipt = await samplePdfReceipt({ vendor: "Example Rail", subject: "Train ticket receipt", date: addDays(day(m(-1), 4), -1), line: "Round trip, economy", cents: 21480 });
  const path = `${wsId}/${RECEIPT_NAME}`;
  const up = await db.storage.from("receipts").upload(path, receipt, { contentType: "application/pdf", upsert: true });
  if (!up.error) {
    must(await db.from("expenses").update({ receipt_path: path, receipt_name: "train-receipt.pdf", receipt_size: receipt.length, receipt_type: "application/pdf" }).eq("id", added[1]), "attach the receipt");
  } else {
    console.error("Demo seed: the receipt was not stored", up.error.message);
  }

  // The dates in each document's history.
  for (const h of history) {
    const table = h.kind === "invoice" ? "invoices" : "estimates";
    const key = h.kind === "invoice" ? "invoice_id" : "estimate_id";
    const created = at(h.created, 15 * 60).toISOString();
    const sent = h.sent ? at(h.sent).toISOString() : null;
    const decided = h.decided ? at(h.decided, 14 * 60).toISOString() : null;
    const patch: Record<string, string | null> = { created_at: created };
    if (h.kind === "invoice") {
      if (h.paid) patch.paid_at = at(h.paid, 11 * 60).toISOString();
      if (h.closed) patch.closed_at = at(h.closed, 16 * 60).toISOString();
    } else {
      if (sent) patch.sent_at = sent;
      if (decided) patch[h.declined ? "declined_at" : "accepted_at"] = decided;
    }
    must(await db.from(table).update(patch).eq("id", h.id), "date the document");
    const events: [string, string | null][] = [
      ["created", created],
      ["payment", h.paid ? at(h.paid, 11 * 60).toISOString() : null],
      ["paid", h.paid ? at(h.paid, 11 * 60).toISOString() : null],
      ["closed", h.closed ? at(h.closed, 16 * 60).toISOString() : null],
      ["accepted", decided],
      ["declined", decided],
    ];
    for (const [event, when] of events) {
      if (when) must(await db.from("document_events").update({ created_at: when }).eq(key, h.id).eq("event", event), "date the history");
    }
    // Sent another way than by email: the history shows it as marked sent, with no message.
    if (sent) must(await db.from("document_events").insert({ workspace_id: wsId, [key]: h.id, event: "marked_sent", created_at: sent }), "add the sent date to the history");
  }

  return { contacts: CONTACTS.length, invoices, billedEntries, estimates: estimates.length, schedules: schedules.length, expenses: EXPENSES.length, receipt: !up.error };
}
