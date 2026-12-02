import { longDate } from "@/domain/invoices/templates";
import { formatCurrency, quantityText, unitPriceText } from "@/domain/invoices/totals";
import type { DocumentPayload } from "@/server/documents/payload";
import styles from "../w/[slug]/_documents/documents.module.css";

// The read-only sheet of the public page, in the same layout as the editor and the PDF.

export function PublicSheet({ d }: { d: DocumentPayload & { workspaceLogoUrl: string | null; clientLogoUrl: string | null } }) {
  const money = (c: number) => formatCurrency(c, d.currency);
  const isInvoice = d.kind === "invoice";
  const meta: [string, string][] = [[isInvoice ? "Invoice number" : "Estimate number", d.number], ["Issue date", longDate(d.issue_date)]];
  if (isInvoice && d.due_date) meta.push(["Due date", longDate(d.due_date)]);
  if (d.purchase_order) meta.push(["Purchase order", d.purchase_order]);
  if (d.period_start && d.period_end) meta.push(["Period", `${longDate(d.period_start)} to ${longDate(d.period_end)}`]);
  const pct = (p: number | null) => (p === null ? "" : `${Number(p)}%`);
  const pay = isInvoice ? [d.settings?.payment_instructions?.trim() ?? "", d.settings?.payment_url ? `Pay online: ${d.settings.payment_url}` : ""].filter(Boolean).join("\n") : "";
  return (
    <article className={styles.sheet} aria-label={`${isInvoice ? "Invoice" : "Estimate"} ${d.number}`}>
      <header className={styles.sheetHead}>
        <div className={styles.from}>
          {d.workspaceLogoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={d.workspaceLogoUrl} alt="" className={styles.fromLogo} />
          ) : null}
          <p className={styles.fromName}>{d.workspace.name}</p>
          {d.settings?.address ? <p className={styles.fromAddress}>{d.settings.address}</p> : null}
          {d.settings?.tax_id ? <p className={styles.fromAddress}>Tax ID {d.settings.tax_id}</p> : null}
        </div>
        <div className={styles.docMeta}>
          <h1 className={styles.docTitle}>{isInvoice ? "Invoice" : "Estimate"}</h1>
          <dl className={styles.metaList}>
            {meta.map(([k, v]) => (
              <div key={k} className={styles.metaRow}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </header>
      <section className={styles.billTo}>
        <p className={styles.smallLabel}>{isInvoice ? "Bill to" : "Prepared for"}</p>
        <p className={styles.clientName}>{d.client.name}</p>
        {d.subject ? <p className={styles.subject}>{d.subject}</p> : null}
      </section>
      <div className={styles.lines} role="table" aria-label="Lines">
        <div className={styles.lineHead} role="row">
          <span role="columnheader">Item</span>
          <span role="columnheader">Description</span>
          <span role="columnheader" className={styles.num}>Quantity</span>
          <span role="columnheader" className={styles.num}>Unit price</span>
          <span role="columnheader" className={styles.num}>Amount</span>
        </div>
        {d.lines.map((l, i) => (
          <div key={i} className={styles.line} role="row">
            <div role="cell" className={styles.cellKind}>
              <span className={styles.kindText}>{l.kind}</span>
            </div>
            <div role="cell" className={styles.cellDesc}>
              <span className={styles.descText}>{l.description}</span>
            </div>
            <div role="cell" className={styles.num}>{quantityText(String(l.quantity))}</div>
            <div role="cell" className={styles.num}>{unitPriceText(String(l.unit_price_cents))}</div>
            <div role="cell" className={`${styles.num} ${styles.amount}`}>{money(Number(l.amount_cents))}</div>
          </div>
        ))}
      </div>
      <div className={styles.foot}>
        <div className={styles.notes}>
          {d.notes ? (
            <div>
              <p className={styles.smallLabel}>Notes</p>
              <p className={styles.notesText}>{d.notes}</p>
            </div>
          ) : null}
          {pay ? (
            <div>
              <p className={styles.smallLabel}>How to pay</p>
              <p className={styles.notesText}>{pay}</p>
            </div>
          ) : null}
        </div>
        <dl className={styles.totals}>
          <div className={styles.totalRow}><dt>Subtotal</dt><dd>{money(d.subtotal_cents)}</dd></div>
          {d.discount_cents ? <div className={styles.totalRow}><dt>Discount ({pct(d.discount_percent)})</dt><dd>-{money(d.discount_cents)}</dd></div> : null}
          {d.tax_cents ? <div className={styles.totalRow}><dt>{d.settings?.tax_name ?? "Tax"} ({pct(d.tax_percent)})</dt><dd>{money(d.tax_cents)}</dd></div> : null}
          {d.tax2_cents ? <div className={styles.totalRow}><dt>{d.settings?.tax2_name ?? "Second tax"} ({pct(d.tax2_percent)})</dt><dd>{money(d.tax2_cents)}</dd></div> : null}
          <div className={styles.totalRow} data-strong="">
            <dt>Total</dt>
            <dd className={styles.grand}>{money(d.total_cents)}</dd>
          </div>
          {isInvoice && d.paid_cents ? (
            <>
              <div className={styles.totalRow}><dt>Paid</dt><dd>-{money(d.paid_cents)}</dd></div>
              <div className={styles.totalRow} data-strong="">
                <dt>Amount due</dt>
                <dd className={styles.grand}>{money(d.due_cents ?? 0)}</dd>
              </div>
            </>
          ) : null}
        </dl>
      </div>
    </article>
  );
}
