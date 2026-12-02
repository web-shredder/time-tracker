"use client";

import { useId, type ReactNode } from "react";
import { PAYMENT_TERMS, dueDateFor, type PaymentTerm } from "@/domain/invoices/dates";
import { longDate } from "@/domain/invoices/templates";
import { documentTotals, formatCurrency, lineAmount, parsePercent, parseQuantity, parseUnitPrice, quantityText, unitPriceText } from "@/domain/invoices/totals";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";
import { IconAdd, IconDelete, IconMoveDown, IconMoveUp } from "@/ui/icons";
import { IconButton } from "@/ui/IconButton";
import { Logo } from "@/ui/Logo";
import { Button } from "@/ui/Button";
import styles from "./documents.module.css";

// The invoice or estimate drawn as the sheet the client receives, editable in place. The figures
// are computed while a person types with the same rule the database stores (totals.ts).

export type SheetLine = {
  key: string;
  id?: string;
  categoryId: string | null;
  kind: string;
  description: string;
  quantity: string;
  /** Dollars as typed, such as "150" or "0.655". */
  price: string;
  taxed: boolean;
  taxed2: boolean;
  projectId: string | null;
  revenueMonth: string | null;
  /** Entries and expenses placed on the line. */
  placed?: number;
};

export type SheetHeader = {
  clientId: string;
  number: string;
  issueDate: string;
  paymentTerm: PaymentTerm;
  dueDate: string;
  purchaseOrder: string;
  subject: string;
  notes: string;
  taxPercent: string;
  tax2Percent: string;
  discountPercent: string;
  compoundTax: boolean;
};

export type SheetCategory = { id: string; name: string };
export type SheetClient = { id: string; name: string; logoUrl: string | null; archived?: boolean };
export type SheetProject = { id: string; name: string; clientId: string; archived?: boolean };

let keySeq = 0;
export const newLineKey = () => `new-${++keySeq}`;

export function blankLine(category: SheetCategory | undefined): SheetLine {
  return { key: newLineKey(), categoryId: category?.id ?? null, kind: category?.name ?? "Service", description: "", quantity: "1", price: "", taxed: false, taxed2: false, projectId: null, revenueMonth: null };
}

/** A stored line (cents) as sheet text (dollars). */
export function lineFromRow(l: { id: string; category_id: string | null; kind: string; description: string; quantity: number; unit_price_cents: number; taxed: boolean; taxed2: boolean; project_id?: string | null; revenue_month?: string | null }, placed = 0): SheetLine {
  return {
    key: l.id,
    id: l.id,
    categoryId: l.category_id,
    kind: l.kind,
    description: l.description,
    quantity: quantityText(String(l.quantity)).replace(/,/g, ""),
    price: unitPriceText(String(l.unit_price_cents)).replace(/,/g, ""),
    taxed: l.taxed,
    taxed2: l.taxed2,
    projectId: l.project_id ?? null,
    revenueMonth: l.revenue_month ?? null,
    placed,
  };
}

export type LineCheck = { ok: true; quantity: string; cents: string; amount: number } | { ok: false; error: string };

export function checkLine(l: SheetLine): LineCheck {
  const q = parseQuantity(l.quantity || "0");
  if (!q.ok) return q;
  const p = parseUnitPrice(l.price || "0");
  if (!p.ok) return { ok: false, error: p.error };
  return { ok: true, quantity: q.value, cents: p.cents, amount: lineAmount(q.value, p.cents) };
}

export function sheetTotals(lines: SheetLine[], h: Pick<SheetHeader, "discountPercent" | "taxPercent" | "tax2Percent" | "compoundTax">) {
  const pct = (t: string) => {
    const r = parsePercent(t);
    return r.ok ? r.value : null;
  };
  return documentTotals(
    lines.map((l) => {
      const c = checkLine(l);
      return { amountCents: c.ok ? c.amount : 0, taxed: l.taxed, taxed2: l.taxed2 };
    }),
    { discountPercent: pct(h.discountPercent), taxPercent: pct(h.taxPercent), tax2Percent: pct(h.tax2Percent), compoundTax: h.compoundTax },
  );
}

