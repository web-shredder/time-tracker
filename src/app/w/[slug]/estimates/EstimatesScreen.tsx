"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { formatCurrency } from "@/domain/invoices/totals";
import { matchWords } from "@/domain/search";
import { createEstimateAction, duplicateEstimateAction } from "@/server/invoicing/actions";
import type { DocClient } from "@/server/invoicing/pages";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { Field, Input } from "@/ui/Field";
import { IconAdd, IconDuplicate, IconExport } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Tabs } from "@/ui/Tabs";
import { Tooltip } from "@/ui/Tooltip";
import tableStyles from "@/ui/Table.module.css";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { useCreate } from "../_create/CreateProvider";
import { countText, onRowsKeyDown, RowMenu, SearchField, SortHead, useStickyHead, useUrlState, type MenuItem, type SortDir } from "../_lists/parts";
import { FormError, useRun } from "../_manage/shared";
import { estimateStateLabel, StateTag } from "../_documents/parts";
import styles from "../_lists/lists.module.css";
import own from "./estimates.module.css";

export type EstimateListRow = {
  id: string;
  number: string;
  clientId: string;
  clientName: string;
  clientLogoUrl: string | null;
  subject: string;
  purchaseOrder: string;
  issueDate: string;
  state: "draft" | "sent" | "accepted" | "declined";
  totalCents: number;
  currency: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
};

const STATES = [
  { value: "all", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "accepted", label: "Accepted" },
  { value: "declined", label: "Declined" },
] as const;

const byText = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

