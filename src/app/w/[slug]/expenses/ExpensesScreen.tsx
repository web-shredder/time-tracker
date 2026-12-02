"use client";

// The Expenses list for one week or month: the date, the person (managers and admins), the client
// and project, the expense category, the notes, the amount (units under it for a unit category),
// billable, the receipt and, only for a locked expense, why it is locked. The period, the person
// and a project filter live in the URL; the server reads the rows for them.

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { Role } from "@/lib/session";
import type { ExpenseListItem } from "@/server/invoicing/expenses";
import type { PickerProject } from "@/server/time-types";
import { deleteExpenseAction } from "@/server/invoicing/actions";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconCheck, IconDelete, IconEdit, IconExport, IconNext, IconPrevious, IconReceipt } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Tabs } from "@/ui/Tabs";
import { useToast } from "@/ui/Toast";
import { Tooltip } from "@/ui/Tooltip";
import tableStyles from "@/ui/Table.module.css";
import { HeadCell, SizedTable } from "@/ui/columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "@/ui/columns/useColumnSizing";
import { countText, onRowsKeyDown, RowMenu, useStickyHead, type MenuItem } from "../_lists/parts";
import listStyles from "../_lists/lists.module.css";
import { ExpenseDialog, type ExpenseCategoryOption, type ExpenseDialogState } from "./ExpenseDialog";
import { dollars, expenseLock, periodLabel, shortDate, stepPeriod, unitText, type ExpenseLock, type Period } from "./expenseMath";
import { openReceipt } from "./receipts";
import styles from "./expenses.module.css";

export type ExpenseScreenRow = Omit<ExpenseListItem, "client_logo_path"> & { client_logo_url: string | null };

type Props = {
  slug: string;
  role: Role;
  viewerId: string;
  today: string;
  weekStartsOn: 0 | 1;
  period: Period;
  from: string;
  to: string;
  rows: ExpenseScreenRow[];
  /** The rows shown as CSV, made on the server. */
  csv: string;
  /** First days of the closed months in the period. */
  closedMonths: string[];
  categories: ExpenseCategoryOption[];
  projects: PickerProject[];
  people: { id: string; name: string }[];
  /** The person filter; "" for everyone the viewer can see. */
  personId: string;
  project: { id: string; name: string } | null;
};

