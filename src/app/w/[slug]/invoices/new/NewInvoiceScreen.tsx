"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { lastMonthRange, monthEndDay, monthStartOf, PAYMENT_TERMS, type PaymentTerm } from "@/domain/invoices/dates";
import { EXPENSE_GROUPS, TIME_GROUPS, type DraftLine, type ExpenseGroup, type TimeGroup } from "@/domain/invoices/lines";
import { formatCurrency, quantityText, unitPriceText } from "@/domain/invoices/totals";
import {
  createFixedFeeInvoiceAction,
  createFromTimeAction,
  createInvoiceAction,
  createRetainerInvoiceAction,
  previewFromTimeAction,
  retainerMonthAction,
  saveRecurringAction,
} from "@/server/invoicing/actions";
import type { RetainerMonth } from "@/server/invoicing/invoices";
import type { DocClient, DocProject } from "@/server/invoicing/pages";
import type { ClientContact } from "@/server/invoicing/settings";
import { Button } from "@/ui/Button";
import { Combobox, type ComboboxOption } from "@/ui/Combobox";
import { Field, Input } from "@/ui/Field";
import { IconAdd, IconBack } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { Tabs } from "@/ui/Tabs";
import { useCreate } from "../../_create/CreateProvider";
import { FormError, useRun } from "../../_manage/shared";
import parts from "../../_documents/parts.module.css";
import styles from "./new.module.css";


type Mode = "blank" | "time" | "retainer" | "fixed_fee" | "recurring";

const MODES: { value: Mode; label: string; text: string }[] = [
  { value: "time", label: "From tracked time", text: "Billable time and expenses for one client over a date range, priced at each entry's billable rate." },
  { value: "retainer", label: "Retainer month", text: "A retainer's monthly fee as one line, with the hours used, and the hours over at the project rate when you choose." },
  { value: "fixed_fee", label: "Fixed fee", text: "An amount, or a percent of a fixed-fee project's total fee." },
  { value: "blank", label: "Blank", text: "An empty invoice for a client. Add lines on the next page." },
  { value: "recurring", label: "Recurring", text: "A schedule that makes the invoice on its dates: a retainer's monthly fee, or a copy of an invoice." },
];

