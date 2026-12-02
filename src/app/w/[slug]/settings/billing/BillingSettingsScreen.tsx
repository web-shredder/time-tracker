"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { Modules } from "@/domain/modules";
import { PAYMENT_TERMS } from "@/domain/invoices/dates";
import { PLACEHOLDERS } from "@/domain/invoices/templates";
import { parsePercent, parseUnitPrice, unitPriceText } from "@/domain/invoices/totals";
import { saveBillingSettingsAction, saveExpenseCategoryAction, saveItemCategoryAction } from "@/server/invoicing/actions";
import type { BillingSettings, ExpenseCategory, ItemCategory } from "@/server/invoicing/settings";
import { Button } from "@/ui/Button";
import { Field, Input, Textarea } from "@/ui/Field";
import { IconArchive, IconBack, IconRestore } from "@/ui/icons";
import { IconButton } from "@/ui/IconButton";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { FormError, useRun } from "../../_manage/shared";
import manage from "../../_manage/manage.module.css";
import styles from "./billing.module.css";

const CURRENCIES = ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "CHF", "SEK", "NOK", "DKK", "JPY", "INR", "MXN", "BRL", "ZAR", "SGD"];

function Section({ id, title, note, children }: { id?: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section className={manage.section} id={id}>
      <div className={manage.sectionHead}>
        <h2 className={manage.sectionTitle}>{title}</h2>
        {note ? <p className={manage.note}>{note}</p> : null}
      </div>
      <div className={manage.sectionBody}>{children}</div>
    </section>
  );
}

/** A section form that saves the fields it holds. */
function useSettingsForm(slug: string, initial: BillingSettings) {
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  const set = <K extends keyof BillingSettings>(k: K, v: BillingSettings[K]) => setValues((s) => ({ ...s, [k]: v }));
  const save = (keys: (keyof BillingSettings)[], extra?: () => string | null, override: Partial<BillingSettings> = {}) => {
    setError(null);
    const bad = extra?.();
    if (bad) {
      setError(bad);
      return;
    }
    const merged = { ...values, ...override };
    const patch = Object.fromEntries(keys.map((k) => [k, merged[k]])) as Partial<BillingSettings>;
    run(() => saveBillingSettingsAction(slug, patch), { success: "Settings saved.", onError: setError });
  };
  return { values, set, save, error, pending };
}

export function BillingSettingsScreen({
  slug,
  modules,
  settings,
  itemCategories,
  expenseCategories,
}: {
  slug: string;
  modules: Modules;
  settings: BillingSettings;
  itemCategories: ItemCategory[];
  expenseCategories: ExpenseCategory[];
}) {
  const docs = modules.invoices || modules.estimates;
  return (
    <div className={manage.page}>
      <Link href={`/w/${slug}/settings`} className={manage.back}>
        <IconBack />
        Settings
      </Link>
      <div className={manage.head}>
        <div className={manage.titleBlock}>
          <h1 className={manage.title}>{docs ? "Invoice and estimate settings" : "Expense categories"}</h1>
        </div>
      </div>
      <div className={manage.sections}>
        {docs ? (
          <>
            <Numbering slug={slug} settings={settings} modules={modules} />
            <Defaults slug={slug} settings={settings} />
            <Header slug={slug} settings={settings} />
            {modules.invoices ? <Payment slug={slug} settings={settings} /> : null}
            <Templates slug={slug} settings={settings} modules={modules} />
            <Access slug={slug} settings={settings} />
            <Section title="Item categories" note="The kind of each line on an invoice or estimate. Lines from tracked time use the time category; lines from expenses use the expense category.">
              <ItemCategories slug={slug} categories={itemCategories} />
            </Section>
          </>
        ) : null}
        {modules.expenses ? (
          <Section id="expense-categories" title="Expense categories" note="A category with a unit, such as miles, takes a count and multiplies it by the price per unit.">
            <ExpenseCategories slug={slug} categories={expenseCategories} />
          </Section>
        ) : null}
      </div>
    </div>
  );
}

