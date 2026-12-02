"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { PAYMENT_TERMS, type PaymentTerm } from "@/domain/invoices/dates";
import { longDate } from "@/domain/invoices/templates";
import { todayIn } from "@/domain/week";
import { formatCurrency, parsePercent } from "@/domain/invoices/totals";
import { parseOptionalHours } from "@/domain/money";
import {
  convertEstimateAction,
  deleteEstimateAction,
  documentLinkAction,
  duplicateEstimateAction,
  estimateStateAction,
  rotateLinkAction,
  saveEstimateAction,
} from "@/server/invoicing/actions";
import type { EstimateDetail } from "@/server/invoicing/estimates";
import type { DocClient, DocMember, DocProject } from "@/server/invoicing/pages";
import type { BillingSettings, ClientContact } from "@/server/invoicing/settings";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { IconBack, IconCheck, IconClose, IconDelete, IconDuplicate, IconEmail, IconExport, IconInvoices, IconLink, IconRestore, IconReturnToDraft } from "@/ui/icons";
import { IconButton } from "@/ui/IconButton";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { useToast } from "@/ui/Toast";
import { useCreate } from "../../_create/CreateProvider";
import { RowMenu, type MenuItem } from "../../_lists/parts";
import { FormError, useRun } from "../../_manage/shared";
import { DocumentSheet, checkLine, lineFromRow, type SheetHeader, type SheetLine } from "../../_documents/DocumentSheet";
import { estimateStateLabel, SaveBar, SendDialog, SidePanel, SideSection, StateTag, Timeline, type TimelineItem } from "../../_documents/parts";
import styles from "../../_documents/parts.module.css";
import own from "../estimates.module.css";

const pctText = (p: number | null) => (p === null ? "" : String(Number(p)));

function headerOf(d: EstimateDetail): SheetHeader {
  const e = d.estimate;
  return {
    clientId: e.client_id,
    number: e.number,
    issueDate: e.issue_date,
    // Estimates have no due date; the sheet does not show these for kind "estimate".
    paymentTerm: "net_30",
    dueDate: e.issue_date,
    purchaseOrder: e.purchase_order,
    subject: e.subject,
    notes: e.notes,
    taxPercent: pctText(e.tax_percent),
    tax2Percent: pctText(e.tax2_percent),
    discountPercent: pctText(e.discount_percent),
    compoundTax: e.compound_tax,
  };
}

const EVENT_TEXT: Record<string, string> = {
  created: "Created",
  sent: "Sent",
  marked_sent: "Marked as sent",
  viewed: "Viewed by the client",
  accepted: "Accepted",
  declined: "Declined",
  reopened: "Returned to sent",
  draft: "Returned to draft",
  converted: "Invoice created",
};