export function NewInvoiceScreen({
  slug,
  today,
  clients: initialClients,
  projects: initialProjects,
  paymentTerm,
  contacts,
  invoices,
  expensesOn,
  initial,
}: {
  slug: string;
  today: string;
  clients: DocClient[];
  projects: DocProject[];
  paymentTerm: Exclude<PaymentTerm, "custom">;
  contacts: ClientContact[];
  invoices: { id: string; number: string; clientId: string; subject: string }[];
  expensesOn: boolean;
  initial: { mode: string; client: string; project: string; from: string; to: string; month: string };
}) {
  const router = useRouter();
  const create = useCreate();
  const [clients, setClients] = useState(initialClients);
  const [projects, setProjects] = useState(initialProjects);
  const [mode, setMode] = useState<Mode>((MODES.some((m) => m.value === initial.mode) ? initial.mode : "time") as Mode);
  const [clientId, setClientId] = useState(initial.client || (initial.project ? initialProjects.find((p) => p.id === initial.project)?.clientId ?? "" : ""));
  const [issueDate, setIssueDate] = useState(today);
  const [term, setTerm] = useState<PaymentTerm>(paymentTerm);
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();

  const clientOptions: ComboboxOption[] = clients
    .filter((c) => !c.archived)
    .map((c) => ({ value: c.id, label: c.name, leading: <Logo name={c.name} src={c.logoUrl} colorKey={c.id} size={16} /> }));
  const newClient = create
    ? {
        label: (q: string) => (q.trim() ? `Create client "${q.trim()}"` : "Create client"),
        onSelect: (q: string) =>
          create.openClient({
            name: q.trim(),
            onCreated: (c) => {
              setClients((l) => [...l, { id: c.id, name: c.name, logoUrl: null, archived: false }]);
              setClientId(c.id);
            },
          }),
        icon: <IconAdd />,
      }
    : undefined;
  const newProject = (clientFor: string) =>
    create?.openProject({
      clientId: clientFor || undefined,
      onCreated: (p) => {
        setProjects((l) => [...l, { id: p.id, name: p.name, type: "hourly", clientId: p.clientId, archived: false }]);
        if (!clientId) setClientId(p.clientId);
      },
    });

  const go = (id: string) => router.push(`/w/${slug}/invoices/${id}`);
  const common = (
    <div className={styles.row}>
      <Field label="Issue date">
        <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
      </Field>
      <Field label="Payment term">
        <Select value={term} onChange={(e) => setTerm(e.target.value as PaymentTerm)} options={PAYMENT_TERMS.map((t) => ({ value: t.value, label: t.label }))} />
      </Field>
    </div>
  );
  const clientField = (
    <Field label="Client">
      <Combobox options={clientOptions} value={clientId || null} onChange={setClientId} placeholder="Choose a client" action={newClient} />
    </Field>
  );

  return (
    <div className={parts.page}>
      <div className={parts.head}>
        <div className={parts.titleRow}>
          <Link href={`/w/${slug}/invoices`} className={parts.backLink} aria-label="Invoices">
            <IconBack />
          </Link>
          <h1 className={parts.title}>New invoice</h1>
        </div>
      </div>
      <Tabs aria-label="How to start the invoice" items={MODES.map((m) => ({ value: m.value, label: m.label }))} value={mode} onChange={(v) => { setMode(v as Mode); setError(null); }} />
      <section className={styles.panel}>
        <p className={styles.lead}>{MODES.find((m) => m.value === mode)?.text}</p>
        {mode === "blank" ? (
          <div className={styles.form}>
            {clientField}
            {common}
            <FormError error={error} />
            <div>
              <Button variant="highlight" loading={pending} disabled={!clientId} onClick={() => run(() => createInvoiceAction(slug, { clientId, issueDate, paymentTerm: term }), { onOk: (r) => go(r.id), onError: setError })}>
                Create invoice
              </Button>
            </div>
          </div>
        ) : mode === "time" ? (
          <FromTime slug={slug} today={today} clientField={clientField} clientId={clientId} projects={projects} initial={initial} expensesOn={expensesOn} common={common} issueDate={issueDate} term={term} onCreated={go} onNewProject={() => newProject(clientId)} />
        ) : mode === "retainer" ? (
          <Retainer slug={slug} today={today} projects={projects} clients={clients} initial={initial} common={common} issueDate={issueDate} term={term} onCreated={go} />
        ) : mode === "fixed_fee" ? (
          <FixedFee slug={slug} projects={projects} clients={clients} initialProject={initial.project} common={common} issueDate={issueDate} term={term} onCreated={go} />
        ) : (
          <Recurring slug={slug} today={today} clients={clients} projects={projects} contacts={contacts} invoices={invoices} clientField={clientField} clientId={clientId} onSaved={() => router.push(`/w/${slug}/invoices?view=recurring`)} />
        )}
      </section>
    </div>
  );
}

function projectLabel(p: DocProject, clients: DocClient[]) {
  return `${clients.find((c) => c.id === p.clientId)?.name ?? ""}, ${p.name}`;
}