function Numbering({ slug, settings, modules }: { slug: string; settings: BillingSettings; modules: Modules }) {
  const f = useSettingsForm(slug, settings);
  const num = (v: string) => Math.max(1, Math.floor(Number(v) || 1));
  return (
    <Section title="Numbering" note="New invoices and estimates take the prefix and the next number; a number already used is skipped. A number can also be typed on each document.">
      <form className={manage.form} onSubmit={(e) => { e.preventDefault(); f.save(["invoice_prefix", "invoice_next_number", "estimate_prefix", "estimate_next_number"]); }}>
        {modules.invoices ? (
          <div className={manage.formRow}>
            <Field label="Invoice prefix" hint="Optional, such as INV-.">
              <Input value={f.values.invoice_prefix} onChange={(e) => f.set("invoice_prefix", e.target.value)} maxLength={20} />
            </Field>
            <Field label="Next invoice number">
              <Input value={String(f.values.invoice_next_number)} onChange={(e) => f.set("invoice_next_number", num(e.target.value))} inputMode="numeric" />
            </Field>
          </div>
        ) : null}
        {modules.estimates ? (
          <div className={manage.formRow}>
            <Field label="Estimate prefix" hint="Optional, such as EST-.">
              <Input value={f.values.estimate_prefix} onChange={(e) => f.set("estimate_prefix", e.target.value)} maxLength={20} />
            </Field>
            <Field label="Next estimate number">
              <Input value={String(f.values.estimate_next_number)} onChange={(e) => f.set("estimate_next_number", num(e.target.value))} inputMode="numeric" />
            </Field>
          </div>
        ) : null}
        <FormError error={f.error} />
        <div>
          <Button type="submit" loading={f.pending}>Save numbering</Button>
        </div>
      </form>
    </Section>
  );
}

function Defaults({ slug, settings }: { slug: string; settings: BillingSettings }) {
  const f = useSettingsForm(slug, settings);
  const [tax, setTax] = useState(settings.tax_percent === null ? "" : String(settings.tax_percent));
  const [tax2, setTax2] = useState(settings.tax2_percent === null ? "" : String(settings.tax2_percent));
  return (
    <Section title="Defaults for new documents" note="Each invoice and estimate starts with these; change them on the document when one differs.">
      <form
        className={manage.form}
        onSubmit={(e) => {
          e.preventDefault();
          const a = parsePercent(tax);
          const b = parsePercent(tax2);
          if (!a.ok || !b.ok) {
            f.save([], () => (!a.ok ? a.error : !b.ok ? b.error : null));
            return;
          }
          f.save(["currency", "payment_term", "tax_name", "tax_percent", "tax2_name", "tax2_percent", "compound_tax", "invoice_notes", "estimate_notes"], undefined, { tax_percent: a.value, tax2_percent: b.value });
        }}
      >
        <div className={manage.formRow}>
          <Field label="Currency">
            <Select value={f.values.currency} onChange={(e) => f.set("currency", e.target.value)} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
          </Field>
          <Field label="Payment term">
            <Select value={f.values.payment_term} onChange={(e) => f.set("payment_term", e.target.value as BillingSettings["payment_term"])} options={PAYMENT_TERMS.map((t) => ({ value: t.value, label: t.label }))} />
          </Field>
        </div>
        <div className={manage.formRow}>
          <Field label="Tax name">
            <Input value={f.values.tax_name} onChange={(e) => f.set("tax_name", e.target.value)} maxLength={40} />
          </Field>
          <Field label="Tax percent" hint="Empty for no tax.">
            <Input value={tax} onChange={(e) => setTax(e.target.value)} inputMode="decimal" />
          </Field>
        </div>
        <div className={manage.formRow}>
          <Field label="Second tax name">
            <Input value={f.values.tax2_name} onChange={(e) => f.set("tax2_name", e.target.value)} maxLength={40} />
          </Field>
          <Field label="Second tax percent" hint="Empty for none.">
            <Input value={tax2} onChange={(e) => setTax2(e.target.value)} inputMode="decimal" />
          </Field>
        </div>
        <Switch checked={f.values.compound_tax} onChange={(v) => f.set("compound_tax", v)} label="Second tax applies to the first tax too" text="Second tax applies to the first tax too" />
        <Field label="Invoice notes" hint="Shown under the totals of each new invoice.">
          <Textarea value={f.values.invoice_notes} onChange={(e) => f.set("invoice_notes", e.target.value)} rows={3} maxLength={5000} />
        </Field>
        <Field label="Estimate notes" hint="Shown under the totals of each new estimate.">
          <Textarea value={f.values.estimate_notes} onChange={(e) => f.set("estimate_notes", e.target.value)} rows={3} maxLength={5000} />
        </Field>
        <FormError error={f.error} />
        <div>
          <Button type="submit" loading={f.pending}>Save defaults</Button>
        </div>
      </form>
    </Section>
  );
}

