import { brand } from "@/brand/config";
import { longDate } from "@/domain/invoices/templates";
import { formatCurrency } from "@/domain/invoices/totals";
import { logoUrl } from "@/server/logos/url";
import { productFooter, type DocumentPayload } from "@/server/documents/payload";
import { PublicSheet } from "./PublicSheet";
import { EstimateAnswer } from "./EstimateAnswer";
import styles from "./public-document.module.css";

// The page a client opens from the email: the document in the workspace's name, a Download PDF
// button, the payment instructions on an invoice and Accept or Decline on a sent estimate.
// Nothing else of the workspace is shown.

export function PublicDocument({ d }: { d: DocumentPayload }) {
  const footer = productFooter(process.env, brand.name);
  const money = (c: number) => formatCurrency(c, d.currency);
  const isInvoice = d.kind === "invoice";
  const status = isInvoice
    ? d.state === "paid"
      ? `Paid${d.paid_date ? ` on ${longDate(d.paid_date)}` : ""}. Thank you.`
      : d.state === "closed"
        ? "This invoice is closed."
        : `${money(d.due_cents ?? d.total_cents)} due ${longDate(d.due_date ?? null)}.`
    : d.state === "accepted"
      ? `Accepted${d.decided_by_name ? ` by ${d.decided_by_name}` : ""}${d.accepted_at ? ` on ${longDate(d.accepted_at.slice(0, 10))}` : ""}.`
      : d.state === "declined"
        ? `Declined${d.decided_by_name ? ` by ${d.decided_by_name}` : ""}${d.declined_at ? ` on ${longDate(d.declined_at.slice(0, 10))}` : ""}.`
        : `${money(d.total_cents)}, issued ${longDate(d.issue_date)}.`;
  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <span className={styles.who}>{d.workspace.name}</span>
        <a className={styles.download} href={`/${d.kind}/${d.token}/pdf`} rel="nofollow">
          Download PDF
        </a>
      </header>
      <main className={styles.main}>
        <section className={styles.status} data-state={d.state}>
          <p className={styles.statusText}>{status}</p>
          {isInvoice && d.state === "open" && d.settings?.payment_url ? (
            <a className={styles.pay} href={d.settings.payment_url} rel="nofollow noopener noreferrer" target="_blank">
              Pay online
            </a>
          ) : null}
          {!isInvoice && d.state === "sent" ? <EstimateAnswer token={d.token} /> : null}
        </section>
        <PublicSheet
          d={{ ...d, workspaceLogoUrl: logoUrl(d.workspace.logo_path), clientLogoUrl: logoUrl(d.client.logo_path) }}
        />
      </main>
      {footer ? <footer className={styles.footer}>{footer}</footer> : null}
    </div>
  );
}

/** The page for an unknown token, a draft, a module turned off or a workspace being deleted. */
export function DocumentUnavailable() {
  return (
    <div className={styles.page}>
      <main className={styles.unavailable}>
        <h1 className={styles.unavailableTitle}>This document is no longer available</h1>
        <p className={styles.unavailableText}>Ask the sender for a new link.</p>
      </main>
    </div>
  );
}
