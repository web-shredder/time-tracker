"use client";

import Link from "next/link";
import { useState } from "react";
import { longDate } from "@/domain/invoices/templates";
import { formatCurrency } from "@/domain/invoices/totals";
import { deleteClientContact, saveClientContact } from "@/server/invoicing/actions";
import type { ClientContact } from "@/server/invoicing/settings";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { EmptyState } from "@/ui/EmptyState";
import { Field, Input } from "@/ui/Field";
import { IconAdd, IconBack, IconDelete, IconEdit } from "@/ui/icons";
import { IconButton } from "@/ui/IconButton";
import { Logo } from "@/ui/Logo";
import { TYPE_LABELS, FormError, useRun } from "../../_manage/shared";
import { estimateStateLabel, invoiceStateLabel, StateTag } from "../../_documents/parts";
import parts from "../../_documents/parts.module.css";
import styles from "./client.module.css";
import type { EstimateBrief, InvoiceBrief } from "./page";

export function ClientScreen({
  slug,
  client,
  projects,
  contacts,
  canEdit,
  invoices,
  estimates,
  showInvoices,
  showEstimates,
}: {
  slug: string;
  client: { id: string; name: string; website: string | null; logoUrl: string | null; archived: boolean };
  projects: { id: string; name: string; type: string; archived: boolean }[];
  contacts: ClientContact[];
  canEdit: boolean;
  invoices: InvoiceBrief[];
  estimates: EstimateBrief[];
  showInvoices: boolean;
  showEstimates: boolean;
}) {
  const [editing, setEditing] = useState<ClientContact | "new" | null>(null);
  const { run } = useRun();
  const today = new Date().toISOString().slice(0, 10);
  const active = projects.filter((p) => !p.archived);
  return (
    <div className={parts.page}>
      <div className={parts.head}>
        <div className={parts.titleRow}>
          <Link href={`/w/${slug}/clients`} className={parts.backLink} aria-label="Clients">
            <IconBack />
          </Link>
          <Logo name={client.name} src={client.logoUrl} colorKey={client.id} size={24} />
          <h1 className={parts.title}>{client.name}</h1>
          {client.archived ? <StateTag label="Inactive" tone="neutral" /> : null}
        </div>
        {client.website ? <span className={styles.website}>{client.website}</span> : null}
      </div>

      <section className={styles.card}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>Contacts</h2>
          {canEdit ? (
            <Button size="sm" icon={<IconAdd />} onClick={() => setEditing("new")}>
              Add contact
            </Button>
          ) : null}
        </div>
        {contacts.length ? (
          <ul className={styles.rows}>
            {contacts.map((c) => (
              <li key={c.id} className={styles.contact}>
                <span className={styles.primary}>{c.name || c.email}</span>
                <span className={styles.secondary}>{c.name ? c.email : ""}</span>
                <span className={styles.secondary}>{c.title}</span>
                <span className={styles.secondary}>{c.phone}</span>
                {canEdit ? (
                  <span className={styles.rowActions}>
                    <IconButton size="sm" variant="quiet" label={`Edit ${c.name || c.email}`} icon={<IconEdit />} onClick={() => setEditing(c)} />
                    <IconButton size="sm" variant="quiet" label={`Delete ${c.name || c.email}`} icon={<IconDelete />} onClick={() => run(() => deleteClientContact(slug, c.id), { success: "Contact deleted." })} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No contacts" description="People at this client: name, email address, title and phone." />
        )}
      </section>

      <section className={styles.card}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>Projects</h2>
        </div>
        {active.length ? (
          <ul className={styles.rows}>
            {active.map((p) => (
              <li key={p.id} className={styles.simpleRow}>
                <Link href={`/w/${slug}/projects/${p.id}`} className={styles.primary}>
                  {p.name}
                </Link>
                <span className={styles.secondary}>{TYPE_LABELS[p.type] ?? p.type}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.secondary}>No active projects.</p>
        )}
      </section>

      {showInvoices ? (
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Invoices</h2>
            {canEdit ? (
              <Link href={`/w/${slug}/invoices/new?client=${client.id}`} className={styles.link}>
                New invoice
              </Link>
            ) : null}
          </div>
          {invoices.length ? (
            <ul className={styles.rows}>
              {invoices.map((i) => (
                <li key={i.id} className={styles.docRow}>
                  <Link href={`/w/${slug}/invoices/${i.id}`} className={styles.primary}>
                    {i.number}
                  </Link>
                  <span className={styles.secondary}>{longDate(i.issue_date)}</span>
                  <StateTag {...invoiceStateLabel(i.state, i.due_date, today)} />
                  <span className={styles.amount}>{formatCurrency(i.total_cents, i.currency)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.secondary}>No invoices.</p>
          )}
        </section>
      ) : null}

      {showEstimates ? (
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Estimates</h2>
          </div>
          {estimates.length ? (
            <ul className={styles.rows}>
              {estimates.map((e) => (
                <li key={e.id} className={styles.docRow}>
                  <Link href={`/w/${slug}/estimates/${e.id}`} className={styles.primary}>
                    {e.number}
                  </Link>
                  <span className={styles.secondary}>{longDate(e.issue_date)}</span>
                  <StateTag {...estimateStateLabel(e.state)} />
                  <span className={styles.amount}>{formatCurrency(e.total_cents, e.currency)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.secondary}>No estimates.</p>
          )}
        </section>
      ) : null}

      {editing ? <ContactDialog slug={slug} clientId={client.id} contact={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function ContactDialog({ slug, clientId, contact, onClose }: { slug: string; clientId: string; contact: ClientContact | null; onClose: () => void }) {
  const [name, setName] = useState(contact?.name ?? "");
  const [email, setEmail] = useState(contact?.email ?? "");
  const [title, setTitle] = useState(contact?.title ?? "");
  const [phone, setPhone] = useState(contact?.phone ?? "");
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  const submit = () => {
    setError(null);
    run(() => saveClientContact(slug, { id: contact?.id, clientId, name, email, title, phone }), { success: contact ? "Contact saved." : "Contact added.", onOk: onClose, onError: setError });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={contact ? "Edit contact" : "Add contact"}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={pending} onClick={submit}>{contact ? "Save contact" : "Add contact"}</Button>
        </>
      }
    >
      <form className={styles.form} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
        </Field>
        <Field label="Email">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} required />
        </Field>
        <Field label="Title" hint="Optional, such as Marketing director.">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </Field>
        <Field label="Phone" hint="Optional.">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} inputMode="tel" />
        </Field>
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