function Header({ slug, settings }: { slug: string; settings: BillingSettings }) {
  const f = useSettingsForm(slug, settings);
  return (
    <Section title="Document header" note="Printed under the workspace's name and logo on each invoice and estimate.">
      <form className={manage.form} onSubmit={(e) => { e.preventDefault(); f.save(["address", "tax_id"]); }}>
        <Field label="Address">
          <Textarea value={f.values.address} onChange={(e) => f.set("address", e.target.value)} rows={3} maxLength={500} />
        </Field>
        <Field label="Tax ID" hint="Optional.">
          <Input value={f.values.tax_id} onChange={(e) => f.set("tax_id", e.target.value)} maxLength={100} />
        </Field>
        <FormError error={f.error} />
        <div>
          <Button type="submit" loading={f.pending}>Save header</Button>
        </div>
      </form>
    </Section>
  );
}

function Payment({ slug, settings }: { slug: string; settings: BillingSettings }) {
  const f = useSettingsForm(slug, settings);
  const [url, setUrl] = useState(settings.payment_url ?? "");
  return (
    <Section title="Payment instructions" note="Printed on each invoice and its web page. The app records payments you enter; it does not collect them.">
      <form
        className={manage.form}
        onSubmit={(e) => {
          e.preventDefault();
          f.save(["payment_instructions", "payment_url"], undefined, { payment_url: url.trim() === "" ? null : url.trim() });
        }}
      >
        <Field label="Instructions" hint="Such as bank transfer details or where to mail a check.">
          <Textarea value={f.values.payment_instructions} onChange={(e) => f.set("payment_instructions", e.target.value)} rows={4} maxLength={2000} />
        </Field>
        <Field label="Payment link" hint="Optional. A page where the client pays, starting with https://.">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" placeholder="https://" />
        </Field>
        <FormError error={f.error} />
        <div>
          <Button type="submit" loading={f.pending}>Save instructions</Button>
        </div>
      </form>
    </Section>
  );
}

function Templates({ slug, settings, modules }: { slug: string; settings: BillingSettings; modules: Modules }) {
  const f = useSettingsForm(slug, settings);
  const pairs: { label: string; subject: keyof BillingSettings; body: keyof BillingSettings; show: boolean }[] = [
    { label: "Invoice", subject: "invoice_email_subject", body: "invoice_email_body", show: modules.invoices },
    { label: "Reminder", subject: "reminder_email_subject", body: "reminder_email_body", show: modules.invoices },
    { label: "Thank-you note", subject: "thanks_email_subject", body: "thanks_email_body", show: modules.invoices },
    { label: "Estimate", subject: "estimate_email_subject", body: "estimate_email_body", show: modules.estimates },
  ];
  const shown = pairs.filter((p) => p.show);
  return (
    <Section title="Email templates" note={`Plain text. These placeholders are replaced when an email is sent: ${PLACEHOLDERS.join(", ")}.`}>
      <form className={manage.form} onSubmit={(e) => { e.preventDefault(); f.save(shown.flatMap((p) => [p.subject, p.body])); }}>
        {shown.map((p) => (
          <div key={p.label} className={styles.template}>
            <Field label={`${p.label} subject`}>
              <Input value={String(f.values[p.subject])} onChange={(e) => f.set(p.subject, e.target.value as never)} maxLength={200} />
            </Field>
            <Field label={`${p.label} message`}>
              <Textarea value={String(f.values[p.body])} onChange={(e) => f.set(p.body, e.target.value as never)} rows={7} maxLength={5000} />
            </Field>
          </div>
        ))}
        <FormError error={f.error} />
        <div>
          <Button type="submit" loading={f.pending}>Save templates</Button>
        </div>
      </form>
    </Section>
  );
}

