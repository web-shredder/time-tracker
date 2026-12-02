"use client";

// Add expense and Edit expense: the project (grouped by client, with "New project" at the end),
// the expense category, the date, the amount or, for a unit category such as mileage, the units
// with the amount worked out live, the notes, the billable flag and the receipt. A new expense's
// receipt uploads once the expense is saved; an existing one's receipt changes at once.

import { useRef, useState } from "react";
import type { ExpenseInput } from "@/server/invoicing/expenses";
import { createExpenseAction, deleteExpenseAction, removeReceiptAction, updateExpenseAction } from "@/server/invoicing/actions";
import type { PickerProject } from "@/server/time-types";
import { Button } from "@/ui/Button";
import { Combobox } from "@/ui/Combobox";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Textarea } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconClose, IconReceipt } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { useToast } from "@/ui/Toast";
import { useCreate, type CreatedProject } from "../_create/CreateProvider";
import { FormError } from "../_manage/shared";
import { projectOptions } from "../time/projectOptions";
import { dollars, parseMoney, parseUnits, RECEIPT_ACCEPT, unitAmountCents, unitPlural, unitPrice, type ExpenseLock } from "./expenseMath";
import { openReceipt, receiptProblem, uploadReceipt } from "./receipts";
import styles from "./expenses.module.css";

export type ExpenseCategoryOption = { id: string; name: string; unit_name: string | null; unit_price_cents: number | null; archived_at: string | null };

/** The expense the dialog edits, with the names of a project the person can no longer pick. */
export type ExpenseDraft = {
  id: string;
  project_id: string;
  category_id: string;
  spent_date: string;
  units: number | null;
  unit_price_cents: number | null;
  amount_cents: number;
  notes: string;
  billable: boolean;
  receipt_path: string | null;
  receipt_name: string | null;
  project_name?: string;
  project_type?: string;
  client_name?: string;
  client_logo_url?: string | null;
};

export type ExpenseDialogState = {
  /** The expense being edited, or null to add one. */
  expense: ExpenseDraft | null;
  date: string;
  projectId?: string | null;
  /** Adds the expense for this person (a manager or admin on someone else's Time screen). */
  memberId?: string;
  lock?: ExpenseLock;
};

export type ExpenseDialogProps = {
  slug: string;
  state: ExpenseDialogState | null;
  onClose: () => void;
  /** The projects the person can add expenses to: the Time screen's project picker. */
  projects: PickerProject[];
  categories: ExpenseCategoryOption[];
  /** Owners and admins set the billable flag on every project. */
  canSetBillableAll?: boolean;
  /** Reads the project list again after a project is created from the picker. */
  onProjectCreated?: () => Promise<unknown>;
  onSaved?: () => void;
};

export function ExpenseDialog(props: ExpenseDialogProps) {
  const { state } = props;
  return (
    <Dialog open={state !== null} onClose={props.onClose} title={state?.expense ? "Edit expense" : "Add expense"} width="md">
      {state ? <ExpenseForm key={state.expense?.id ?? `new-${state.date}-${state.projectId ?? ""}`} {...props} state={state} /> : null}
    </Dialog>
  );
}

const NOT_BILLABLE_TYPES = new Set(["internal", "time_off"]);