/** "Dec 3, 2026". */
function shortDate(date: string): string {
  return new Date(`${date.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

function sortRows(rows: EstimateListRow[], sort: string, dir: SortDir): EstimateListRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let c = 0;
    if (sort === "number") c = byText(a.number, b.number);
    else if (sort === "client") c = byText(a.clientName, b.clientName);
    else if (sort === "amount") c = a.totalCents - b.totalCents;
    else c = a.issueDate.localeCompare(b.issueDate);
    if (c === 0) c = byText(a.number, b.number);
    return c * sign;
  });
}

export function EstimatesScreen({
  slug,
  today,
  canEdit,
  invoicesOn,
  currency,
  rows,
  clients,
}: {
  slug: string;
  today: string;
  canEdit: boolean;
  invoicesOn: boolean;
  currency: string;
  rows: EstimateListRow[];
  clients: DocClient[];
}) {
  const router = useRouter();
  const pageRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useStickyHead(pageRef, headRef);
  const [view, setView] = useUrlState({ q: "", state: "all", client: "", sort: "issued", dir: "desc" });
  const [creating, setCreating] = useState(false);
  const { run } = useRun();

  const state = STATES.some((s) => s.value === view.state) ? view.state : "all";
  const base = rows.filter((r) => (!view.client || r.clientId === view.client) && matchWords(view.q, r.number, r.subject, r.purchaseOrder, r.clientName));
  const counts: Record<string, number> = { all: base.length, draft: 0, sent: 0, accepted: 0, declined: 0 };
  for (const r of base) counts[r.state] += 1;
  const shown = sortRows(state === "all" ? base : base.filter((r) => r.state === state), view.sort, view.dir as SortDir);
  const totalCents = shown.reduce((sum, r) => sum + r.totalCents, 0);
  const money = (c: number, cur = currency) => formatCurrency(c, cur);

  const specs: ColumnSpec[] = [
    { key: "number", width: 112, phoneWidth: 72, sticky: true },
    { key: "client", width: 220, phoneWidth: 140 },
    { key: "subject", min: 180, hide: "phone" },
    { key: "issued", width: 120, hide: "phone" },
    // On a phone the state tabs above the table name the state.
    { key: "state", width: 112, hide: "phone" },
    { key: "amount", width: 128, phoneWidth: 92 },
    { key: "invoice", width: 104, hide: "narrow" },
    { key: "menu", width: 52, resizable: false },
  ];
  const sizing = useColumnSizing("estimates.list", specs);
  const sort = (col: string, dir: SortDir) => setView({ sort: col, dir });
  const open = (r: EstimateListRow) => router.push(`/w/${slug}/estimates/${r.id}`);

  const clientOptions = [
    { value: "", label: "All clients" },
    ...clients.filter((c) => !c.archived || c.id === view.client).map((c) => ({ value: c.id, label: c.archived ? `${c.name} (inactive)` : c.name })),
  ];
  const filterClient = clients.find((c) => c.id === view.client);

  const menuFor = (r: EstimateListRow): MenuItem[] => {
    const items: MenuItem[] = [
      { kind: "button", label: "Download PDF", icon: <IconExport size={16} />, onSelect: () => window.open(`/api/w/${slug}/documents/estimate/${r.id}/pdf`, "_blank", "noopener") },
    ];
    if (canEdit) {
      items.push({
        kind: "button",
        label: "Duplicate estimate",
        icon: <IconDuplicate size={16} />,
        onSelect: () => run(() => duplicateEstimateAction(slug, r.id), { onOk: (res) => router.push(`/w/${slug}/estimates/${res.id}`) }),
      });
    }
    return items;
  };

  const newButton = (size?: "sm") => (
    <Button variant="highlight" size={size} icon={<IconAdd />} onClick={() => setCreating(true)}>
      New estimate
    </Button>
  );

  return (
    <div className={styles.page} ref={pageRef}>
      <div className={styles.stickyHead} ref={headRef}>
        <div className={styles.headRow}>
          <h1 className={styles.title}>Estimates</h1>
          {canEdit && rows.length > 0 ? <div className={styles.headActions}>{newButton()}</div> : null}
        </div>
        {rows.length > 0 ? (
          <div className={styles.toolbar} role="search" aria-label="Find estimates">
            <SearchField value={view.q} onChange={(q) => setView({ q })} label="Search estimates by number, subject or client" placeholder="Search estimates" />
            <Tabs aria-label="Estimate state" size="sm" value={state} onChange={(next) => setView({ state: next })} items={STATES.map((s) => ({ value: s.value, label: s.label, count: counts[s.value] }))} />
            <div className={styles.toolbarGroup}>
              <Select
                size="sm"
                aria-label="Client"
                className={styles.filterWide}
                value={view.client}
                onChange={(e) => setView({ client: e.target.value })}
                options={clientOptions}
                leading={filterClient ? <Logo name={filterClient.name} src={filterClient.logoUrl} colorKey={filterClient.id} size={16} /> : undefined}
              />
            </div>
            <div className={styles.toolbarEnd}>
              <span className={styles.count} aria-live="polite">
                {countText(shown.length, "estimate", "estimates")}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {shown.length > 0 ? (
        <SizedTable sizing={sizing} cardClassName={tableStyles.scroller} className={`${tableStyles.table} ${tableStyles.clickable} ${styles.table}`} caption="Estimates">
          <thead>
            <tr>
              <SortHead sizing={sizing} col="number" label="Number" sort={view.sort} dir={view.dir as SortDir} onSort={sort} firstDir="desc" />
              <SortHead sizing={sizing} col="client" label="Client" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <HeadCell sizing={sizing} col="subject" label="Subject">
                Subject
              </HeadCell>
              <SortHead sizing={sizing} col="issued" label="Issue date" sort={view.sort} dir={view.dir as SortDir} onSort={sort} firstDir="desc" />
              <HeadCell sizing={sizing} col="state" label="State">
                State
              </HeadCell>
              <SortHead sizing={sizing} col="amount" label="Amount" numeric firstDir="desc" sort={view.sort} dir={view.dir as SortDir} onSort={sort} />
              <HeadCell sizing={sizing} col="invoice" label="Invoice">
                Invoice
              </HeadCell>
              <HeadCell sizing={sizing} col="menu" label="Actions">
                <span className="visually-hidden">Actions</span>
              </HeadCell>
            </tr>
          </thead>
          <tbody onKeyDown={onRowsKeyDown}>
            {shown.map((r, i) => {
              const tag = estimateStateLabel(r.state);
              return (
                <tr
                  key={r.id}
                  className={styles.row}
                  data-list-row=""
                  tabIndex={i === 0 ? 0 : -1}
                  aria-label={`Estimate ${r.number}, ${r.clientName}`}
                  onClick={() => open(r)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) open(r);
                  }}
                >
                  <td {...sizing.cell("number")}>
                    <span className={own.number}>{r.number}</span>
                  </td>
                  <td {...sizing.cell("client")}>
                    <span className={styles.nameCell}>
                      <span className={styles.rowLogo}>
                        <Logo name={r.clientName} src={r.clientLogoUrl} colorKey={r.clientId} size={20} />
                      </span>
                      <Tooltip label={r.clientName} ifTruncated>
                        <span className={styles.names} data-truncate="">
                          <span className={styles.primary}>{r.clientName}</span>
                        </span>
                      </Tooltip>
                    </span>
                  </td>
                  <td {...sizing.cell("subject")}>
                    {r.subject ? (
                      <Tooltip label={r.subject} ifTruncated>
                        <span className={own.subject} data-truncate="">
                          {r.subject}
                        </span>
                      </Tooltip>
                    ) : null}
                  </td>
                  <td {...sizing.cell("issued")}>{shortDate(r.issueDate)}</td>
                  <td {...sizing.cell("state")}>
                    <StateTag {...tag} />
                  </td>
                  <td {...sizing.cell("amount", tableStyles.numeric)}>{money(r.totalCents, r.currency)}</td>
                  <td {...sizing.cell("invoice")}>
                    {r.invoiceId && r.invoiceNumber ? (
                      invoicesOn ? (
                        <Link href={`/w/${slug}/invoices/${r.invoiceId}`} className={own.link} aria-label={`Invoice ${r.invoiceNumber}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          {r.invoiceNumber}
                        </Link>
                      ) : (
                        r.invoiceNumber
                      )
                    ) : null}
                  </td>
                  <td {...sizing.cell("menu")}>
                    <RowMenu label={`Actions for estimate ${r.number}`} items={menuFor(r)} />
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td {...sizing.cell("number")}>
                <span className={own.totalLabel}>Total</span>
              </td>
              <td {...sizing.cell("client")} />
              <td {...sizing.cell("subject")} />
              <td {...sizing.cell("issued")} />
              <td {...sizing.cell("state")} />
              <td {...sizing.cell("amount", tableStyles.numeric)}>
                <span className={own.figureTotal}>{money(totalCents)}</span>
              </td>
              <td {...sizing.cell("invoice")} />
              <td {...sizing.cell("menu")} />
            </tr>
          </tfoot>
        </SizedTable>
      ) : rows.length === 0 ? (
        <EmptyState
          title="No estimates"
          description={canEdit ? "Write an estimate for a client. When the client accepts it, turn it into an invoice." : "Estimates the owners and admins write are listed here."}
          action={canEdit ? newButton("sm") : undefined}
        />
      ) : view.q ? (
        <EmptyState title="No matching estimates" description={`No estimate number, subject or client matches "${view.q}".`} />
      ) : (
        <EmptyState title="No estimates here" description="No estimate matches these filters." />
      )}

      {creating ? <NewEstimateDialog slug={slug} today={today} clients={clients} initialClientId={view.client} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function NewEstimateDialog({ slug, today, clients: initialClients, initialClientId, onClose }: { slug: string; today: string; clients: DocClient[]; initialClientId: string; onClose: () => void }) {
  const router = useRouter();
  const create = useCreate();
  const [clients, setClients] = useState(initialClients);
  const [clientId, setClientId] = useState(initialClients.some((c) => c.id === initialClientId && !c.archived) ? initialClientId : "");
  const [issueDate, setIssueDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();

  const options = clients
    .filter((c) => !c.archived)
    .map((c) => ({ value: c.id, label: c.name, leading: <Logo name={c.name} src={c.logoUrl} colorKey={c.id} size={16} /> }));

  function submit() {
    setError(null);
    if (!clientId) {
      setError("Choose a client.");
      return;
    }
    run(() => createEstimateAction(slug, { clientId, issueDate }), {
      onOk: (r) => router.push(`/w/${slug}/estimates/${r.id}`),
      onError: setError,
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="New estimate"
      width="sm"
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="new-estimate-form" loading={pending}>
            Create estimate
          </Button>
        </>
      }
    >
      <form
        id="new-estimate-form"
        className={own.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="Client">
          <Combobox
            options={options}
            value={clientId || null}
            onChange={setClientId}
            placeholder="Choose a client"
            action={
              create
                ? {
                    label: (q) => (q.trim() ? `Create client "${q.trim()}"` : "Create client"),
                    icon: <IconAdd />,
                    onSelect: (q) =>
                      create.openClient({
                        name: q.trim(),
                        onCreated: (c) => {
                          setClients((list) => [...list, { id: c.id, name: c.name, logoUrl: null, archived: false }]);
                          setClientId(c.id);
                        },
                      }),
                  }
                : undefined
            }
          />
        </Field>
        <Field label="Issue date">
          <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
