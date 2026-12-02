"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { daysBetween, type PaymentTerm } from "@/domain/invoices/dates";
import { longDate } from "@/domain/invoices/templates";
import { formatCurrency, parsePercent } from "@/domain/invoices/totals";
import {
  deleteInvoiceAction,
  deletePaymentAction,
  documentLinkAction,
  duplicateInvoiceAction,
  invoiceStateAction,
  recordPaymentAction,
  rotateLinkAction,
  saveInvoiceAction,
} from "@/server/invoicing/actions";
import type { InvoiceDetail } from "@/server/invoicing/invoices";
import type { DocClient, DocMember, DocProject } from "@/server/invoicing/pages";
import type { BillingSettings, ClientContact } from "@/server/invoicing/settings";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { IconBack, IconDelete, IconDuplicate, IconEmail, IconExport, IconLink, IconPayment, IconRestore, IconReturnToDraft, IconWriteOff } from "@/ui/icons";
import { IconButton } from "@/ui/IconButton";
import { useToast } from "@/ui/Toast";
import { useCreate } from "../../_create/CreateProvider";
import { RowMenu, type MenuItem } from "../../_lists/parts";
import { FormError, useRun } from "../../_manage/shared";
import { DocumentSheet, checkLine, lineFromRow, type SheetHeader, type SheetLine } from "../../_documents/DocumentSheet";
import { invoiceStateLabel, SaveBar, SendDialog, SidePanel, SideSection, StateTag, Timeline, type TimelineItem } from "../../_documents/parts";
import styles from "../../_documents/parts.module.css";
import sheet from "../../_documents/documents.module.css";

const pctText = (p: number | null) => (p === null ? "" : String(Number(p)));

function headerOf(d: InvoiceDetail): SheetHeader {
  const i = d.invoice;
  return {
    clientId: i.client_id,
    number: i.number,
    issueDate: i.issue_date,
    paymentTerm: i.payment_term,
    dueDate: i.due_date,
    purchaseOrder: i.purchase_order,
    subject: i.subject,
    notes: i.notes,
    taxPercent: pctText(i.tax_percent),
    tax2Percent: pctText(i.tax2_percent),
    discountPercent: pctText(i.discount_percent),
    compoundTax: i.compound_tax,
  };
}

