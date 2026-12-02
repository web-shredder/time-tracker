"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { AGING_LABELS, agingBucket, type AgingBucket } from "@/domain/invoices/dates";
import { longDate } from "@/domain/invoices/templates";
import { formatCurrency } from "@/domain/invoices/totals";
import type { InvoiceListItem, UninvoicedRow } from "@/server/invoicing/invoices";
import type { DocClient, DocProject } from "@/server/invoicing/pages";
import type { RecurringRow } from "@/server/invoicing/recurring";
import { buttonClass } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { IconAdd, IconExport } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Table, type TableColumn } from "@/ui/Table";
import { Tabs } from "@/ui/Tabs";
import { Tooltip } from "@/ui/Tooltip";
import { SearchField, useUrlState } from "../_lists/parts";
import { invoiceStateLabel, StateTag } from "../_documents/parts";
import lists from "../_lists/lists.module.css";
import styles from "./invoices.module.css";

export type InvoiceItem = InvoiceListItem & { clientLogoUrl: string | null };
export type UninvoicedItem = UninvoicedRow & { clientLogoUrl: string | null };

const STATES = [
  { value: "all", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "open", label: "Sent" },
  { value: "overdue", label: "Overdue" },
  { value: "paid", label: "Paid" },
  { value: "closed", label: "Written off" },
] as const;

const PERIODS = [
  { value: "all", label: "Any issue date" },
  { value: "month", label: "This month" },
  { value: "last", label: "Last month" },
  { value: "quarter", label: "This quarter" },
  { value: "year", label: "This year" },
];

function periodRange(p: string, today: string): [string, string] | null {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (p === "month") return [`${y}-${pad(m)}-01`, today];
  if (p === "last") {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    return [`${ly}-${pad(lm)}-01`, `${ly}-${pad(lm)}-31`];
  }
  if (p === "quarter") return [`${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`, today];
  if (p === "year") return [`${y}-01-01`, today];
  return null;
}

const ClientCell = ({ id, name, logo }: { id: string; name: string; logo: string | null }) => (
  <span className={lists.nameCell}>
    <Logo name={name} src={logo} colorKey={id} size={20} />
    <span className={lists.primary}>{name}</span>
  </span>
);