export function EstimateScreen({
  slug,
  today,
  timezone,
  canEdit,
  detail,
  settings,
  categories,
  clients: initialClients,
  projects,
  members,
  contacts,
  workspace,
  invoicesOn,
  invoice,
  emailOn,
}: {
  slug: string;
  today: string;
  /** The workspace's time zone, for the dates of timestamps. */
  timezone: string;
  canEdit: boolean;
  detail: EstimateDetail;
  settings: BillingSettings;
  categories: { id: string; name: string }[];
  clients: DocClient[];
  projects: DocProject[];
  members: DocMember[];
  contacts: ClientContact[];
  workspace: { name: string; logoUrl: string | null; address: string; taxId: string };
  invoicesOn: boolean;
  /** The invoice made from this estimate, when there is one. */
  invoice: { id: string; number: string } | null;
  emailOn: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const create = useCreate();
  const est = detail.estimate;
  const initialHeader = useMemo(() => headerOf(detail), [detail]);
  const initialLines = useMemo(() => detail.lines.map((l) => lineFromRow(l)), [detail]);
  const [header, setHeader] = useState(initialHeader);
  const [lines, setLines] = useState<SheetLine[]>(initialLines);
  const [clients, setClients] = useState(initialClients);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"send" | "delete" | "convert" | null>(null);
  const { run, pending } = useRun();
  // Re-sync with the server's copy after a save or an action refreshed the page.
  const [seen, setSeen] = useState(detail);
  if (seen !== detail) {
    setSeen(detail);
    setHeader(initialHeader);
    setLines(initialLines);
  }

  const answered = est.state === "accepted" || est.state === "declined";
  const editable = canEdit && !answered;
  const dirty = JSON.stringify(header) !== JSON.stringify(initialHeader) || JSON.stringify(lines) !== JSON.stringify(initialLines);
  const state = estimateStateLabel(est.state);
  const money = (c: number) => formatCurrency(c, est.currency);
  /** A timestamp's date in the workspace's time zone: "December 3, 2026". */
  const dayOf = (at: string) => longDate(todayIn(timezone, new Date(at)));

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
        saveEstimateAction(
          slug,
          est.id,
          {
            clientId: header.clientId,
            number: header.number,
            issueDate: header.issueDate,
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
            };
          }),
        ),
      { success: "Estimate saved.", onError: setSaveError },
    );
  }

  const copyLink = () =>
    run(() => documentLinkAction(slug, "estimate", est.id), {
      onOk: (r) => {
        void navigator.clipboard?.writeText(r.url);
        toast.show({ message: "Link copied." });
      },
    });

  const setState = (action: "mark_sent" | "accepted" | "declined" | "sent" | "draft", success: string) => run(() => estimateStateAction(slug, est.id, action), { success });

  const more: MenuItem[] = [];
  if (canEdit) {
    more.push({ kind: "button", label: "Duplicate estimate", icon: <IconDuplicate size={16} />, onSelect: () => run(() => duplicateEstimateAction(slug, est.id), { onOk: (r) => router.push(`/w/${slug}/estimates/${r.id}`) }) });
    if (est.state === "draft") more.push({ kind: "button", label: "Mark as sent", icon: <IconEmail size={16} />, onSelect: () => setState("mark_sent", "Estimate marked as sent.") });
    if (est.state === "sent") {
      more.push({ kind: "button", label: "Mark accepted", icon: <IconCheck size={16} />, onSelect: () => setState("accepted", "Estimate marked accepted.") });
      more.push({ kind: "button", label: "Mark declined", icon: <IconClose size={16} />, onSelect: () => setState("declined", "Estimate marked declined.") });
      more.push({ kind: "button", label: "Return to draft", icon: <IconReturnToDraft size={16} />, onSelect: () => setState("draft", "Estimate returned to draft.") });
    }
    if (answered && !est.invoice_id) more.push({ kind: "button", label: "Return to sent", icon: <IconRestore size={16} />, onSelect: () => setState("sent", "Estimate returned to sent.") });
    if (est.state !== "draft")
      more.push({ kind: "button", label: "Make a new link", icon: <IconLink size={16} />, onSelect: () => run(() => rotateLinkAction(slug, "estimate", est.id), { success: "New link made. The old link no longer opens this estimate." }) });
    more.push({ kind: "button", label: "Delete estimate", icon: <IconDelete size={16} />, danger: true, onSelect: () => setDialog("delete") });
  }

  const nameOf = (id: string | null) => members.find((m) => m.id === id)?.name ?? null;
  const timeline: TimelineItem[] = [];
  for (const e of detail.events) {
    const by = nameOf(e.member_id);
    const client = typeof e.detail?.name === "string" ? e.detail.name : null;
    const msg = e.detail?.message_id ? detail.messages.find((m) => m.id === e.detail.message_id) : null;
    const who = client ? `By ${client}` : by ? `By ${by}` : null;
    timeline.push({
      at: e.created_at,
      text: EVENT_TEXT[e.event] ?? e.event,
      detail: [msg ? `To ${msg.recipients.map((r) => r.email).join(", ")}` : null, who].filter(Boolean).join(". ") || undefined,
    });
  }
  for (const m of detail.messages.filter((x) => x.status === "failed")) {
    timeline.push({ at: m.created_at, text: "Email not sent", detail: m.error ?? undefined });
  }
  timeline.sort((a, b) => a.at.localeCompare(b.at));

  const client = clients.find((c) => c.id === est.client_id);
  const answeredAt = est.state === "accepted" ? est.accepted_at : est.state === "declined" ? est.declined_at : null;
  const answerNote = answeredAt
    ? `${est.state === "accepted" ? "Accepted" : "Declined"}${est.decided_by_name ? ` by ${est.decided_by_name}` : ""} on ${dayOf(answeredAt)}.`
    : est.state === "sent"
      ? est.sent_at
        ? `Sent ${dayOf(est.sent_at)}. No answer yet.`
        : "No answer yet."
      : "Not sent yet.";
  const canConvert = canEdit && invoicesOn && est.state === "accepted" && !est.invoice_id;

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <Link href={`/w/${slug}/estimates`} className={styles.backLink} aria-label="Estimates">
            <IconBack />
          </Link>
          <h1 className={styles.title}>Estimate {est.number}</h1>
          <StateTag {...state} />
        </div>
        <div className={styles.actions}>
          <IconButton label="Download PDF" icon={<IconExport />} onClick={() => window.open(`/api/w/${slug}/documents/estimate/${est.id}/pdf`, "_blank", "noopener")} />
          {canEdit && est.state !== "draft" ? <IconButton label="Copy link to the estimate page" icon={<IconLink />} onClick={copyLink} /> : null}
          {more.length ? <RowMenu label="More estimate actions" items={more} /> : null}
          {canEdit && (est.state === "draft" || est.state === "sent") ? (
            <Button variant={est.state === "draft" ? "highlight" : "secondary"} icon={<IconEmail />} onClick={() => setDialog("send")} disabled={dirty}>
              {est.state === "draft" ? "Send estimate" : "Send again"}
            </Button>
          ) : null}
        </div>
      </div>

      <div className={styles.layout}>
        <DocumentSheet
          kind="estimate"
          editable={editable}
          clientEditable={est.state === "draft"}
          header={header}
          onHeader={setHeader}
          lines={lines}
          onLines={setLines}
          workspace={workspace}
          clients={clients}
          projects={projects}
          categories={categories}
          taxNames={{ tax: settings.tax_name, tax2: settings.tax2_name }}
          currency={est.currency}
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
        />

        <SidePanel>
          <SideSection title="Total">
            <p className={styles.figure}>{money(est.total_cents)}</p>
            <p className={styles.figureNote}>{answerNote}</p>
            {est.first_viewed_at ? <p className={styles.figureNote}>Viewed by the client {dayOf(est.first_viewed_at)}.</p> : null}
            {answered && canEdit ? <p className={styles.lockNote}>An answered estimate is locked. Return it to sent to change it.</p> : null}
          </SideSection>

          {invoice || canConvert ? (
            <SideSection title="Invoice">
              {invoice ? (
                <p className={styles.figureNote}>
                  {invoicesOn ? (
                    <Link href={`/w/${slug}/invoices/${invoice.id}`} className={own.link}>
                      Invoice {invoice.number}
                    </Link>
                  ) : (
                    `Invoice ${invoice.number}`
                  )}{" "}
                  was created from this estimate.
                </p>
              ) : (
                <>
                  <p className={styles.figureNote}>Turn the accepted estimate into a draft invoice with its lines.</p>
                  <div className={styles.sideButtons}>
                    <Button variant="highlight" icon={<IconInvoices />} onClick={() => setDialog("convert")}>
                      Create invoice
                    </Button>
                  </div>
                </>
              )}
            </SideSection>
          ) : null}

          <SideSection title="History">
            <Timeline items={timeline} />
          </SideSection>
        </SidePanel>
      </div>

      {editable ? (
        <SaveBar
          dirty={dirty}
          pending={pending}
          error={saveError}
          onSave={save}
          onDiscard={() => {
            setHeader(initialHeader);
            setLines(initialLines);
            setSaveError(null);
          }}
        />
      ) : null}

      {dialog === "send" ? (
        <SendDialog
          open
          onClose={() => setDialog(null)}
          slug={slug}
          kind="estimate"
          id={est.id}
          clientId={est.client_id}
          contacts={contacts}
          subject={settings.estimate_email_subject}
          body={settings.estimate_email_body}
          emailOn={emailOn}
          values={{ number: est.number, amount: money(est.total_cents), issueDate: longDate(est.issue_date), client: client?.name ?? "", workspace: workspace.name }}
        />
      ) : null}
      {dialog === "delete" ? (
        <DeleteDialog slug={slug} id={est.id} number={est.number} onClose={() => setDialog(null)} onDeleted={() => router.push(`/w/${slug}/estimates`)} />
      ) : null}
      {dialog === "convert" ? (
        <ConvertDialog
          slug={slug}
          id={est.id}
          today={today}
          defaultTerm={settings.payment_term}
          defaultName={est.subject.trim() || `Estimate ${est.number}`}
          subtotal={money(est.subtotal_cents)}
          projects={projects.filter((p) => p.clientId === est.client_id && !p.archived)}
          onClose={() => setDialog(null)}
          onDone={(invoiceId) => router.push(`/w/${slug}/invoices/${invoiceId}`)}
        />
      ) : null}
    </div>
  );
}

