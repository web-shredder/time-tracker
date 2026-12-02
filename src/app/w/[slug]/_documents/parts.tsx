"use client";

import { useState, type ReactNode } from "react";
import { fillTemplate } from "@/domain/invoices/templates";
import { saveClientContact, sendDocumentAction } from "@/server/invoicing/actions";
import type { ClientContact } from "@/server/invoicing/settings";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Textarea } from "@/ui/Field";
import { IconAdd, IconClose } from "@/ui/icons";
import { IconButton } from "@/ui/IconButton";
import { useToast } from "@/ui/Toast";
import { FormError, useRun } from "../_manage/shared";
import styles from "./parts.module.css";

// Pieces the invoice and estimate pages share: the state tag, the timeline, the save bar and the
// send dialog.

export type StateTone = "neutral" | "accent" | "danger" | "done";

export function StateTag({ label, tone }: { label: string; tone: StateTone }) {
  return (
    <span className={styles.tag} data-tone={tone}>
      {label}
    </span>
  );
}

export function invoiceStateLabel(state: string, dueDate: string, today: string): { label: string; tone: StateTone } {
  if (state === "draft") return { label: "Draft", tone: "neutral" };
  if (state === "paid") return { label: "Paid", tone: "done" };
  if (state === "closed") return { label: "Written off", tone: "neutral" };
  if (dueDate < today) return { label: "Overdue", tone: "danger" };
  return { label: "Sent", tone: "accent" };
}

export function estimateStateLabel(state: string): { label: string; tone: StateTone } {
  if (state === "draft") return { label: "Draft", tone: "neutral" };
  if (state === "accepted") return { label: "Accepted", tone: "done" };
  if (state === "declined") return { label: "Declined", tone: "danger" };
  return { label: "Sent", tone: "accent" };
}

export type TimelineItem = { at: string; text: string; detail?: string };

export function Timeline({ items }: { items: TimelineItem[] }) {
  if (items.length === 0) return null;
  return (
    <ol className={styles.timeline}>
      {items.map((t, i) => (
        <li key={`${t.at}-${i}`} className={styles.event}>
          <span className={styles.eventText}>{t.text}</span>
          <time className={styles.eventAt} dateTime={t.at}>
            {when(t.at)}
          </time>
          {t.detail ? <span className={styles.eventDetail}>{t.detail}</span> : null}
        </li>
      ))}
    </ol>
  );
}

function when(at: string): string {
  const d = new Date(at.length === 10 ? `${at}T12:00:00Z` : at);
  return d.toLocaleString("en-US", at.length === 10 ? { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A bar pinned at the bottom of the page while the sheet has unsaved changes. */
export function SaveBar({ dirty, pending, error, onSave, onDiscard }: { dirty: boolean; pending: boolean; error: string | null; onSave: () => void; onDiscard: () => void }) {
  if (!dirty && !error) return null;
  return (
    <div className={`${styles.saveBar} glass-menu`} role="region" aria-label="Unsaved changes">
      <span className={styles.saveText} role={error ? "alert" : undefined}>{error ?? "Unsaved changes"}</span>
      <Button variant="quiet" onClick={onDiscard} disabled={pending}>
        Discard
      </Button>
      <Button variant="primary" onClick={onSave} loading={pending}>
        Save changes
      </Button>
    </div>
  );
}

export function SidePanel({ children }: { children: ReactNode }) {
  return <aside className={styles.side}>{children}</aside>;
}

export function SideSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.sideSection}>
      <h2 className={styles.sideTitle}>{title}</h2>
      {children}
    </section>
  );
}

type Values = { number: string; amount: string; dueAmount?: string; dueDate?: string; issueDate: string; client: string; workspace: string };

/**
 * Send by email: the client's saved contacts as checkboxes, addresses typed by the person (with
 * Save as a contact), the subject and message from the workspace's template, the PDF and a copy.
 * The preview fills the placeholders except the link, which is made when the email goes out.
 */