function ExpenseForm({ slug, state, onClose, projects, categories, canSetBillableAll = false, onProjectCreated, onSaved }: ExpenseDialogProps & { state: ExpenseDialogState }) {
  const toast = useToast();
  const create = useCreate();
  const e = state.expense;
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const [projectId, setProjectId] = useState<string | null>(e?.project_id ?? state.projectId ?? null);
  const firstCategory = categories.find((c) => !c.archived_at)?.id ?? "";
  const [categoryId, setCategoryId] = useState(e?.category_id ?? firstCategory);
  const [date, setDate] = useState(e?.spent_date ?? state.date);
  const [amount, setAmount] = useState(e && e.units === null ? (e.amount_cents / 100).toFixed(2) : "");
  const [units, setUnits] = useState(e && e.units !== null ? String(e.units) : "");
  const [notes, setNotes] = useState(e?.notes ?? "");
  const [billable, setBillable] = useState<boolean | null>(null);
  const [receipt, setReceipt] = useState<{ name: string } | null>(e?.receipt_path ? { name: e.receipt_name ?? "Receipt" } : null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);

  // A project the person can no longer pick, or one just created, stays selectable here.
  const options = projectOptions(projects);
  const project = projects.find((p) => p.id === projectId);
  if (projectId && !project && created?.id === projectId) {
    options.unshift({ value: created.id, label: created.name, group: created.clientName, leading: <Logo name={created.clientName} src={created.clientLogoUrl} size={16} /> });
  } else if (projectId && !project && e && e.project_id === projectId) {
    options.unshift({
      value: projectId,
      label: e.project_name ?? "Project",
      group: e.client_name ?? "",
      leading: <Logo name={e.client_name || "Project"} src={e.client_logo_url} size={16} />,
    });
  }

  const category = categories.find((c) => c.id === categoryId);
  const categoryOptions = categories
    .filter((c) => !c.archived_at || c.id === categoryId)
    .map((c) => ({ value: c.id, label: c.archived_at ? `${c.name} (archived)` : c.name }));
  const unit = category?.unit_name ?? null;
  // An existing unit expense keeps the price it was saved with while it stays in its category.
  const price = category && unit ? (e && e.category_id === category.id && e.unit_price_cents !== null ? e.unit_price_cents : (category.unit_price_cents ?? 0)) : null;
  const parsedUnits = parseUnits(units);

  const projectType = project?.type ?? (projectId === e?.project_id ? e?.project_type : undefined);
  const forcedOff = projectType !== undefined && NOT_BILLABLE_TYPES.has(projectType);
  const canSetBillable = !forcedOff && (canSetBillableAll || project?.canSetBillable === true);
  const defaultBillable = e && e.project_id === projectId ? e.billable : !forcedOff;
  const shownBillable = forcedOff ? false : (billable ?? defaultBillable);

  function read(): ExpenseInput | null {
    const next: Record<string, string> = {};
    if (!projectId) next.project = "Choose a project.";
    if (!category) next.category = "Choose an expense category.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) next.date = "Enter a real date.";
    let amountCents: number | null = null;
    if (unit) {
      if (parsedUnits === null) next.units = `Enter the number of ${unitPlural(unit)}, with up to two decimals.`;
    } else {
      amountCents = parseMoney(amount);
      if (amountCents === null) next.amount = "Enter the amount, like 24.50.";
    }
    if (notes.length > 2000) next.notes = "Keep the notes under 2,000 characters.";
    setErrors(next);
    if (Object.keys(next).length > 0) return null;
    return {
      projectId: projectId!,
      categoryId,
      spentDate: date,
      ...(unit ? { units: parsedUnits } : { amountCents }),
      notes: notes.trim(),
      ...(canSetBillable ? { billable: shownBillable } : {}),
      ...(!e && state.memberId ? { memberId: state.memberId } : {}),
    };
  }

  async function submit() {
    const input = read();
    if (!input) return;
    setBusy(true);
    setFormError(null);
    try {
      const r = e ? await updateExpenseAction(slug, e.id, input) : await createExpenseAction(slug, input);
      if (!r.ok) {
        setFormError(r.error);
        return;
      }
      if (!e && pendingFile && "id" in r) {
        const u = await uploadReceipt(slug, r.id as string, pendingFile);
        if (!u.ok) toast.show({ message: `Expense added without the receipt. ${u.error}`, tone: "error" });
        else toast.show({ message: "Expense added." });
      } else {
        toast.show({ message: e ? "Expense saved." : "Expense added." });
      }
      onSaved?.();
      onClose();
    } catch {
      setFormError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    const problem = receiptProblem(file);
    if (problem) {
      setErrors((x) => ({ ...x, receipt: problem }));
      return;
    }
    setErrors((x) => ({ ...x, receipt: "" }));
    if (!e) {
      setPendingFile(file);
      return;
    }
    setReceiptBusy(true);
    const r = await uploadReceipt(slug, e.id, file);
    setReceiptBusy(false);
    if (!r.ok) {
      setErrors((x) => ({ ...x, receipt: r.error }));
      return;
    }
    setReceipt({ name: file.name });
    toast.show({ message: "Receipt attached." });
  }

  async function removeReceipt() {
    if (!e) {
      setPendingFile(null);
      return;
    }
    setReceiptBusy(true);
    const r = await removeReceiptAction(slug, e.id).catch(() => ({ ok: false as const, error: "Could not reach the server. Try again." }));
    setReceiptBusy(false);
    if (!r.ok) {
      setErrors((x) => ({ ...x, receipt: r.error }));
      return;
    }
    setReceipt(null);
    toast.show({ message: "Receipt removed." });
  }

  async function remove() {
    if (!e) return;
    setBusy(true);
    const r = await deleteExpenseAction(slug, e.id).catch(() => ({ ok: false as const, error: "Could not reach the server. Try again." }));
    setBusy(false);
    if (!r.ok) {
      setFormError(r.error);
      return;
    }
    toast.show({ message: "Expense deleted." });
    onSaved?.();
    onClose();
  }

  const shownReceipt = e ? receipt : pendingFile ? { name: pendingFile.name } : null;
  const lockText = state.lock?.kind === "closed" ? "This month is closed. Only the receipt can change." : state.lock?.kind === "invoice" ? `This expense is on invoice ${state.lock.number}. Only the receipt can change.` : null;

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        void submit();
      }}
    >
      {lockText ? <p className={styles.lockNote}>{lockText}</p> : null}
      <Field label="Project" error={errors.project}>
        <Combobox
          options={options}
          value={projectId}
          placeholder="Search projects"
          onChange={(id) => {
            setProjectId(id);
            setBillable(null);
          }}
          action={
            create?.canCreate
              ? {
                  label: () => "New project",
                  onSelect: () =>
                    create.openProject({
                      onCreated: (p) => {
                        setCreated(p);
                        setProjectId(p.id);
                        void onProjectCreated?.();
                      },
                    }),
                }
              : undefined
          }
        />
      </Field>
      <div className={styles.formRow}>
        <Field label="Expense category" error={errors.category}>
          <Select value={categoryId} placeholder="Choose a category" options={categoryOptions} onChange={(ev) => setCategoryId(ev.target.value)} />
        </Field>
        <Field label="Date" error={errors.date}>
          <Input type="date" value={date} required onChange={(ev) => setDate(ev.target.value)} />
        </Field>
      </div>
      {unit && price !== null ? (
        <Field
          label={unitPlural(unit).replace(/^./, (c) => c.toUpperCase())}
          error={errors.units}
          hint={
            <span className={styles.figures}>
              x {unitPrice(price)} per {unit} = {dollars(parsedUnits === null ? 0 : unitAmountCents(parsedUnits, price))}
            </span>
          }
        >
          <Input value={units} inputMode="decimal" autoComplete="off" placeholder="0" data-autofocus={e ? undefined : ""} className={styles.figureInput} onChange={(ev) => setUnits(ev.target.value)} />
        </Field>
      ) : (
        <Field label="Amount" error={errors.amount}>
          <Input value={amount} inputMode="decimal" autoComplete="off" placeholder="0.00" data-autofocus={e ? undefined : ""} className={styles.figureInput} onChange={(ev) => setAmount(ev.target.value)} />
        </Field>
      )}
      <Field label="Notes" error={errors.notes}>
        <Textarea rows={2} value={notes} onChange={(ev) => setNotes(ev.target.value)} />
      </Field>
      <div className={styles.formLine}>
        <span className={styles.formLabel}>Billable</span>
        {canSetBillable ? (
          <Switch checked={shownBillable} onChange={setBillable} label="Billable" />
        ) : (
          <span className={styles.muted}>{shownBillable ? "Billable" : "Not billable"}</span>
        )}
      </div>
      <div className={styles.receiptField}>
        <span className={styles.formLabel}>Receipt</span>
        <div className={styles.receiptBody}>
          {shownReceipt ? (
            <span className={styles.receiptFile}>
              <IconReceipt size={16} aria-hidden="true" />
              {e && receipt ? (
                <button
                  type="button"
                  className={styles.receiptName}
                  onClick={() => {
                    void openReceipt(slug, e.id).then((r) => {
                      if (!r.ok) toast.show({ message: r.error, tone: "error" });
                    });
                  }}
                >
                  {shownReceipt.name}
                </button>
              ) : (
                <span className={styles.receiptName}>{shownReceipt.name}</span>
              )}
              <IconButton size="sm" label="Remove receipt" icon={<IconClose size={14} />} loading={receiptBusy && Boolean(e)} onClick={() => void removeReceipt()} />
            </span>
          ) : null}
          <span className={styles.receiptActions}>
            <Button size="sm" variant="secondary" loading={receiptBusy} onClick={() => fileRef.current?.click()}>
              {shownReceipt ? "Replace receipt" : "Attach receipt"}
            </Button>
            <Button size="sm" variant="secondary" className={styles.camera} disabled={receiptBusy} onClick={() => cameraRef.current?.click()}>
              Take photo
            </Button>
          </span>
          <input
            ref={fileRef}
            type="file"
            accept={RECEIPT_ACCEPT}
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(ev) => {
              void onFile(ev.target.files?.[0]);
              ev.target.value = "";
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(ev) => {
              void onFile(ev.target.files?.[0]);
              ev.target.value = "";
            }}
          />
          {errors.receipt ? (
            <p className={styles.fieldError} role="alert">
              {errors.receipt}
            </p>
          ) : (
            <p className={styles.fieldHint}>A photo or a PDF, up to 10 MB.</p>
          )}
        </div>
      </div>
      <FormError error={formError} />
      <div className={styles.formFooter}>
        {e ? (
          <Button variant="dangerQuiet" disabled={busy} onClick={() => void remove()}>
            Delete expense
          </Button>
        ) : null}
        <div className={styles.formPrimary}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {e ? "Save" : "Add expense"}
          </Button>
        </div>
      </div>
    </form>
  );
}