function ConvertDialog({
  slug,
  id,
  today,
  defaultTerm,
  defaultName,
  subtotal,
  projects,
  onClose,
  onDone,
}: {
  slug: string;
  id: string;
  today: string;
  defaultTerm: PaymentTerm;
  defaultName: string;
  subtotal: string;
  projects: DocProject[];
  onClose: () => void;
  onDone: (invoiceId: string) => void;
}) {
  const [issueDate, setIssueDate] = useState(today);
  const [term, setTerm] = useState<PaymentTerm>(defaultTerm);
  const [newProject, setNewProject] = useState(false);
  const [name, setName] = useState(defaultName);
  const [hours, setHours] = useState("");
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();

  function submit() {
    setError(null);
    let createProject: { name: string; budgetMinutes: number | null } | null = null;
    if (newProject) {
      if (!name.trim()) {
        setError("Enter a project name.");
        return;
      }
      const h = parseOptionalHours(hours);
      if (!h.ok) {
        setError(h.error);
        return;
      }
      createProject = { name: name.trim(), budgetMinutes: h.value };
    }
    run(() => convertEstimateAction(slug, id, { issueDate, paymentTerm: term, projectId: newProject ? null : projectId || null, createProject }), {
      success: "Invoice created.",
      onOk: (r) => onDone(r.invoiceId),
      onError: setError,
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Create invoice"
      description="A draft invoice with the estimate's lines. You can change it before sending."
      width="md"
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="convert-estimate-form" loading={pending}>
            Create invoice
          </Button>
        </>
      }
    >
      <form
        id="convert-estimate-form"
        className={own.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="Issue date">
          <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required />
        </Field>
        <Field label="Payment term">
          <Select value={term} onChange={(e) => setTerm(e.target.value as PaymentTerm)} options={PAYMENT_TERMS.map((t) => ({ value: t.value, label: t.label }))} />
        </Field>
        <Switch checked={newProject} onChange={setNewProject} label="Also create a fixed-fee project" text="Also create a fixed-fee project" />
        {newProject ? (
          <div className={own.choice}>
            <Field label="Project name">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
            </Field>
            <Field label="Hours budget" hint={`Optional. The project's fee is the estimate's subtotal, ${subtotal}.`}>
              <Input value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" placeholder="40" />
            </Field>
          </div>
        ) : (
          <Field label="Link the lines to an existing project" hint={projects.length ? undefined : "This client has no active projects."}>
            <Select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              disabled={!projects.length}
              options={[{ value: "", label: "No project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
            />
          </Field>
        )}
        <FormError error={error} />
      </form>
    </Dialog>
  );
}

function DeleteDialog({ slug, id, number, onClose, onDeleted }: { slug: string; id: string; number: string; onClose: () => void; onDeleted: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Delete estimate ${number}`}
      description="The estimate, its lines and its history are removed for good. A client with the link can no longer open it."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={pending} onClick={() => run(() => deleteEstimateAction(slug, id), { success: "Estimate deleted.", onOk: onDeleted, onError: setError })}>
            Delete estimate
          </Button>
        </>
      }
    >
      <FormError error={error} />
    </Dialog>
  );
}