export function ExpensesScreen(props: Props) {
  const { slug, role, today, weekStartsOn, period, from, to, rows, csv, categories, projects, people, personId, project } = props;
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const toast = useToast();
  const [pending, startNav] = useTransition();
  const pageRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useStickyHead(pageRef, headRef);
  const [dialog, setDialog] = useState<ExpenseDialogState | null>(null);

  const seesPeople = role !== "member";
  const isAdmin = role === "owner" || role === "admin";
  const closed = new Set(props.closedMonths);
  const label = periodLabel(period, from, to);
  const total = rows.reduce((sum, r) => sum + r.amount_cents, 0);
  const billableTotal = rows.reduce((sum, r) => sum + (r.billable ? r.amount_cents : 0), 0);

  function go(patch: Record<string, string | null>) {
    const next = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    const q = next.toString();
    startNav(() => router.replace(`${pathname}${q ? `?${q}` : ""}`, { scroll: false }));
  }

  const inPeriod = today >= from && today <= to;
  const step = (n: number) => {
    const d = stepPeriod(period, from, n, weekStartsOn);
    go({ date: d <= today && stepPeriod(period, d, 1, weekStartsOn) > today ? null : d });
  };

  function add() {
    setDialog({ expense: null, date: inPeriod ? today : from, projectId: project?.id ?? null });
  }

  function edit(r: ExpenseScreenRow) {
    setDialog({ expense: r, date: r.spent_date, lock: expenseLock(r, closed) });
  }

  function remove(r: ExpenseScreenRow) {
    void deleteExpenseAction(slug, r.id)
      .then((res) => toast.show(res.ok ? { message: "Expense deleted." } : { message: res.error, tone: "error" }))
      .catch(() => toast.show({ message: "Could not reach the server. Try again.", tone: "error" }));
  }

  function showReceipt(r: ExpenseScreenRow) {
    void openReceipt(slug, r.id).then((res) => {
      if (!res.ok) toast.show({ message: res.error, tone: "error" });
    });
  }

  function exportCsv() {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `expenses-${from}-to-${to}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const specs: ColumnSpec[] = [
    { key: "date", width: 108, phoneWidth: 64 },
    ...(seesPeople ? [{ key: "person", width: 124, hide: "narrow" as const }] : []),
    { key: "project", min: 120 },
    { key: "category", width: 128, hide: "tablet" },
    // The project and the notes share the free space; the notes give way first.
    { key: "notes", min: 140, hide: "desktop" },
    { key: "amount", width: 104, phoneWidth: 84 },
    { key: "billable", width: 76, hide: "phone" },
    { key: "receipt", width: 76, phoneWidth: 52, resizable: false },
    { key: "state", width: 120, hide: "narrow" },
    { key: "menu", width: 44, resizable: false, hide: "phone" },
  ];
  const sizing = useColumnSizing(seesPeople ? "expenses.list.people" : "expenses.list", specs);
  const td = sizing.cell;

  const menuFor = (r: ExpenseScreenRow): MenuItem[] => [
    { kind: "button", label: "Edit expense", icon: <IconEdit size={16} />, onSelect: () => edit(r) },
    { kind: "button", label: "Delete expense", icon: <IconDelete size={16} />, danger: true, onSelect: () => remove(r) },
  ];

  return (
    <div className={listStyles.page} ref={pageRef}>
      <div className={listStyles.stickyHead} ref={headRef}>
        <div className={listStyles.headRow}>
          <h1 className={listStyles.title}>Expenses</h1>
          <div className={listStyles.headActions}>
            <Button variant="highlight" icon={<IconAdd />} onClick={add}>
              Add expense
            </Button>
          </div>
        </div>
        <div className={listStyles.toolbar} role="group" aria-label="Expenses shown">
          <Tabs
            aria-label="Period"
            size="sm"
            value={period}
            onChange={(v) => go({ period: v === "week" ? "week" : null, date: inPeriod ? null : from })}
            items={[
              { value: "week", label: "Week" },
              { value: "month", label: "Month" },
            ]}
          />
          <span className={listStyles.weekStepper}>
            <IconButton size="sm" variant="secondary" label={period === "week" ? "Previous week" : "Previous month"} icon={<IconPrevious size={16} />} onClick={() => step(-1)} />
            <span className={`${listStyles.weekStepperLabel} ${styles.periodLabel}`} aria-live="polite">
              {label}
            </span>
            <IconButton size="sm" variant="secondary" label={period === "week" ? "Next week" : "Next month"} icon={<IconNext size={16} />} onClick={() => step(1)} />
          </span>
          {inPeriod ? null : (
            <button type="button" className={styles.textButton} onClick={() => go({ date: null })}>
              {period === "week" ? "This week" : "This month"}
            </button>
          )}
          {seesPeople ? (
            <Select
              size="sm"
              aria-label="Person"
              className={listStyles.filterWide}
              value={personId}
              onChange={(e) => go({ person: e.target.value || null })}
              options={[{ value: "", label: "All people" }, ...people.map((p) => ({ value: p.id, label: p.name }))]}
            />
          ) : null}
          {project ? (
            <button type="button" className={styles.textButton} onClick={() => go({ project: null })}>
              Show every project{project.name ? `, not only ${project.name}` : ""}
            </button>
          ) : null}
          <div className={listStyles.toolbarEnd}>
            <span className={listStyles.count} aria-live="polite">
              {countText(rows.length, "expense", "expenses")}
            </span>
            <IconButton size="sm" variant="secondary" label="Export these expenses as CSV" icon={<IconExport size={16} />} disabled={rows.length === 0} onClick={exportCsv} />
          </div>
        </div>
      </div>

      <div aria-busy={pending || undefined} className={pending ? styles.pending : undefined}>
        {rows.length > 0 ? (
          <SizedTable sizing={sizing} cardClassName={tableStyles.scroller} className={`${tableStyles.table} ${tableStyles.clickable} ${listStyles.table}`} caption={`Expenses, ${label}`}>
            <thead>
              <tr>
                <HeadCell sizing={sizing} col="date" label="Date">
                  Date
                </HeadCell>
                {seesPeople ? (
                  <HeadCell sizing={sizing} col="person" label="Person">
                    Person
                  </HeadCell>
                ) : null}
                <HeadCell sizing={sizing} col="project" label="Client and project">
                  Client and project
                </HeadCell>
                <HeadCell sizing={sizing} col="category" label="Category">
                  Category
                </HeadCell>
                <HeadCell sizing={sizing} col="notes" label="Notes">
                  Notes
                </HeadCell>
                <HeadCell sizing={sizing} col="amount" label="Amount" className={tableStyles.numeric}>
                  Amount
                </HeadCell>
                <HeadCell sizing={sizing} col="billable" label="Billable">
                  Billable
                </HeadCell>
                <HeadCell sizing={sizing} col="receipt" label="Receipt">
                  Receipt
                </HeadCell>
                <HeadCell sizing={sizing} col="state" label="Locked">
                  <span className="visually-hidden">Locked</span>
                </HeadCell>
                <HeadCell sizing={sizing} col="menu" label="Actions">
                  <span className="visually-hidden">Actions</span>
                </HeadCell>
              </tr>
            </thead>
            <tbody onKeyDown={onRowsKeyDown}>
              {rows.map((r, i) => (
                <tr
                  key={r.id}
                  className={`${listStyles.row} ${styles.row}`}
                  data-list-row=""
                  tabIndex={i === 0 ? 0 : -1}
                  onClick={() => edit(r)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) edit(r);
                  }}
                >
                  <td {...td("date")}>
                    <span className={styles.weekday}>{shortDate(r.spent_date).slice(0, 5)}</span>
                    {shortDate(r.spent_date).slice(5)}
                  </td>
                  {seesPeople ? (
                    <td {...td("person")}>
                      <Tooltip label={r.member_name} ifTruncated>
                        <span className={styles.truncate} data-truncate="">
                          {r.member_name}
                        </span>
                      </Tooltip>
                    </td>
                  ) : null}
                  <td {...td("project")}>
                    <span className={listStyles.nameCell}>
                      <span className={listStyles.rowLogo}>
                        <Logo name={r.client_name} src={r.client_logo_url} size={20} />
                      </span>
                      <Tooltip label={`${r.client_name} / ${r.project_name}`} ifTruncated>
                        <span className={listStyles.names} data-truncate="">
                          <span className={listStyles.primary}>{r.client_name}</span>
                          <span className={listStyles.secondary}>{r.project_name}</span>
                        </span>
                      </Tooltip>
                    </span>
                  </td>
                  <td {...td("category")}>
                    <span className={listStyles.muted}>{r.category_name}</span>
                  </td>
                  <td {...td("notes")}>
                    {r.notes ? (
                      <Tooltip label={r.notes} ifTruncated>
                        <span className={styles.truncate} data-truncate="">
                          {r.notes}
                        </span>
                      </Tooltip>
                    ) : null}
                  </td>
                  <td {...td("amount", tableStyles.numeric)}>
                    <span className={styles.amount}>
                      <span className={styles.figure}>{dollars(r.amount_cents)}</span>
                      {r.units !== null && r.unit_name ? <span className={styles.units}>{unitText(r.units, r.unit_name)}</span> : null}
                    </span>
                  </td>
                  <td {...td("billable")}>
                    {r.billable ? (
                      <span className={styles.check} role="img" aria-label="Billable">
                        <IconCheck size={16} />
                      </span>
                    ) : null}
                  </td>
                  <td {...td("receipt", styles.iconCell)} onClick={(e) => e.stopPropagation()}>
                    {r.receipt_path ? (
                      <IconButton size="sm" label={`Open receipt${r.receipt_name ? ` ${r.receipt_name}` : ""}`} icon={<IconReceipt size={16} />} onClick={() => showReceipt(r)} />
                    ) : null}
                  </td>
                  <td {...td("state")}>
                    <LockCell slug={slug} lock={expenseLock(r, closed)} />
                  </td>
                  <td {...td("menu")}>
                    <RowMenu label={`Actions for the expense on ${shortDate(r.spent_date)}`} items={menuFor(r)} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td {...td("date")}>Total</td>
                {seesPeople ? <td {...td("person")} /> : null}
                <td {...td("project")} />
                <td {...td("category")} />
                <td {...td("notes")} />
                <td {...td("amount", tableStyles.numeric)}>
                  <span className={styles.figure}>{dollars(total)}</span>
                </td>
                <td {...td("billable")}>
                  {billableTotal > 0 && billableTotal !== total ? (
                    <Tooltip label="Billable">
                      <span className={styles.subFigure} tabIndex={0}>
                        {dollars(billableTotal)}
                      </span>
                    </Tooltip>
                  ) : null}
                </td>
                <td {...td("receipt")} />
                <td {...td("state")} />
                <td {...td("menu")} />
              </tr>
            </tfoot>
          </SizedTable>
        ) : (
          <EmptyState
            title={`No expenses in ${label}`}
            description={project ? `No expenses on ${project.name || "this project"} in this ${period}.` : personId ? `This person has no expenses in this ${period}.` : `Add an expense with its receipt, and it appears here.`}
            action={
              <Button variant="primary" size="sm" onClick={add}>
                Add expense
              </Button>
            }
          />
        )}
      </div>

      <ExpenseDialog
        slug={slug}
        state={dialog}
        onClose={() => setDialog(null)}
        projects={projects}
        categories={categories}
        canSetBillableAll={isAdmin}
        onProjectCreated={async () => router.refresh()}
      />
    </div>
  );
}

function LockCell({ slug, lock }: { slug: string; lock: ExpenseLock }) {
  if (!lock) return null;
  if (lock.kind === "closed") return <span className={listStyles.muted}>Closed month</span>;
  const text = `On invoice ${lock.number}`;
  if (!lock.invoiceId) return <span className={listStyles.muted}>{text}</span>;
  return (
    <Link href={`/w/${slug}/invoices/${lock.invoiceId}`} className={styles.link} onClick={(e) => e.stopPropagation()}>
      {text}
    </Link>
  );
}