function FromTime({
  slug,
  today,
  clientField,
  clientId,
  projects,
  initial,
  expensesOn,
  common,
  issueDate,
  term,
  onCreated,
  onNewProject,
}: {
  slug: string;
  today: string;
  clientField: ReactNode;
  clientId: string;
  projects: DocProject[];
  initial: { project: string; from: string; to: string };
  expensesOn: boolean;
  common: ReactNode;
  issueDate: string;
  term: PaymentTerm;
  onCreated: (id: string) => void;
  onNewProject: () => void;
}) {
  const last = lastMonthRange(today);
  const [from, setFrom] = useState(initial.from || last.from);
  const [to, setTo] = useState(initial.to || last.to);
  const mine = useMemo(() => projects.filter((p) => p.clientId === clientId && p.type !== "fixed_fee" && !p.archived), [projects, clientId]);
  // null: every project of the client.
  const [picked, setPicked] = useState<Set<string> | null>(() => (initial.project ? new Set([initial.project]) : null));
  const [timeGroup, setTimeGroup] = useState<TimeGroup>("task");
  const [expenseGroup, setExpenseGroup] = useState<ExpenseGroup>("category");
  const [withTime, setWithTime] = useState(true);
  const [withExpenses, setWithExpenses] = useState(expensesOn);
  const [preview, setPreview] = useState<{ lines: DraftLine[]; entries: number; expenses: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  const chosen = mine.filter((p) => picked === null || picked.has(p.id)).map((p) => p.id);
  const input = { clientId, projectIds: chosen, from, to, timeGroup, expenseGroup, includeTime: withTime, includeExpenses: withExpenses };
  const money = (c: number) => formatCurrency(c, "USD");
  return (
    <div className={styles.form}>
      {clientField}
      <div className={styles.row}>
        <Field label="From">
          <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPreview(null); }} />
        </Field>
        <Field label="To">
          <Input type="date" value={to} min={from} onChange={(e) => { setTo(e.target.value); setPreview(null); }} />
        </Field>
        <div className={styles.quick}>
          <Button size="sm" variant="quiet" onClick={() => { setFrom(last.from); setTo(last.to); setPreview(null); }}>Last month</Button>
          <Button size="sm" variant="quiet" onClick={() => { setFrom(monthStartOf(today)); setTo(monthEndDay(today)); setPreview(null); }}>This month</Button>
        </div>
      </div>
      {clientId ? (
        <fieldset className={styles.checklist}>
          <legend className={styles.legend}>Projects</legend>
          {mine.length === 0 ? <p className={styles.lead}>This client has no hourly or retainer projects.</p> : null}
          {mine.map((p) => (
            <label key={p.id} className={styles.check}>
              <input
                type="checkbox"
                checked={chosen.includes(p.id)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  setPicked(next);
                  setPreview(null);
                }}
              />
              {p.name}
            </label>
          ))}
          <div>
            <Button size="sm" variant="quiet" icon={<IconAdd />} onClick={onNewProject}>New project</Button>
          </div>
        </fieldset>
      ) : null}
      <div className={styles.row}>
        <Field label="Time">
          <Select value={timeGroup} onChange={(e) => { setTimeGroup(e.target.value as TimeGroup); setPreview(null); }} options={TIME_GROUPS} disabled={!withTime} />
        </Field>
        {expensesOn ? (
          <Field label="Expenses">
            <Select value={expenseGroup} onChange={(e) => { setExpenseGroup(e.target.value as ExpenseGroup); setPreview(null); }} options={EXPENSE_GROUPS} disabled={!withExpenses} />
          </Field>
        ) : null}
      </div>
      <div className={styles.switches}>
        <Switch checked={withTime} onChange={(v) => { setWithTime(v); setPreview(null); }} label="Include billable time" text="Include billable time" />
        {expensesOn ? <Switch checked={withExpenses} onChange={(v) => { setWithExpenses(v); setPreview(null); }} label="Include billable expenses" text="Include billable expenses" /> : null}
      </div>
      {common}
      <FormError error={error} />
      <div className={styles.buttons}>
        <Button loading={pending && !preview} disabled={!clientId || chosen.length === 0} onClick={() => { setError(null); run(() => previewFromTimeAction(slug, input), { onOk: (r) => setPreview(r), onError: setError }); }}>
          Preview lines
        </Button>
        <Button
          variant="highlight"
          loading={pending && Boolean(preview)}
          disabled={!preview || preview.lines.length === 0}
          onClick={() => { setError(null); run(() => createFromTimeAction(slug, { ...input, issueDate, paymentTerm: term }), { onOk: (r) => onCreated(r.id), onError: setError }); }}
        >
          Create invoice
        </Button>
      </div>
      {preview ? (
        preview.lines.length ? (
          <div className={styles.preview}>
            <p className={styles.lead}>
              {preview.entries} {preview.entries === 1 ? "entry" : "entries"}
              {expensesOn ? ` and ${preview.expenses} ${preview.expenses === 1 ? "expense" : "expenses"}` : ""} become {preview.lines.length} {preview.lines.length === 1 ? "line" : "lines"}. They are marked billed on the invoice.
            </p>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Description</th>
                  <th className={styles.num}>Quantity</th>
                  <th className={styles.num}>Unit price</th>
                  <th className={styles.num}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {preview.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.description}</td>
                    <td className={styles.num}>{quantityText(l.quantity)}</td>
                    <td className={styles.num}>{unitPriceText(l.unitPriceCents)}</td>
                    <td className={styles.num}>{money(l.amountCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>Subtotal</td>
                  <td className={styles.num}>{money(preview.lines.reduce((s, l) => s + l.amountCents, 0))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className={styles.lead}>No billable time or expenses on these projects in this range are left to invoice.</p>
        )
      ) : null}
    </div>
  );
}

function Retainer({ slug, today, projects, clients, initial, common, issueDate, term, onCreated }: { slug: string; today: string; projects: DocProject[]; clients: DocClient[]; initial: { project: string; month: string }; common: ReactNode; issueDate: string; term: PaymentTerm; onCreated: (id: string) => void }) {
  const retainers = projects.filter((p) => p.type === "retainer" && !p.archived);
  const [projectId, setProjectId] = useState(initial.project && retainers.some((p) => p.id === initial.project) ? initial.project : "");
  const [month, setMonth] = useState((initial.month || lastMonthRange(today).from).slice(0, 7));
  const [overage, setOverage] = useState(false);
  const [info, setInfo] = useState<RetainerMonth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  const load = (p: string, m: string) => {
    setInfo(null);
    setError(null);
    if (p && m) run(() => retainerMonthAction(slug, p, `${m}-01`), { onOk: (r) => setInfo(r.retainer), onError: setError });
  };
  const h = (min: number) => (Math.round((min / 60) * 100) / 100).toLocaleString("en-US");
  const over = info && info.allottedMinutes ? Math.max(0, info.usedMinutes - info.allottedMinutes) : 0;
  return (
    <div className={styles.form}>
      <div className={styles.row}>
        <Field label="Retainer">
          <Combobox
            options={retainers.map((p) => ({ value: p.id, label: projectLabel(p, clients), leading: (() => { const c = clients.find((x) => x.id === p.clientId); return c ? <Logo name={c.name} src={c.logoUrl} colorKey={c.id} size={16} /> : undefined; })() }))}
            value={projectId || null}
            onChange={(v) => { setProjectId(v); load(v, month); }}
            placeholder="Choose a retainer"
          />
        </Field>
        <Field label="Month">
          <Input type="month" value={month} onChange={(e) => { setMonth(e.target.value); load(projectId, e.target.value); }} />
        </Field>
      </div>
      {info ? (
        <dl className={styles.facts}>
          <div><dt>Monthly fee</dt><dd>{info.feeCents === null ? "No fee in the terms" : formatCurrency(info.feeCents)}</dd></div>
          <div><dt>Hours used</dt><dd>{info.allottedMinutes ? `${h(info.usedMinutes)} of ${h(info.allottedMinutes)}` : h(info.usedMinutes)}</dd></div>
          <div><dt>Hours over</dt><dd>{over ? h(over) : ""}</dd></div>
          <div><dt>Project rate</dt><dd>{info.overageRateCents === null ? "" : `${formatCurrency(info.overageRateCents)} an hour`}</dd></div>
        </dl>
      ) : null}
      <Switch
        checked={overage}
        onChange={setOverage}
        disabled={!info || !over || info.overageRateCents === null}
        label="Add the hours over as a second line at the project rate"
        text="Add the hours over as a second line at the project rate"
      />
      {common}
      <FormError error={error} />
      <div>
        <Button variant="highlight" loading={pending} disabled={!info || info.feeCents === null} onClick={() => run(() => createRetainerInvoiceAction(slug, { projectId, month: `${month}-01`, includeOverage: overage, issueDate, paymentTerm: term }), { onOk: (r) => onCreated(r.id), onError: setError })}>
          Create invoice
        </Button>
      </div>
    </div>
  );
}

function FixedFee({ slug, projects, clients, initialProject, common, issueDate, term, onCreated }: { slug: string; projects: DocProject[]; clients: DocClient[]; initialProject: string; common: ReactNode; issueDate: string; term: PaymentTerm; onCreated: (id: string) => void }) {
  const fixed = projects.filter((p) => p.type === "fixed_fee" && !p.archived);
  const [projectId, setProjectId] = useState(fixed.some((p) => p.id === initialProject) ? initialProject : "");
  const [by, setBy] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState("50");
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  function submit() {
    setError(null);
    const n = Number(value.replace(/[$,%\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) {
      setError(by === "percent" ? "Enter a percent from 0 to 100." : "Enter an amount over $0.");
      return;
    }
    run(() => createFixedFeeInvoiceAction(slug, { projectId, mode: by, percent: by === "percent" ? n : undefined, amountCents: by === "amount" ? Math.round(n * 100) : undefined, issueDate, paymentTerm: term }), { onOk: (r) => onCreated(r.id), onError: setError });
  }
  return (
    <div className={styles.form}>
      <Field label="Project">
        <Combobox options={fixed.map((p) => ({ value: p.id, label: projectLabel(p, clients) }))} value={projectId || null} onChange={setProjectId} placeholder="Choose a fixed-fee project" />
      </Field>
      <div className={styles.row}>
        <Field label="Bill">
          <Select value={by} onChange={(e) => setBy(e.target.value as "percent" | "amount")} options={[{ value: "percent", label: "A percent of the total fee" }, { value: "amount", label: "An amount" }]} />
        </Field>
        <Field label={by === "percent" ? "Percent" : "Amount"}>
          <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" />
        </Field>
      </div>
      {common}
      <FormError error={error} />
      <div>
        <Button variant="highlight" loading={pending} disabled={!projectId} onClick={submit}>Create invoice</Button>
      </div>
    </div>
  );
}

function Recurring({
  slug,
  today,
  clients,
  projects,
  contacts,
  invoices,
  clientField,
  clientId,
  onSaved,
}: {
  slug: string;
  today: string;
  clients: DocClient[];
  projects: DocProject[];
  contacts: ClientContact[];
  invoices: { id: string; number: string; clientId: string; subject: string }[];
  clientField: ReactNode;
  clientId: string;
  onSaved: () => void;
}) {
  const [what, setWhat] = useState<"retainer" | "copy">("retainer");
  const [projectId, setProjectId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [frequency, setFrequency] = useState<"monthly" | "quarterly" | "yearly" | "weeks">("monthly");
  const [weeks, setWeeks] = useState("2");
  const [first, setFirst] = useState(monthStartOf(today) < today ? `${today.slice(0, 8)}01` : today);
  const [ends, setEnds] = useState("");
  const [autoSend, setAutoSend] = useState(false);
  const [to, setTo] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();
  const mine = contacts.filter((c) => c.client_id === clientId);
  void clients;
  return (
    <div className={styles.form}>
      {clientField}
      <Field label="Each invoice">
        <Select value={what} onChange={(e) => setWhat(e.target.value as "retainer" | "copy")} options={[{ value: "retainer", label: "A retainer's monthly fee" }, { value: "copy", label: "A copy of an invoice" }]} />
      </Field>
      {what === "retainer" ? (
        <Field label="Retainer">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} options={[{ value: "", label: "Choose a retainer" }, ...projects.filter((p) => p.clientId === clientId && p.type === "retainer").map((p) => ({ value: p.id, label: p.name }))]} />
        </Field>
      ) : (
        <Field label="Invoice to copy">
          <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} options={[{ value: "", label: "Choose an invoice" }, ...invoices.filter((i) => i.clientId === clientId).map((i) => ({ value: i.id, label: `${i.number}${i.subject ? `, ${i.subject}` : ""}` }))]} />
        </Field>
      )}
      <div className={styles.row}>
        <Field label="How often">
          <Select value={frequency} onChange={(e) => setFrequency(e.target.value as typeof frequency)} options={[{ value: "monthly", label: "Monthly" }, { value: "quarterly", label: "Every 3 months" }, { value: "yearly", label: "Yearly" }, { value: "weeks", label: "Every few weeks" }]} />
        </Field>
        {frequency === "weeks" ? (
          <Field label="Weeks">
            <Input value={weeks} onChange={(e) => setWeeks(e.target.value)} inputMode="numeric" />
          </Field>
        ) : null}
      </div>
      <div className={styles.row}>
        <Field label="First date" hint="A date on the 31st falls on the last day of shorter months.">
          <Input type="date" value={first} onChange={(e) => setFirst(e.target.value)} />
        </Field>
        <Field label="End date" hint="Optional.">
          <Input type="date" value={ends} min={first} onChange={(e) => setEnds(e.target.value)} />
        </Field>
      </div>
      <Switch checked={autoSend} onChange={setAutoSend} label="Send each invoice by email" text="Send each invoice by email" />
      {autoSend ? (
        <fieldset className={styles.checklist}>
          <legend className={styles.legend}>Send to</legend>
          {mine.length === 0 ? <p className={styles.lead}>This client has no saved contacts. Add one on the client&apos;s page first.</p> : null}
          {mine.map((c) => (
            <label key={c.id} className={styles.check}>
              <input
                type="checkbox"
                checked={to.has(c.email)}
                onChange={(e) => {
                  const next = new Set(to);
                  if (e.target.checked) next.add(c.email);
                  else next.delete(c.email);
                  setTo(next);
                }}
              />
              {c.name ? `${c.name}, ${c.email}` : c.email}
            </label>
          ))}
          <p className={styles.lead}>These addresses are saved on the schedule. A later change to the client&apos;s contacts does not change where the invoices go.</p>
        </fieldset>
      ) : (
        <p className={styles.lead}>Each invoice is made as a draft for you to check and send.</p>
      )}
      <FormError error={error} />
      <div>
        <Button
          variant="highlight"
          loading={pending}
          disabled={!clientId || (what === "retainer" ? !projectId : !templateId)}
          onClick={() =>
            run(
              () =>
                saveRecurringAction(slug, {
                  clientId,
                  mode: what,
                  projectId: what === "retainer" ? projectId : null,
                  templateInvoiceId: what === "copy" ? templateId : null,
                  frequency,
                  everyWeeks: frequency === "weeks" ? Number(weeks) : null,
                  anchorOn: first,
                  endsOn: ends || null,
                  autoSend,
                  recipients: autoSend ? [...to] : [],
                }),
              { success: "Schedule saved.", onOk: onSaved, onError: setError },
            )
          }
        >
          Save schedule
        </Button>
      </div>
    </div>
  );
}