export function InvoicesScreen({
  slug,
  today,
  canEdit,
  invoices,
  uninvoiced,
  recurring,
  clients,
  projects,
  expensesOn,
}: {
  slug: string;
  today: string;
  canEdit: boolean;
  invoices: InvoiceItem[];
  uninvoiced: UninvoicedItem[];
  recurring: RecurringRow[];
  clients: DocClient[];
  projects: DocProject[];
  expensesOn: boolean;
}) {
  const router = useRouter();
  const [view, setView] = useUrlState({ view: "invoices", state: "all", client: "", period: "all", q: "" });
  const tab = canEdit && (view.view === "uninvoiced" || view.view === "recurring") ? view.view : "invoices";
  const currency = invoices[0]?.currency ?? "USD";
  const money = (c: number) => formatCurrency(c, currency);

  const isOverdue = (i: InvoiceItem) => i.state === "open" && i.due_date < today;
  const filtered = useMemo(() => {
    const range = periodRange(view.period, today);
    const q = view.q.trim().toLowerCase();
    return invoices.filter(
      (i) =>
        (!view.client || i.client_id === view.client) &&
        (!range || (i.issue_date >= range[0] && i.issue_date <= range[1])) &&
        (!q || `${i.number} ${i.subject} ${i.purchase_order} ${i.client_name}`.toLowerCase().includes(q)),
    );
  }, [invoices, view.client, view.period, view.q, today]);
  const counts = Object.fromEntries(
    STATES.map((s) => [s.value, s.value === "all" ? filtered.length : s.value === "overdue" ? filtered.filter(isOverdue).length : filtered.filter((i) => i.state === s.value).length]),
  );
  const shown = filtered.filter((i) => view.state === "all" || (view.state === "overdue" ? isOverdue(i) : i.state === view.state));

  const open = filtered.filter((i) => i.state === "open");
  const aging = useMemo(() => {
    const out: Record<AgingBucket, number> = { current: 0, "1_30": 0, "31_60": 0, "61_90": 0, over_90: 0 };
    for (const i of open) out[agingBucket(i.due_date, today)] += i.due_cents;
    return out;
  }, [open, today]);
  const openTotal = open.reduce((s, i) => s + i.due_cents, 0);
  const overdueTotal = open.filter(isOverdue).reduce((s, i) => s + i.due_cents, 0);

  const columns: TableColumn<InvoiceItem>[] = [
    { key: "number", header: "Number", width: 112, render: (i) => <span className={lists.primary}>{i.number}</span> },
    { key: "client", header: "Client", render: (i) => <ClientCell id={i.client_id} name={i.client_name} logo={i.clientLogoUrl} /> },
    { key: "subject", header: "Subject", width: 220, hide: "desktop", render: (i) => <span className={lists.secondary}>{i.subject}</span> },
    { key: "issue", header: "Issue date", width: 120, hideOnMobile: true, render: (i) => longDate(i.issue_date).replace(/, \d{4}$/, i.issue_date.slice(0, 4) === today.slice(0, 4) ? "" : `, ${i.issue_date.slice(0, 4)}`) },
    { key: "due", header: "Due date", width: 120, hideOnMobile: true, render: (i) => (i.state === "draft" ? "" : longDate(i.due_date).replace(/, \d{4}$/, i.due_date.slice(0, 4) === today.slice(0, 4) ? "" : `, ${i.due_date.slice(0, 4)}`)) },
    {
      key: "state",
      header: "State",
      width: 112,
      render: (i) => {
        const s = invoiceStateLabel(i.state, i.due_date, today);
        return i.first_viewed_at && i.state === "open" ? (
          <Tooltip label={`Viewed ${longDate(i.first_viewed_at.slice(0, 10))}`}>
            <span tabIndex={0}>
              <StateTag {...s} />
            </span>
          </Tooltip>
        ) : (
          <StateTag {...s} />
        );
      },
    },
    { key: "total", header: "Total", width: 120, numeric: true, render: (i) => money(i.total_cents) },
    { key: "balance", header: "Due", width: 120, numeric: true, render: (i) => (i.state === "open" ? money(i.due_cents) : "") },
  ];

  const csvHref = `data:text/csv;charset=utf-8,${encodeURIComponent(csv(shown))}`;

  return (
    <div className={lists.page}>
      <div className={lists.stickyHead}>
        <div className={lists.headRow}>
          <h1 className={lists.title}>Invoices</h1>
          <div className={lists.headActions}>
            {canEdit ? (
              <Link href={`/w/${slug}/invoices/new`} className={buttonClass("highlight")}>
                <IconAdd size={16} />
                New invoice
              </Link>
            ) : null}
          </div>
        </div>
        {canEdit ? (
          <Tabs
            aria-label="Invoices views"
            items={[
              { value: "invoices", label: "Invoices" },
              { value: "uninvoiced", label: "Uninvoiced", count: uninvoiced.length },
              { value: "recurring", label: "Recurring", count: recurring.length },
            ]}
            value={tab}
            onChange={(v) => setView({ view: v })}
          />
        ) : null}
      </div>

      {tab === "invoices" ? (
        <div className={styles.stack}>
          <div className={styles.summary}>
            <Figure label="Open" value={money(openTotal)} note={`${open.length} ${open.length === 1 ? "invoice" : "invoices"}`} />
            <Figure label="Overdue" value={money(overdueTotal)} note={`${open.filter(isOverdue).length} past the due date`} tone={overdueTotal > 0 ? "danger" : undefined} />
            <div className={styles.aging} aria-label="Open invoices by days past due">
              {(Object.keys(aging) as AgingBucket[]).map((b) => (
                <div key={b} className={styles.agingCell}>
                  <span className={styles.agingLabel}>{AGING_LABELS[b]}</span>
                  <span className={styles.agingValue}>{aging[b] ? money(aging[b]) : ""}</span>
                </div>
              ))}
            </div>
          </div>
          <div className={lists.toolbar}>
            <div className={lists.toolbarGroup}>
              <Tabs aria-label="Invoice state" size="sm" items={STATES.map((s) => ({ value: s.value, label: s.label, count: counts[s.value] }))} value={view.state} onChange={(v) => setView({ state: v })} />
            </div>
            <div className={lists.toolbarEnd}>
              <SearchField value={view.q} onChange={(q) => setView({ q })} label="Search invoices" placeholder="Search invoices" />
              <Select
                size="sm"
                aria-label="Client"
                className={lists.filter}
                value={view.client}
                onChange={(e) => setView({ client: e.target.value })}
                options={[{ value: "", label: "All clients" }, ...clients.filter((c) => invoices.some((i) => i.client_id === c.id)).map((c) => ({ value: c.id, label: c.name }))]}
              />
              <Select size="sm" aria-label="Issue date" className={lists.filter} value={view.period} onChange={(e) => setView({ period: e.target.value })} options={PERIODS} />
              <a href={csvHref} download="invoices.csv" className={buttonClass("secondary", "sm")}>
                <IconExport size={16} />
                Export CSV
              </a>
            </div>
          </div>
          {shown.length ? (
            <Table
              tableKey="invoices"
              columns={columns}
              rows={shown}
              rowKey={(i) => i.id}
              onRowClick={(i) => router.push(`/w/${slug}/invoices/${i.id}`)}
              rowMuted={(i) => i.state === "closed"}
              footer={{
                number: <span className={lists.primary}>{shown.length} shown</span>,
                total: money(shown.reduce((s, i) => s + i.total_cents, 0)),
                balance: money(shown.filter((i) => i.state === "open").reduce((s, i) => s + i.due_cents, 0)),
              }}
            />
          ) : (
            <EmptyState
              title={invoices.length ? "No invoices match" : "No invoices yet"}
              description={invoices.length ? "Clear a filter to see more." : "Make one from tracked time, a retainer month, a fixed fee or a blank page."}
              action={
                canEdit && !invoices.length ? (
                  <Link href={`/w/${slug}/invoices/new`} className={buttonClass("primary")}>
                    New invoice
                  </Link>
                ) : undefined
              }
            />
          )}
        </div>
      ) : tab === "uninvoiced" ? (
        <Uninvoiced slug={slug} rows={uninvoiced} money={money} expensesOn={expensesOn} today={today} />
      ) : (
        <Recurring slug={slug} rows={recurring} clients={clients} projects={projects} />
      )}
    </div>
  );
}

