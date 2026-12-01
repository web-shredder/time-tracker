"use client";

import { useState } from "react";
import { formatMoney, moneyInputValue, parseOptionalMoney } from "@/domain/money";
import { setProjectBilling, type ProjectBillingMonth } from "@/server/billings";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconCheck, IconClose, IconEdit } from "@/ui/icons";
import { Table, type TableColumn } from "@/ui/Table";
import { FormError, useRun } from "../../_manage/shared";
import styles from "../../_manage/manage.module.css";

function monthLabel(month: string): string {
  return new Date(`${month}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

/**
 * The project's billed amounts by month, newest first. A retainer lists each month of its terms
 * with the standing fee beside the billed amount; the reports use the billed amount where there
 * is one. Owners and admins add and change amounts in place; a managing manager reads them.
 */
export function BillingTab({
  slug,
  projectId,
  isRetainer,
  months,
  currentMonth,
  canEdit,
}: {
  slug: string;
  projectId: string;
  isRetainer: boolean;
  months: ProjectBillingMonth[];
  currentMonth: string;
  canEdit: boolean;
}) {
  const { run, pending } = useRun();
  const [editing, setEditing] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [newMonth, setNewMonth] = useState(currentMonth.slice(0, 7));
  const [newAmount, setNewAmount] = useState("");
  const [newNote, setNewNote] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const startEdit = (m: ProjectBillingMonth) => {
    setEditing(m.month);
    setAmount(moneyInputValue(m.cents));
    setNote(m.note);
    setError(null);
  };
  const save = (month: string, amountText: string, noteText: string, onError: (e: string) => void, onOk: () => void) => {
    const parsed = parseOptionalMoney(amountText);
    if (!parsed.ok) {
      onError(parsed.error);
      return;
    }
    run(() => setProjectBilling(slug, { projectId, month, amountCents: parsed.value, note: noteText }), {
      success: parsed.value === null ? `Removed the billed amount for ${monthLabel(month)}.` : `Saved ${formatMoney(parsed.value)} for ${monthLabel(month)}.`,
      onOk,
      onError,
    });
  };

  const columns: TableColumn<ProjectBillingMonth>[] = [
    { key: "month", header: "Month", render: (m) => <span className={styles.nameText}>{monthLabel(m.month)}</span> },
    {
      key: "billed",
      header: "Billed",
      width: 148,
      numeric: true,
      render: (m) =>
        editing === m.month ? (
          <Input
            className={styles.cellInput}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            aria-label={`Billed amount for ${monthLabel(m.month)}`}
            placeholder={m.standingCents !== null ? moneyInputValue(m.standingCents) : "$0.00"}
            data-autofocus
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") save(m.month, amount, note, setError, () => setEditing(null));
              if (e.key === "Escape") setEditing(null);
            }}
          />
        ) : m.cents !== null ? (
          formatMoney(m.cents)
        ) : null,
    },
    ...(isRetainer
      ? [
          {
            key: "standing",
            header: "Standing fee",
            width: 128,
            numeric: true,
            hideOnMobile: true,
            render: (m: ProjectBillingMonth) => (m.standingCents !== null ? <span className={styles.faint}>{formatMoney(m.standingCents)}</span> : null),
          },
        ]
      : []),
    {
      key: "note",
      header: "Note",
      hide: "narrow",
      render: (m) =>
        editing === m.month ? (
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label={`Note for ${monthLabel(m.month)}`}
            maxLength={500}
            onKeyDown={(e) => {
              if (e.key === "Enter") save(m.month, amount, note, setError, () => setEditing(null));
              if (e.key === "Escape") setEditing(null);
            }}
          />
        ) : (
          <span className={styles.muted}>{m.note}</span>
        ),
    },
    ...(canEdit
      ? [
          {
            key: "actions",
            header: <span className="visually-hidden">Actions</span>,
            label: "Actions",
            fixed: true,
            width: 88,
            render: (m: ProjectBillingMonth) =>
              editing === m.month ? (
                <div className={styles.rowActions}>
                  <IconButton size="sm" label="Save" icon={<IconCheck size={16} />} loading={pending} onClick={() => save(m.month, amount, note, setError, () => setEditing(null))} />
                  <IconButton size="sm" label="Cancel" icon={<IconClose size={16} />} onClick={() => setEditing(null)} />
                </div>
              ) : (
                <div className={styles.rowActions}>
                  <IconButton size="sm" label={`Edit the billed amount for ${monthLabel(m.month)}`} icon={<IconEdit size={16} />} onClick={() => startEdit(m)} />
                </div>
              ),
          },
        ]
      : []),
  ];

  return (
    <div className={styles.stack}>
      <p className={styles.note}>
        {isRetainer
          ? "What the client was billed each month. A month without a billed amount counts the standing fee from the terms."
          : "What the client was billed each month. A month without a billed amount counts no fee for a fixed-fee project, and hours at each person's rate for an hourly project."}
      </p>
      {months.length ? (
        <Table tableKey={isRetainer ? "project.billing.retainer" : "project.billing"} caption="Billed amounts by month" columns={columns} rows={months} rowKey={(m) => m.month} />
      ) : (
        <EmptyState title="No billed amounts" description={canEdit ? "Add the amount billed for a month below." : "No month has a billed amount yet."} />
      )}
      <FormError error={error} />
      {canEdit ? (
        <form
          className={styles.addRow}
          onSubmit={(e) => {
            e.preventDefault();
            setAddError(null);
            if (!/^\d{4}-\d{2}$/.test(newMonth)) {
              setAddError("Choose a month.");
              return;
            }
            if (newAmount.trim() === "") {
              setAddError("Enter the amount billed.");
              return;
            }
            save(`${newMonth}-01`, newAmount, newNote, setAddError, () => {
              setNewAmount("");
              setNewNote("");
            });
          }}
        >
          <Input type="month" value={newMonth} onChange={(e) => setNewMonth(e.target.value)} aria-label="Month" />
          <Input className={styles.cellInput} value={newAmount} onChange={(e) => setNewAmount(e.target.value)} inputMode="decimal" placeholder="$0.00" aria-label="Amount billed" />
          <Input value={newNote} onChange={(e) => setNewNote(e.target.value)} placeholder="Note (optional)" aria-label="Note" maxLength={500} />
          <Button type="submit" size="sm" loading={pending}>
            Add billed amount
          </Button>
          <FormError error={addError} />
        </form>
      ) : null}
    </div>
  );
}