function Access({ slug, settings }: { slug: string; settings: BillingSettings }) {
  const f = useSettingsForm(slug, settings);
  return (
    <Section title="Access and sending" note="Owners and admins create, send and delete invoices and estimates. Members never see them.">
      <form className={manage.form} onSubmit={(e) => { e.preventDefault(); f.save(["managers_read_documents", "daily_send_limit"]); }}>
        <Switch
          checked={f.values.managers_read_documents}
          onChange={(v) => f.set("managers_read_documents", v)}
          label="Managers see the invoices and estimates of projects they manage"
          text="Managers see the invoices and estimates of projects they manage"
        />
        <Field label="Emails per day" hint="The most invoice and estimate emails this workspace sends in 24 hours, counted per recipient. 0 to 500.">
          <Input value={String(f.values.daily_send_limit)} onChange={(e) => f.set("daily_send_limit", Math.max(0, Math.min(500, Math.floor(Number(e.target.value) || 0))))} inputMode="numeric" style={{ maxWidth: 120 }} />
        </Field>
        <FormError error={f.error} />
        <div>
          <Button type="submit" loading={f.pending}>Save</Button>
        </div>
      </form>
    </Section>
  );
}

function ItemCategories({ slug, categories }: { slug: string; categories: ItemCategory[] }) {
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={styles.categories}>
      <ul className={styles.categoryList}>
        {categories.map((c) => (
          <li key={c.id} className={styles.categoryRow} data-muted={c.archived_at ? "" : undefined}>
            <span className={styles.categoryName}>{c.name}</span>
            <span className={styles.categoryMeta}>{c.use_for_time ? "Lines from time" : c.use_for_expenses ? "Lines from expenses" : ""}</span>
            {c.use_for_time || c.use_for_expenses ? (
              <span />
            ) : (
              <IconButton
                size="sm"
                label={c.archived_at ? `Restore ${c.name}` : `Archive ${c.name}`}
                icon={c.archived_at ? <IconRestore /> : <IconArchive />}
                onClick={() => run(() => saveItemCategoryAction(slug, { id: c.id, name: c.name, archived: !c.archived_at }))}
              />
            )}
          </li>
        ))}
      </ul>
      <form
        className={styles.addRow}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          run(() => saveItemCategoryAction(slug, { name }), { success: "Category added.", onOk: () => setName(""), onError: setError });
        }}
      >
        <Field label="New category">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Such as Media buy" />
        </Field>
        <Button type="submit" loading={pending} disabled={!name.trim()}>Add category</Button>
      </form>
      <FormError error={error} />
    </div>
  );
}

function ExpenseCategories({ slug, categories }: { slug: string; categories: ExpenseCategory[] }) {
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("");
  const [price, setPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={styles.categories}>
      <ul className={styles.categoryList}>
        {categories.map((c) => (
          <li key={c.id} className={styles.categoryRow} data-muted={c.archived_at ? "" : undefined}>
            <span className={styles.categoryName}>{c.name}</span>
            <span className={styles.categoryMeta}>{c.unit_name ? `$${unitPriceText(c.unit_price_cents ?? 0)} per ${c.unit_name}` : ""}</span>
            <IconButton
              size="sm"
              label={c.archived_at ? `Restore ${c.name}` : `Archive ${c.name}`}
              icon={c.archived_at ? <IconRestore /> : <IconArchive />}
              onClick={() => run(() => saveExpenseCategoryAction(slug, { id: c.id, name: c.name, unitName: c.unit_name, unitPriceCents: c.unit_price_cents, archived: !c.archived_at }))}
            />
          </li>
        ))}
      </ul>
      <form
        className={styles.addRow}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          let cents: number | null = null;
          if (unit.trim()) {
            const p = parseUnitPrice(price);
            if (!p.ok) {
              setError(p.error);
              return;
            }
            cents = Number(p.cents);
          }
          run(() => saveExpenseCategoryAction(slug, { name, unitName: unit.trim() || null, unitPriceCents: cents }), {
            success: "Category added.",
            onOk: () => {
              setName("");
              setUnit("");
              setPrice("");
            },
            onError: setError,
          });
        }}
      >
        <Field label="New category">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Such as Parking" />
        </Field>
        <Field label="Unit" hint="Optional, such as mile.">
          <Input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={30} style={{ maxWidth: 120 }} />
        </Field>
        <Field label="Price per unit">
          <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" disabled={!unit.trim()} style={{ maxWidth: 120 }} />
        </Field>
        <Button type="submit" loading={pending} disabled={!name.trim()}>Add category</Button>
      </form>
      <FormError error={error} />
    </div>
  );
}