export function InvoiceScreen({
  slug,
  today,
  canEdit,
  detail,
  settings,
  categories,
  clients: initialClients,
  projects,
  members,
  contacts,
  workspace,
  emailOn,
}: {
  slug: string;
  today: string;
  canEdit: boolean;
  detail: InvoiceDetail;
  settings: BillingSettings;
  categories: { id: string; name: string }[];
  clients: DocClient[];
  projects: DocProject[];
  members: DocMember[];
  contacts: ClientContact[];
  workspace: { name: string; logoUrl: string | null; address: string; taxId: string };
  emailOn: boolean;
  expensesOn?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const create = useCreate();
  const inv = detail.invoice;
  const initialHeader = useMemo(() => headerOf(detail), [detail]);
  const initialLines = useMemo(
    () => detail.lines.map((l) => lineFromRow(l, (detail.placed.entries[l.id] ?? 0) + (detail.placed.expenses[l.id] ?? 0))),
    [detail],
  );
  const [header, setHeader] = useState(initialHeader);
  const [lines, setLines] = useState<SheetLine[]>(initialLines);
  const [clients, setClients] = useState(initialClients);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"send" | "payment" | "delete" | "writeoff" | null>(null);
  const { run, pending } = useRun();
  // Re-sync with the server's copy after a save or an action refreshed the page.
  const [seen, setSeen] = useState(detail);
  if (seen !== detail) {
    setSeen(detail);
    setHeader(initialHeader);
    setLines(initialLines);
  }

  const editable = canEdit && (inv.state === "draft" || inv.state === "open");
  const dirty = JSON.stringify(header) !== JSON.stringify(initialHeader) || JSON.stringify(lines) !== JSON.stringify(initialLines);
  const state = invoiceStateLabel(inv.state, inv.due_date, today);
  const money = (c: number) => formatCurrency(c, inv.currency);
  const lateDays = daysBetween(inv.due_date, today);

  function save() {
    setSaveError(null);
    const bad = lines.map(checkLine).find((c) => !c.ok);
    if (bad && !bad.ok) {
      setSaveError(bad.error);
      return;
    }
    const pct = [header.taxPercent, header.tax2Percent, header.discountPercent].map(parsePercent);
    const badPct = pct.find((p) => !p.ok);
    if (badPct && !badPct.ok) {
      setSaveError(badPct.error);
      return;
    }
    const [tax, tax2, discount] = pct.map((p) => (p.ok ? p.value : null));
    run(
      () =>
        saveInvoiceAction(
          slug,
          inv.id,
          {
            clientId: header.clientId,
            number: header.number,
            issueDate: header.issueDate,
            paymentTerm: header.paymentTerm as PaymentTerm,
            dueDate: header.dueDate,
            purchaseOrder: header.purchaseOrder,
            subject: header.subject,
            notes: header.notes,
            taxPercent: tax,
            tax2Percent: tax2,
            discountPercent: discount,
            compoundTax: header.compoundTax,
          },
          lines.map((l) => {
            const c = checkLine(l);
            return {
              id: l.id ?? null,
              categoryId: l.categoryId,
              kind: l.kind,
              description: l.description,
              quantity: c.ok ? c.quantity : "0",
              unitPriceCents: c.ok ? c.cents : "0",
              taxed: l.taxed,
              taxed2: l.taxed2,
              projectId: l.projectId,
              revenueMonth: l.revenueMonth,
            };
          }),
        ),
      { success: "Invoice saved.", onError: setSaveError },
    );
  }

  const copyLink = () =>
    run(() => documentLinkAction(slug, "invoice", inv.id), {
      onOk: (r) => {
        void navigator.clipboard?.writeText(r.url);
        toast.show({ message: "Link copied." });
      },
    });

  const more: MenuItem[] = [];
  if (canEdit) {
    more.push({ kind: "button", label: "Duplicate invoice", icon: <IconDuplicate size={16} />, onSelect: () => run(() => duplicateInvoiceAction(slug, inv.id), { onOk: (r) => router.push(`/w/${slug}/invoices/${r.id}`) }) });
    if (inv.state === "draft") more.push({ kind: "button", label: "Mark as sent", icon: <IconEmail size={16} />, onSelect: () => run(() => invoiceStateAction(slug, inv.id, "mark_sent"), { success: "Invoice marked as sent." }) });
    if (inv.state === "open" && inv.paid_cents === 0) more.push({ kind: "button", label: "Return to draft", icon: <IconReturnToDraft size={16} />, onSelect: () => run(() => invoiceStateAction(slug, inv.id, "draft"), { success: "Invoice returned to draft." }) });
    if (inv.state === "open" || inv.state === "paid") more.push({ kind: "button", label: "Write off", icon: <IconWriteOff size={16} />, onSelect: () => setDialog("writeoff") });
    if (inv.state === "closed") more.push({ kind: "button", label: "Reopen invoice", icon: <IconRestore size={16} />, onSelect: () => run(() => invoiceStateAction(slug, inv.id, "reopen"), { success: "Invoice reopened." }) });
    if (inv.state !== "draft")
      more.push({ kind: "button", label: "Make a new link", icon: <IconLink size={16} />, onSelect: () => run(() => rotateLinkAction(slug, "invoice", inv.id), { success: "New link made. The old link no longer opens this invoice." }) });
    more.push({ kind: "button", label: "Delete invoice", icon: <IconDelete size={16} />, danger: true, onSelect: () => setDialog("delete") });
  }

  const nameOf = (id: string | null) => members.find((m) => m.id === id)?.name ?? null;
  const timeline: TimelineItem[] = [];
  for (const e of detail.events) {
    const by = nameOf(e.member_id);
    const text: Record<string, string> = {
      created: "Created",
      sent: "Sent",
      marked_sent: "Marked as sent",
      viewed: "Viewed by the client",
      payment: "Payment recorded",
      payment_deleted: "Payment deleted",
      paid: "Paid in full",
      closed: "Written off",
      reopened: "Reopened",
      draft: "Returned to draft",
      reminder: "Reminder sent",
      thank_you: "Thank-you note sent",
    };
    const msg = e.detail?.message_id ? detail.messages.find((m) => m.id === e.detail.message_id) : null;
    timeline.push({
      at: e.created_at,
      text: text[e.event] ?? e.event,
      detail: [msg ? `To ${msg.recipients.map((r) => r.email).join(", ")}` : null, by ? `By ${by}` : null].filter(Boolean).join(". ") || undefined,
    });
  }
  for (const m of detail.messages.filter((x) => x.status === "failed")) {
    timeline.push({ at: m.created_at, text: "Email not sent", detail: m.error ?? undefined });
  }
  timeline.sort((a, b) => a.at.localeCompare(b.at));

  const payAside =
    settings.payment_instructions || settings.payment_url ? (
      <div>
        <p className={sheet.smallLabel}>How to pay</p>
        <p className={sheet.notesText}>
          {settings.payment_instructions}
          {settings.payment_url ? `${settings.payment_instructions ? "\n" : ""}Pay online: ${settings.payment_url}` : ""}
        </p>
      </div>
    ) : null;

  const client = clients.find((c) => c.id === inv.client_id);

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <Link href={`/w/${slug}/invoices`} className={styles.backLink} aria-label="Invoices">
            <IconBack />
          </Link>
          <h1 className={styles.title}>Invoice {inv.number}</h1>
          <StateTag {...state} />
        </div>
        <div className={styles.actions}>
          <IconButton label="Download PDF" icon={<IconExport />} onClick={() => window.open(`/api/w/${slug}/documents/invoice/${inv.id}/pdf`, "_blank", "noopener")} />
          {canEdit && inv.state !== "draft" ? <IconButton label="Copy link to the invoice page" icon={<IconLink />} onClick={copyLink} /> : null}
          {more.length ? <RowMenu label="More invoice actions" items={more} /> : null}
          {canEdit && (inv.state === "draft" || inv.state === "open") ? (
            <Button variant={inv.state === "draft" ? "highlight" : "secondary"} icon={<IconEmail />} onClick={() => setDialog("send")} disabled={dirty}>
              {inv.state === "draft" ? "Send invoice" : "Send again"}
            </Button>
          ) : null}
        </div>
      </div>

      <div className={styles.layout}>
        <DocumentSheet
          kind="invoice"
          editable={editable}
          clientEditable={inv.state === "draft"}
          header={header}
          onHeader={setHeader}
          lines={lines}
          onLines={setLines}
          workspace={workspace}
          clients={clients}
          projects={projects}
          categories={categories}
          taxNames={{ tax: settings.tax_name, tax2: settings.tax2_name }}
          currency={inv.currency}
          paidCents={inv.paid_cents}
          onCreateClient={
            create
              ? (name) =>
                  create.openClient({
                    name,
                    onCreated: (c) => {
                      setClients((list) => [...list, { id: c.id, name: c.name, logoUrl: null, archived: false }]);
                      setHeader((h) => ({ ...h, clientId: c.id }));
                    },
                  })
              : undefined
          }
          aside={payAside}
        />

        <SidePanel>
          <SideSection title={inv.state === "paid" ? "Paid" : inv.state === "closed" ? "Written off" : "Amount due"}>
            <p className={styles.figure}>{money(inv.state === "paid" ? inv.paid_cents : inv.due_cents)}</p>
            <p className={styles.figureNote}>
              {inv.state === "draft"
                ? `Due ${longDate(inv.due_date)} once sent.`
                : inv.state === "paid"
                  ? `Paid ${longDate(inv.paid_date)}.`
                  : inv.state === "closed"
                    ? `${money(inv.due_cents)} was not collected.`
                    : lateDays > 0
                      ? `${lateDays} ${lateDays === 1 ? "day" : "days"} past the due date, ${longDate(inv.due_date)}.`
                      : `Due ${longDate(inv.due_date)}.`}
            </p>
            {inv.first_viewed_at ? <p className={styles.figureNote}>Viewed by the client {longDate(inv.first_viewed_at.slice(0, 10))}.</p> : null}
            {canEdit && inv.state === "open" ? (
              <div className={styles.sideButtons}>
                <Button icon={<IconPayment />} onClick={() => setDialog("payment")}>
                  Record payment
                </Button>
              </div>
            ) : null}
            {inv.state === "draft" && canEdit ? <p className={styles.lockNote}>Entries and expenses on a draft can still change. Sending it locks them.</p> : null}
          </SideSection>

          {detail.payments.length ? (
            <SideSection title="Payments">
              <ul className={styles.payments}>
                {detail.payments.map((p) => (
                  <li key={p.id} className={styles.payment}>
                    <span className={styles.paymentDate}>
                      {longDate(p.paid_date)}
                      {p.note ? `, ${p.note}` : ""}
                    </span>
                    <span>{money(p.amount_cents)}</span>
                    {canEdit && inv.state !== "closed" ? (
                      <IconButton size="sm" variant="quiet" label="Delete payment" icon={<IconDelete />} onClick={() => run(() => deletePaymentAction(slug, p.id), { success: "Payment deleted." })} />
                    ) : (
                      <span />
                    )}
                  </li>
                ))}
              </ul>
            </SideSection>
          ) : null}

          <SideSection title="History">
            <Timeline items={timeline} />
          </SideSection>
        </SidePanel>
      </div>

      {editable ? <SaveBar dirty={dirty} pending={pending} error={saveError} onSave={save} onDiscard={() => { setHeader(initialHeader); setLines(initialLines); setSaveError(null); }} /> : null}

      {dialog === "send" ? (
        <SendDialog
          open
          onClose={() => setDialog(null)}
          slug={slug}
          kind="invoice"
          id={inv.id}
          clientId={inv.client_id}
          contacts={contacts}
          subject={settings.invoice_email_subject}
          body={settings.invoice_email_body}
          emailOn={emailOn}
          values={{ number: inv.number, amount: money(inv.total_cents), dueAmount: money(inv.due_cents), dueDate: longDate(inv.due_date), issueDate: longDate(inv.issue_date), client: client?.name ?? "", workspace: workspace.name }}
        />
      ) : null}
      {dialog === "payment" ? <PaymentDialog slug={slug} id={inv.id} dueCents={inv.due_cents} currency={inv.currency} today={today} onClose={() => setDialog(null)} /> : null}
      {dialog === "delete" ? <DeleteDialog slug={slug} id={inv.id} number={inv.number} sent={inv.state !== "draft"} onClose={() => setDialog(null)} onDeleted={() => router.push(`/w/${slug}/invoices`)} /> : null}
      {dialog === "writeoff" ? (
        <Dialog
          open
          onClose={() => setDialog(null)}
          title="Write off invoice"
          description={`${money(inv.due_cents)} will not be collected. The invoice stays in reports as invoiced, and you can reopen it later.`}
          footer={
            <>
              <Button variant="quiet" onClick={() => setDialog(null)}>Cancel</Button>
              <Button variant="danger" loading={pending} onClick={() => run(() => invoiceStateAction(slug, inv.id, "write_off"), { success: "Invoice written off.", onOk: () => setDialog(null) })}>
                Write off
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}

function PaymentDialog({ slug, id, dueCents, currency, today, onClose }: { slug: string; id: string; dueCents: number; currency: string; today: string; onClose: () => void }) {
  const [amount, setAmount] = useState((dueCents / 100).toFixed(2));
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  function submit() {
    setError(null);
    const t = amount.trim().replace(/[$,\s]/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(t)) {
      setError("Enter the amount received, like 1500.00.");
      return;
    }
    const cents = Math.round(Number(t) * 100);
    run(() => recordPaymentAction(slug, id, { amountCents: cents, paidDate: date, note }), { success: "Payment recorded.", onOk: onClose, onError: setError });
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Record payment"
      description={`${formatCurrency(dueCents, currency)} is due. The app records the payment; it does not collect it.`}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} loading={pending}>Record payment</Button>
        </>
      }
    >
      <div className={styles.sendForm}>
        <Field label="Amount received">
          <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus />
        </Field>
        <Field label="Date received">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Note" hint="Optional, such as a check number.">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        <FormError error={error} />
      </div>
    </Dialog>
  );
}

function DeleteDialog({ slug, id, number, sent, onClose, onDeleted }: { slug: string; id: string; number: string; sent: boolean; onClose: () => void; onDeleted: () => void }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Delete invoice ${number}`}
      description={
        sent
          ? "This invoice was sent. Deleting it removes it for good, releases its time entries and expenses, and takes its amounts out of revenue. Writing it off keeps the record."
          : "The draft is removed and its time entries and expenses are released."
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            loading={pending}
            disabled={sent && typed.trim().toLowerCase() !== number.toLowerCase()}
            onClick={() => run(() => deleteInvoiceAction(slug, id, sent ? typed : undefined), { success: "Invoice deleted.", onOk: onDeleted, onError: setError })}
          >
            Delete invoice
          </Button>
        </>
      }
    >
      {sent ? (
        <Field label={`Type ${number} to delete it`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </Field>
      ) : null}
      <FormError error={error} />
    </Dialog>
  );
}