export function SendDialog({
  open,
  onClose,
  slug,
  kind,
  id,
  clientId,
  contacts,
  subject,
  body,
  values,
  emailOn,
}: {
  open: boolean;
  onClose: () => void;
  slug: string;
  kind: "invoice" | "estimate";
  id: string;
  clientId: string;
  contacts: ClientContact[];
  subject: string;
  body: string;
  values: Values;
  /** False when the installation cannot send email. */
  emailOn: boolean;
}) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(contacts.slice(0, 1).map((c) => c.email.toLowerCase())));
  const [typed, setTyped] = useState<string[]>(contacts.length ? [] : [""]);
  const [save, setSave] = useState(true);
  const [subj, setSubj] = useState(subject);
  const [text, setText] = useState(body);
  const [pdf, setPdf] = useState(true);
  const [copy, setCopy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  const toast = useToast();
  const filled = (t: string) => fillTemplate(t, { ...values, link: "(link to the " + kind + ")" });
  const typedClean = typed.map((t) => t.trim()).filter(Boolean);
  const count = chosen.size + typedClean.length;
  const label = kind === "invoice" ? "Send invoice" : "Send estimate";

  function submit() {
    setError(null);
    const recipients = [
      ...contacts.filter((c) => chosen.has(c.email.toLowerCase())).map((c) => ({ name: c.name, email: c.email })),
      ...typedClean.map((email) => ({ email, typed: true })),
    ];
    run(
      async () => {
        const r = await sendDocumentAction(slug, { kind, id, recipients, subject: subj, body: text, attachPdf: pdf, sendMeACopy: copy });
        if (r.ok && save) {
          for (const email of typedClean) await saveClientContact(slug, { clientId, name: "", email });
        }
        return r;
      },
      {
        onOk: (r) => {
          toast.show({ message: `${kind === "invoice" ? "Invoice" : "Estimate"} sent to ${r.sent} ${r.sent === 1 ? "address" : "addresses"}.${r.dryRun ? " Email is in test mode, so nothing left the server." : ""}` });
          onClose();
        },
        onError: setError,
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={label}
      width="lg"
      scroll
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="highlight" onClick={submit} loading={pending} disabled={!emailOn || count === 0 || !subj.trim() || !text.trim()}>
            {label}
          </Button>
        </>
      }
    >
      <div className={styles.sendForm}>
        {!emailOn ? <p className={styles.notice}>Email is not set up on this installation. Copy the link from the page and send it yourself.</p> : null}
        <fieldset className={styles.recipients}>
          <legend className={styles.legend}>To</legend>
          {contacts.map((c) => (
            <label key={c.id} className={styles.recipient}>
              <input
                type="checkbox"
                checked={chosen.has(c.email.toLowerCase())}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(c.email.toLowerCase());
                  else next.delete(c.email.toLowerCase());
                  setChosen(next);
                }}
              />
              <span className={styles.recipientName}>{c.name || c.email}</span>
              {c.name ? <span className={styles.recipientMeta}>{c.email}</span> : null}
              {c.title ? <span className={styles.recipientMeta}>{c.title}</span> : null}
            </label>
          ))}
          {typed.map((t, i) => (
            <div key={i} className={styles.typedRow}>
              <Input value={t} onChange={(e) => setTyped(typed.map((x, j) => (j === i ? e.target.value : x)))} placeholder="name@example.com" type="email" aria-label={`Email address ${i + 1}`} />
              <IconButton size="sm" variant="quiet" label="Remove address" icon={<IconClose />} onClick={() => setTyped(typed.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className={styles.typedActions}>
            <Button size="sm" variant="quiet" icon={<IconAdd />} onClick={() => setTyped([...typed, ""])} disabled={count >= 10}>
              Add an address
            </Button>
            {typedClean.length ? (
              <label className={styles.inlineCheck}>
                <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
                Save new addresses as contacts
              </label>
            ) : null}
          </div>
        </fieldset>
        <Field label="Subject">
          <Input value={subj} onChange={(e) => setSubj(e.target.value)} maxLength={200} />
        </Field>
        <Field label="Message" hint="Plain text. The placeholders in braces are replaced when it is sent.">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} maxLength={5000} />
        </Field>
        <details className={styles.preview}>
          <summary>Preview</summary>
          <p className={styles.previewSubject}>{filled(subj)}</p>
          <p className={styles.previewBody}>{filled(text)}</p>
        </details>
        <div className={styles.checks}>
          <label className={styles.inlineCheck}>
            <input type="checkbox" checked={pdf} onChange={(e) => setPdf(e.target.checked)} />
            Attach the PDF
          </label>
          <label className={styles.inlineCheck}>
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
            Send me a copy
          </label>
        </div>
        <FormError error={error} />
      </div>
    </Dialog>
  );
}