function Figure({ label, value, note, tone }: { label: string; value: string; note: string; tone?: "danger" }) {
  return (
    <div className={styles.figureBox}>
      <span className={styles.figureLabel}>{label}</span>
      <span className={styles.figure} data-tone={tone}>
        {value}
      </span>
      <span className={styles.figureNote}>{note}</span>
    </div>
  );
}

function Uninvoiced({ slug, rows, money, expensesOn, today }: { slug: string; rows: UninvoicedItem[]; money: (c: number) => string; expensesOn: boolean; today: string }) {
  const hours = (m: number) => (m ? (m / 60).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
  const amountOf = (r: UninvoicedItem) => (r.timeCents ?? 0) + (r.retainerCents ?? 0) + (r.feeLeftCents ?? 0) + r.expenseCents;
  const hrefOf = (r: UninvoicedItem) => {
    const p = new URLSearchParams({ client: r.clientId, project: r.projectId });
    if (r.projectType === "retainer" && r.retainerMonths.length) {
      p.set("mode", "retainer");
      p.set("month", r.retainerMonths[0]);
    } else if (r.projectType === "fixed_fee" && !r.expenseCount) {
      p.set("mode", "fixed_fee");
    } else {
      p.set("mode", "time");
      if (r.firstOn) p.set("from", r.firstOn);
      p.set("to", r.lastOn && r.lastOn < today ? r.lastOn : today);
    }
    return `/w/${slug}/invoices/new?${p.toString()}`;
  };
  const columns: TableColumn<UninvoicedItem>[] = [
    { key: "client", header: "Client", render: (r) => <ClientCell id={r.clientId} name={r.clientName} logo={r.clientLogoUrl} /> },
    { key: "project", header: "Project", width: 220, render: (r) => r.projectName },
    { key: "hours", header: "Billable hours", width: 120, numeric: true, render: (r) => hours(r.minutes) },
    {
      key: "fees",
      header: "Fees",
      width: 200,
      numeric: true,
      label: "Fees",
      render: (r) =>
        r.projectType === "hourly"
          ? r.timeCents === null ? "" : money(r.timeCents)
          : r.projectType === "retainer"
            ? r.retainerCents === null ? "" : `${money(r.retainerCents)} (${r.retainerMonths.length} ${r.retainerMonths.length === 1 ? "month" : "months"})`
            : r.feeLeftCents === null ? "" : `${money(r.feeLeftCents)} of the fee`,
    },
    ...(expensesOn ? [{ key: "expenses", header: "Expenses", width: 120, numeric: true, render: (r: UninvoicedItem) => (r.expenseCents ? money(r.expenseCents) : "") }] : []),
    { key: "total", header: "To invoice", width: 130, numeric: true, render: (r) => (amountOf(r) ? money(amountOf(r)) : "") },
    {
      key: "go",
      header: "",
      label: "New invoice",
      width: 132,
      fixed: true,
      render: (r) => (
        <Link href={hrefOf(r)} className={buttonClass("secondary", "sm")}>
          New invoice
        </Link>
      ),
    },
  ];
  if (!rows.length) {
    return <EmptyState title="Nothing left to invoice" description="Billable time, retainer months and expenses that are on no invoice show here." />;
  }
  return (
    <div className={styles.stack}>
      <p className={styles.note}>
        Billable time{expensesOn ? " and expenses" : ""} on no invoice, to today. Hourly projects count hours at their rates; retainers count the monthly fee of each month with time and no billed amount; fixed fees count what is left of the total fee.
      </p>
      <Table
        tableKey="uninvoiced"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.projectId}
        footer={{ client: <span className={lists.primary}>{rows.length} projects</span>, total: money(rows.reduce((s, r) => s + amountOf(r), 0)) }}
      />
    </div>
  );
}