export function DocumentSheet({
  kind,
  editable,
  clientEditable,
  header,
  onHeader,
  lines,
  onLines,
  workspace,
  clients,
  projects,
  categories,
  taxNames,
  currency,
  paidCents = 0,
  onCreateClient,
  aside,
}: {
  kind: "invoice" | "estimate";
  editable: boolean;
  /** The client can change only on a draft. */
  clientEditable: boolean;
  header: SheetHeader;
  onHeader: (h: SheetHeader) => void;
  lines: SheetLine[];
  onLines: (l: SheetLine[]) => void;
  workspace: { name: string; logoUrl: string | null; address: string; taxId: string };
  clients: SheetClient[];
  projects: SheetProject[];
  categories: SheetCategory[];
  taxNames: { tax: string; tax2: string };
  currency: string;
  paidCents?: number;
  onCreateClient?: (name: string) => void;
  /** Shown under the notes, such as the payment instructions. */
  aside?: ReactNode;
}) {
  const id = useId();
  const client = clients.find((c) => c.id === header.clientId) ?? null;
  const totals = sheetTotals(lines, header);
  const money = (c: number) => formatCurrency(c, currency);
  const set = (patch: Partial<SheetHeader>) => onHeader({ ...header, ...patch });
  const setLine = (i: number, patch: Partial<SheetLine>) => onLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const move = (i: number, by: number) => {
    const next = [...lines];
    const [l] = next.splice(i, 1);
    next.splice(i + by, 0, l);
    onLines(next);
  };
  const clientProjects = projects.filter((p) => p.clientId === header.clientId && (!p.archived || lines.some((l) => l.projectId === p.id)));
  const showTax = header.taxPercent.trim() !== "" || lines.some((l) => l.taxed);
  const showTax2 = header.tax2Percent.trim() !== "" || lines.some((l) => l.taxed2);
  const pctText = (t: string) => {
    const r = parsePercent(t);
    return r.ok && r.value !== null ? `${r.value}%` : "";
  };
  const clientOptions: ComboboxOption[] = clients
    .filter((c) => !c.archived || c.id === header.clientId)
    .map((c) => ({ value: c.id, label: c.name, leading: <Logo name={c.name} src={c.logoUrl} colorKey={c.id} size={16} /> }));

  return (
    <article className={styles.sheet} aria-label={`${kind === "invoice" ? "Invoice" : "Estimate"} ${header.number}`}>
      <header className={styles.sheetHead}>
        <div className={styles.from}>
          {workspace.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={workspace.logoUrl} alt="" className={styles.fromLogo} />
          ) : null}
          <p className={styles.fromName}>{workspace.name}</p>
          {workspace.address ? <p className={styles.fromAddress}>{workspace.address}</p> : null}
          {workspace.taxId ? <p className={styles.fromAddress}>Tax ID {workspace.taxId}</p> : null}
        </div>
        <div className={styles.docMeta}>
          <p className={styles.docTitle}>{kind === "invoice" ? "Invoice" : "Estimate"}</p>
          <dl className={styles.metaList}>
            <MetaRow label={kind === "invoice" ? "Invoice number" : "Estimate number"} htmlFor={`${id}-number`}>
              {editable ? (
                <input id={`${id}-number`} className={styles.metaInput} value={header.number} onChange={(e) => set({ number: e.target.value })} maxLength={40} placeholder="Next number" />
              ) : (
                header.number
              )}
            </MetaRow>
            <MetaRow label="Issue date" htmlFor={`${id}-issue`}>
              {editable ? (
                <input
                  id={`${id}-issue`}
                  type="date"
                  className={styles.metaInput}
                  value={header.issueDate}
                  onChange={(e) => set({ issueDate: e.target.value, dueDate: dueDateFor(e.target.value, header.paymentTerm, header.dueDate) })}
                />
              ) : (
                longDate(header.issueDate)
              )}
            </MetaRow>
            {kind === "invoice" ? (
              <>
                <MetaRow label="Payment term" htmlFor={`${id}-term`}>
                  {editable ? (
                    <select
                      id={`${id}-term`}
                      className={styles.metaInput}
                      value={header.paymentTerm}
                      onChange={(e) => {
                        const term = e.target.value as PaymentTerm;
                        set({ paymentTerm: term, dueDate: dueDateFor(header.issueDate, term, header.dueDate) });
                      }}
                    >
                      {PAYMENT_TERMS.map((t) => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                      <option value="custom">Custom due date</option>
                    </select>
                  ) : (
                    PAYMENT_TERMS.find((t) => t.value === header.paymentTerm)?.label ?? "Custom"
                  )}
                </MetaRow>
                <MetaRow label="Due date" htmlFor={`${id}-due`}>
                  {editable && header.paymentTerm === "custom" ? (
                    <input id={`${id}-due`} type="date" className={styles.metaInput} value={header.dueDate} min={header.issueDate} onChange={(e) => set({ dueDate: e.target.value })} />
                  ) : (
                    longDate(header.dueDate)
                  )}
                </MetaRow>
              </>
            ) : null}
            {editable || header.purchaseOrder ? (
              <MetaRow label="Purchase order" htmlFor={`${id}-po`}>
                {editable ? (
                  <input id={`${id}-po`} className={styles.metaInput} value={header.purchaseOrder} onChange={(e) => set({ purchaseOrder: e.target.value })} maxLength={100} />
                ) : (
                  header.purchaseOrder
                )}
              </MetaRow>
            ) : null}
          </dl>
        </div>
      </header>

      <section className={styles.billTo}>
        <p className={styles.smallLabel} id={`${id}-client-label`}>{kind === "invoice" ? "Bill to" : "Prepared for"}</p>
        {editable && clientEditable ? (
          <div className={styles.clientPick}>
            <Combobox
              options={clientOptions}
              value={header.clientId || null}
              onChange={(v) => set({ clientId: v })}
              placeholder="Choose a client"
              aria-label={kind === "invoice" ? "Bill to" : "Prepared for"}
              action={onCreateClient ? { label: (q) => (q.trim() ? `Create client "${q.trim()}"` : "Create client"), onSelect: (q) => onCreateClient(q.trim()), icon: <IconAdd /> } : undefined}
            />
          </div>
        ) : client ? (
          <p className={styles.clientName}>
            <Logo name={client.name} src={client.logoUrl} colorKey={client.id} size={20} />
            {client.name}
          </p>
        ) : null}
        {editable ? (
          <input className={`${styles.cellInput} ${styles.subjectInput}`} value={header.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="Subject" aria-label="Subject" maxLength={200} />
        ) : header.subject ? (
          <p className={styles.subject}>{header.subject}</p>
        ) : null}
      </section>

      <div className={styles.lines} role="table" aria-label="Lines">
        <div className={styles.lineHead} role="row">
          <span role="columnheader">Item</span>
          <span role="columnheader">Description</span>
          <span role="columnheader" className={styles.num}>Quantity</span>
          <span role="columnheader" className={styles.num}>Unit price</span>
          <span role="columnheader" className={styles.num}>Amount</span>
          {editable ? <span role="columnheader" className="visually-hidden">Line actions</span> : null}
        </div>
        {lines.length === 0 ? <p className={styles.noLines}>No lines yet.</p> : null}
        {lines.map((l, i) => {
          const check = checkLine(l);
          const linePrefix = `Line ${i + 1}`;
          return (
            <div key={l.key} className={styles.line} role="row" data-invalid={check.ok ? undefined : ""}>
              <div role="cell" className={styles.cellKind}>
                {editable ? (
                  <select
                    className={styles.cellInput}
                    aria-label={`${linePrefix} item`}
                    value={l.categoryId ?? `name:${l.kind}`}
                    onChange={(e) => {
                      const c = categories.find((x) => x.id === e.target.value);
                      setLine(i, c ? { categoryId: c.id, kind: c.name } : {});
                    }}
                  >
                    {!l.categoryId ? <option value={`name:${l.kind}`}>{l.kind}</option> : null}
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                ) : (
                  <span className={styles.kindText}>{l.kind}</span>
                )}
              </div>
              <div role="cell" className={styles.cellDesc}>
                {editable ? (
                  <textarea
                    className={`${styles.cellInput} ${styles.descInput}`}
                    aria-label={`${linePrefix} description`}
                    value={l.description}
                    rows={Math.min(6, Math.max(1, Math.ceil(l.description.length / 56), l.description.split("\n").length))}
                    onChange={(e) => setLine(i, { description: e.target.value })}
                    maxLength={2000}
                  />
                ) : (
                  <span className={styles.descText}>{l.description}</span>
                )}
                {kind === "invoice" && (editable || l.projectId) ? (
                  <div className={styles.lineProject}>
                    {editable ? (
                      <select
                        className={`${styles.cellInput} ${styles.projectSelect}`}
                        aria-label={`${linePrefix} project`}
                        value={l.projectId ?? ""}
                        onChange={(e) => setLine(i, { projectId: e.target.value || null })}
                      >
                        <option value="">No project</option>
                        {clientProjects.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    ) : (
                      <span>{projects.find((p) => p.id === l.projectId)?.name}</span>
                    )}
                    {l.placed ? <span className={styles.placed}>{l.placed} {l.placed === 1 ? "entry" : "entries"} billed</span> : null}
                  </div>
                ) : null}
                {editable && (showTax || showTax2) ? (
                  <div className={styles.taxChecks}>
                    {showTax ? (
                      <label className={styles.check}>
                        <input type="checkbox" checked={l.taxed} onChange={(e) => setLine(i, { taxed: e.target.checked })} />
                        {taxNames.tax}
                      </label>
                    ) : null}
                    {showTax2 ? (
                      <label className={styles.check}>
                        <input type="checkbox" checked={l.taxed2} onChange={(e) => setLine(i, { taxed2: e.target.checked })} />
                        {taxNames.tax2}
                      </label>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div role="cell" className={styles.num}>
                {editable ? (
                  <input className={`${styles.cellInput} ${styles.numInput}`} aria-label={`${linePrefix} quantity`} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} inputMode="decimal" />
                ) : (
                  quantityText(l.quantity || "0")
                )}
              </div>
              <div role="cell" className={styles.num}>
                {editable ? (
                  <input className={`${styles.cellInput} ${styles.numInput}`} aria-label={`${linePrefix} unit price`} value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} inputMode="decimal" placeholder="0.00" />
                ) : (
                  l.price
                )}
              </div>
              <div role="cell" className={`${styles.num} ${styles.amount}`}>{check.ok ? money(check.amount) : <span className={styles.lineError}>{check.error}</span>}</div>
              {editable ? (
                <div role="cell" className={styles.lineActions}>
                  <IconButton size="sm" variant="quiet" label={`Move ${linePrefix.toLowerCase()} up`} icon={<IconMoveUp />} disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton size="sm" variant="quiet" label={`Move ${linePrefix.toLowerCase()} down`} icon={<IconMoveDown />} disabled={i === lines.length - 1} onClick={() => move(i, 1)} />
                  <IconButton size="sm" variant="quiet" label={`Delete ${linePrefix.toLowerCase()}`} icon={<IconDelete />} onClick={() => onLines(lines.filter((_, j) => j !== i))} />
                </div>
              ) : null}
            </div>
          );
        })}
        {editable ? (
          <div className={styles.addLine}>
            <Button size="sm" variant="quiet" icon={<IconAdd />} onClick={() => onLines([...lines, blankLine(categories[0])])}>
              Add line
            </Button>
          </div>
        ) : null}
      </div>

      <div className={styles.foot}>
        <div className={styles.notes}>
          {editable ? (
            <label className={styles.notesField}>
              <span className={styles.smallLabel}>Notes</span>
              <textarea className={`${styles.cellInput} ${styles.notesInput}`} value={header.notes} onChange={(e) => set({ notes: e.target.value })} rows={3} maxLength={5000} />
            </label>
          ) : header.notes ? (
            <>
              <p className={styles.smallLabel}>Notes</p>
              <p className={styles.notesText}>{header.notes}</p>
            </>
          ) : null}
          {aside}
        </div>
        <dl className={styles.totals}>
          <TotalRow label="Subtotal" value={money(totals.subtotalCents)} />
          {editable || totals.discountCents ? (
            <TotalRow
              label={
                editable ? (
                  <PercentInput label="Discount" value={header.discountPercent} onChange={(v) => set({ discountPercent: v })} />
                ) : (
                  `Discount (${pctText(header.discountPercent)})`
                )
              }
              value={totals.discountCents ? `-${money(totals.discountCents)}` : ""}
            />
          ) : null}
          {editable || totals.taxCents ? (
            <TotalRow
              label={editable ? <PercentInput label={taxNames.tax} value={header.taxPercent} onChange={(v) => set({ taxPercent: v })} /> : `${taxNames.tax} (${pctText(header.taxPercent)})`}
              value={totals.taxCents ? money(totals.taxCents) : ""}
            />
          ) : null}
          {(editable && (showTax2 || header.tax2Percent)) || totals.tax2Cents ? (
            <TotalRow
              label={editable ? <PercentInput label={taxNames.tax2} value={header.tax2Percent} onChange={(v) => set({ tax2Percent: v })} /> : `${taxNames.tax2} (${pctText(header.tax2Percent)})`}
              value={totals.tax2Cents ? money(totals.tax2Cents) : ""}
            />
          ) : null}
          <div className={styles.totalRow} data-strong="">
            <dt>{kind === "invoice" && paidCents ? "Total" : kind === "invoice" ? "Amount due" : "Total"}</dt>
            <dd className={styles.grand}>{money(totals.totalCents)}</dd>
          </div>
          {kind === "invoice" && paidCents ? (
            <>
              <TotalRow label="Paid" value={`-${money(paidCents)}`} />
              <div className={styles.totalRow} data-strong="">
                <dt>Amount due</dt>
                <dd className={styles.grand}>{money(totals.totalCents - paidCents)}</dd>
              </div>
            </>
          ) : null}
        </dl>
      </div>
    </article>
  );
}

function MetaRow({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className={styles.metaRow}>
      <dt>
        <label htmlFor={htmlFor}>{label}</label>
      </dt>
      <dd>{children}</dd>
    </div>
  );
}

function TotalRow({ label, value }: { label: ReactNode; value: string }) {
  return (
    <div className={styles.totalRow}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function PercentInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <span className={styles.percentLabel}>
      {label}
      <input className={`${styles.cellInput} ${styles.percentInput}`} aria-label={`${label} percent`} value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" placeholder="0" />
      %
    </span>
  );
}