function Recurring({ slug, rows, clients, projects }: { slug: string; rows: RecurringRow[]; clients: DocClient[]; projects: DocProject[] }) {
  const clientOf = (id: string) => clients.find((c) => c.id === id);
  const freq = (r: RecurringRow) =>
    r.frequency === "monthly" ? "Monthly" : r.frequency === "quarterly" ? "Every 3 months" : r.frequency === "yearly" ? "Yearly" : `Every ${r.every_weeks} ${r.every_weeks === 1 ? "week" : "weeks"}`;
  const columns: TableColumn<RecurringRow>[] = [
    { key: "client", header: "Client", render: (r) => { const c = clientOf(r.client_id); return c ? <ClientCell id={c.id} name={c.name} logo={c.logoUrl} /> : null; } },
    { key: "what", header: "Invoice", width: 220, render: (r) => (r.mode === "retainer" ? `${projects.find((p) => p.id === r.project_id)?.name ?? "Retainer"}: monthly fee` : "Copy of an invoice") },
    { key: "freq", header: "How often", width: 140, render: freq },
    { key: "next", header: "Next date", width: 140, render: (r) => (r.active ? longDate(r.next_on) : "") },
    { key: "send", header: "Sending", width: 160, render: (r) => (r.auto_send ? `Sent to ${r.recipients.length} ${r.recipients.length === 1 ? "contact" : "contacts"}` : "Draft only") },
    { key: "last", header: "Last invoice", width: 140, render: (r) => (r.last_invoice_id ? <Link href={`/w/${slug}/invoices/${r.last_invoice_id}`}>{r.last_run_on ? longDate(r.last_run_on) : "Open"}</Link> : r.last_error ? <span className={styles.error}>{r.last_error}</span> : "") },
  ];
  return (
    <div className={styles.stack}>
      <div className={lists.toolbar}>
        <p className={styles.note}>Each schedule makes a draft on its date; it sends the invoice only when sending is on for it. A retainer schedule invoices that month&apos;s fee.</p>
        <div className={lists.toolbarEnd}>
          <Link href={`/w/${slug}/invoices/new?mode=recurring`} className={buttonClass("secondary", "sm")}>
            <IconAdd size={16} />
            New schedule
          </Link>
        </div>
      </div>
      {rows.length ? (
        <Table tableKey="recurring" columns={columns} rows={rows} rowKey={(r) => r.id} rowMuted={(r) => !r.active} />
      ) : (
        <EmptyState title="No recurring invoices" description="A schedule makes a retainer's monthly invoice, or a copy of an invoice, on the dates you choose." />
      )}
    </div>
  );
}

function csv(rows: InvoiceItem[]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["Number", "Client", "Subject", "Purchase order", "Issue date", "Due date", "State", "Currency", "Subtotal", "Discount", "Tax", "Second tax", "Total", "Paid", "Due"];
  const d = (c: number) => (c / 100).toFixed(2);
  const body = rows.map((i) =>
    [i.number, i.client_name, i.subject, i.purchase_order, i.issue_date, i.due_date, i.state === "closed" ? "written off" : i.state === "open" ? "sent" : i.state, i.currency, d(i.subtotal_cents), d(i.discount_cents), d(i.tax_cents), d(i.tax2_cents), d(i.total_cents), d(i.paid_cents), d(i.due_cents)].map(cell).join(","),
  );
  return [head.join(","), ...body].join("\r\n") + "\r\n";
}
