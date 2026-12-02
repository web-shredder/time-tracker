"use client";

import { setNoticeTeam } from "@/server/groups";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import {
  addWorkspaceDomain,
  closeMonth,
  refreshWorkspaceLogo,
  removeWorkspaceDomain,
  removeWorkspaceLogo,
  reopenMonth,
  updateWorkspace,
  uploadWorkspaceLogo,
} from "@/server/workspace";
import { updateAssistantLimit } from "@/server/assistant/settings";
import { updateNoticeSettings } from "@/server/notices/settings";
import { saveStandardRate } from "@/server/project-budgets";
import type { HolidayRow } from "@/server/holidays";
import { Holidays } from "./Holidays";
import { ReminderSettings, type ReminderSettingsValue } from "./ReminderSettings";
import { HelpButton } from "@/app/help/HelpLink";
import { DeleteWorkspace, type PendingDeletion } from "../_deletion/DeleteWorkspace";
import deletionStyles from "../_deletion/deletion.module.css";
import { DEADLINE_MILESTONES, END_MILESTONES, type NoticeSettings } from "@/domain/contracts";
import { Switch } from "@/ui/Switch";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { IconAiUsage, IconApiToken, IconClose, IconDelete, IconFetch, IconExport, IconImport, IconLock, IconUnlock, IconUploadImage } from "@/ui/icons";
import { AsanaMark } from "@/ui/AsanaMark";
import { Logo } from "@/ui/Logo";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { Check, FormError, formatMonth, useRun } from "../_manage/shared";
import styles from "../_manage/manage.module.css";
import type { Modules as ModuleState } from "@/domain/modules";
import { ModulesSection } from "./Modules";

type Workspace = {
  name: string;
  timezone: string;
  weekStartsOn: number;
  notesRequired: boolean;
  billableTargetPct: number;
};

type WorkspaceLogoInfo = { slug: string; name: string; url: string | null; source: "fetched" | "uploaded" | null };

type MonthRow = { month: string; lock: { lockedAt: string; by: string } | null };

export function SettingsScreen({
  slug,
  canEdit,
  canImport,
  isOwner = false,
  pendingDeletion = null,
  workspace,
  timezones,
  domains,
  myDomain,
  months,
  logo,
  assistant,
  notices,
  noticeTeamId = null,
  teams = [],
  emailFrom,
  unconfirmedEmails = 0,
  holidays = [],
  thisYear,
  reminders,
  standardRateCents = null,
  modules,
}: {
  /** The optional modules; the section shows only when given. */
  modules?: ModuleState;
  /** Owner and admin: the standard hourly rate for estimates, or null. */
  standardRateCents?: number | null;
  /** Timesheet reminder settings. */
  reminders?: ReminderSettingsValue;
  /** The workspace's holidays, every year. */
  holidays?: HolidayRow[];
  /** The current year in the workspace's time zone. */
  thisYear: number;
  notices: NoticeSettings;
  /** The team whose managers also receive contract notices, or null. */
  noticeTeamId?: string | null;
  teams?: { id: string; name: string }[];
  /** Owner and admin: notice emails whose send started but whose result was never recorded. */
  unconfirmedEmails?: number;
  /** The from address of notice emails, or null when email delivery is not set up. */
  emailFrom: string | null;
  slug: string;
  canEdit: boolean;
  /** Owner and admin: this month's assistant spend and the limit, in cents. */
  assistant: { spentCents: number; limitCents: number } | null;
  /** Owner only: the import writes cost rates. */
  canImport: boolean;
  /** Owner only: the Delete workspace section. */
  isOwner?: boolean;
  /** The workspace's scheduled deletion, or null. */
  pendingDeletion?: PendingDeletion | null;
  logo: WorkspaceLogoInfo;
  workspace: Workspace;
  timezones: string[];
  domains: string[];
  myDomain: string;
  months: MonthRow[];
}) {
  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Settings</h1>
          {canEdit ? null : <p className={styles.subtitle}>Only an owner or admin can change these settings.</p>}
        </div>
        <HelpButton topic="setUp" />
      </div>
      <div className={styles.sections}>
        <Section title="Workspace">
          <div className={styles.stackLoose}>
            <WorkspaceLogo slug={slug} canEdit={canEdit} logo={logo} domain={domains[0] ?? null} />
            <WorkspaceForm slug={slug} canEdit={canEdit} workspace={workspace} timezones={timezones} />
          </div>
        </Section>
        {modules ? (
          <Section title="Modules" id="modules" note="Optional parts of the app. Each is off until an owner or admin turns it on.">
            <ModulesSection slug={slug} canEdit={canEdit} modules={modules} />
          </Section>
        ) : null}
        <Section
          title="Automatic joining"
          note="People who sign in with Google at these domains join as members without an invitation."
        >
          <Domains slug={slug} canEdit={canEdit} domains={domains} myDomain={myDomain} />
        </Section>
        <Section title="Closed months" note="Entries in a closed month cannot be added, changed or deleted.">
          <Months slug={slug} canEdit={canEdit} months={months} />
        </Section>
        <Section title="Holidays" note="Days the company is closed. Owners and admins add them one at a time or a year of federal holidays at once.">
          <Holidays slug={slug} canEdit={canEdit} holidays={holidays} thisYear={thisYear} />
        </Section>
        <Section
          title="Notices"
          note="Contract notices go to the owners, admins and each contract's responsible person, in the bell in the top bar."
        >
          <NoticesForm slug={slug} canEdit={canEdit} settings={notices} noticeTeamId={noticeTeamId} teams={teams} emailFrom={emailFrom} unconfirmed={unconfirmedEmails} />
        </Section>
        {canEdit ? (
          <Section
            title="Estimates"
            note="The hours budget a fixed-fee or hourly project is offered from its fee uses the project rate, else the assigned people's rates, else this rate."
          >
            <StandardRate slug={slug} cents={standardRateCents} />
          </Section>
        ) : null}
        {reminders ? (
          <Section title="Timesheet reminder" note="A weekly email to each person who logged less than their capacity for the week.">
            <ReminderSettings slug={slug} canEdit={canEdit} value={reminders} emailOn={emailFrom !== null} timezone={workspace.timezone} />
          </Section>
        ) : null}
        {assistant ? (
          <Section
            title="Assistant"
            note="The assistant stops answering for the rest of the calendar month when its spend reaches this limit."
          >
            <AssistantLimit slug={slug} assistant={assistant} />
          </Section>
        ) : null}
        {canEdit ? (
          <Section title="Integrations and AI usage" note="Asana tasks on entries and in the forecast, the prices of AI models, and tokens for posting AI usage.">
            <div className={styles.stack}>
              <Link href={`/w/${slug}/settings/integrations`} className={styles.actionLink}>
                <AsanaMark size={16} />
                Asana
              </Link>
              <Link href={`/w/${slug}/settings/ai-models`} className={styles.actionLink}>
                <IconAiUsage size={16} />
                AI models
              </Link>
              <Link href={`/w/${slug}/settings/api-tokens`} className={styles.actionLink}>
                <IconApiToken size={16} />
                API tokens
              </Link>
            </div>
          </Section>
        ) : null}
        {!canEdit ? (
          <Section title="API tokens" note="Tokens for scripts and Harvest API clients. A token acts as you, with your access.">
            <div>
              <Link href={`/w/${slug}/settings/api-tokens`} className={styles.actionLink}>
                <IconApiToken size={16} />
                API tokens
              </Link>
            </div>
          </Section>
        ) : null}
        {canImport ? (
          <Section title="Import">
            <p className={styles.note}>Bring clients, projects, tasks, people, rates and time entries over from Harvest.</p>
            <div>
              <Link href={`/w/${slug}/settings/import`} className={styles.actionLink}>
                <IconImport size={16} />
                Import from Harvest
              </Link>
            </div>
          </Section>
        ) : null}
        {canEdit ? (
          <Section title="Data export" note="One ZIP of CSV files, for a backup or before a deletion.">
            <p className={styles.note}>
              Clients, projects, tasks, people, rates, time entries, retainer terms, contracts, billed amounts, teams, project groups and holidays.
              Google Calendar data is personal and not included.
            </p>
            <div>
              <a href={`/api/w/${slug}/export`} download className={styles.actionLink}>
                <IconExport size={16} />
                Download all data
              </a>
            </div>
            {isOwner ? null : <p className={styles.note}>Cost rates are included for owners only.</p>}
          </Section>
        ) : null}
        {isOwner ? (
          <div className={deletionStyles.dangerSection}>
            <Section title="Delete workspace">
              <DeleteWorkspace slug={slug} workspaceName={workspace.name} pending={pendingDeletion} />
            </Section>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function deadlineLabel(d: number): string {
  return d === 0 ? "On the notice deadline" : `${d} days before the notice deadline`;
}

/** Which contract milestones create notices, whether managers receive them, and email delivery. */
function NoticesForm({
  slug,
  canEdit,
  settings,
  noticeTeamId,
  teams,
  emailFrom,
  unconfirmed,
}: {
  slug: string;
  canEdit: boolean;
  settings: NoticeSettings;
  noticeTeamId: string | null;
  teams: { id: string; name: string }[];
  emailFrom: string | null;
  unconfirmed: number;
}) {
  const { run, pending } = useRun();
  const [s, setS] = useState(settings);
  const [team, setTeam] = useState(noticeTeamId ?? "");
  const [error, setError] = useState<string | null>(null);
  const toggle = (key: "deadlineDays" | "endDays", d: number, on: boolean) =>
    setS((prev) => ({ ...prev, [key]: on ? [...prev[key], d] : prev[key].filter((x) => x !== d) }));
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(
          async () => {
            const r = await updateNoticeSettings(slug, s);
            if (!r.ok || team === (noticeTeamId ?? "")) return r;
            return setNoticeTeam(slug, team || null);
          },
          { success: "Notice settings saved.", onError: setError },
        );
      }}
    >
      <fieldset className={styles.stack} disabled={!canEdit || pending} style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className={styles.sectionTitle} style={{ fontSize: "var(--text-sm)", marginBottom: "var(--space-2)" }}>
          Send a notice
        </legend>
        {DEADLINE_MILESTONES.map((d) => (
          <Check key={`d${d}`} label={deadlineLabel(d)} checked={s.deadlineDays.includes(d)} onChange={(on) => toggle("deadlineDays", d, on)} />
        ))}
        {END_MILESTONES.map((d) => (
          <Check
            key={`e${d}`}
            label={`${d} days before the end date`}
            hint="Contracts that do not renew automatically."
            checked={s.endDays.includes(d)}
            onChange={(on) => toggle("endDays", d, on)}
          />
        ))}
        <Check label="The day after a contract ends" hint="When no later contract is recorded." checked={s.onExpiry} onChange={(on) => setS({ ...s, onExpiry: on })} />
        <Check label="The day a contract renews automatically" checked={s.onRenewal} onChange={(on) => setS({ ...s, onRenewal: on })} />
      </fieldset>
      <Switch
        label="Managers also receive notices for projects they manage"
        text="Managers also receive notices for projects they manage"
        checked={s.managers}
        disabled={!canEdit || pending}
        onChange={(on) => setS({ ...s, managers: on })}
      />
      {teams.length ? (
        <Field
          label="Also send to a team"
          hint="Its members who manage the project receive the project's notices. Notices go only to people who may see the contract: owners, admins, the responsible person and the project's managers."
        >
          <Select
            value={team}
            disabled={!canEdit || pending}
            onChange={(e) => setTeam(e.target.value)}
            options={[{ value: "", label: "No team" }, ...teams.map((t) => ({ value: t.id, label: t.name }))]}
          />
        </Field>
      ) : null}
      <fieldset className={styles.stack} disabled={!canEdit || pending} style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className={styles.sectionTitle} style={{ fontSize: "var(--text-sm)", marginBottom: "var(--space-2)" }}>
          Project budgets
        </legend>
        <p className={styles.note}>
          A fixed-fee or hourly project gives a notice when it passes 80% of its hours budget, when it passes the budget, and 7 days before its end
          date, to the owners, admins and the project&apos;s managers, in the bell.
        </p>
        <Check
          label="Also email project budget notices"
          hint={emailFrom ? undefined : "Email delivery is not set up."}
          checked={s.budgetEmail === true}
          onChange={(on) => setS({ ...s, budgetEmail: on })}
        />
      </fieldset>
      {canEdit ? (
        <p className={styles.note}>
          <strong>Email delivery: {emailFrom ? "on" : "not set up"}.</strong>{" "}
          {emailFrom ? `Each notice is also emailed to its recipients from ${emailFrom}.` : "Notices appear in the app until email delivery is set up."}
        </p>
      ) : null}
      {canEdit && unconfirmed > 0 ? (
        <p className={styles.note} role="status">
          <strong>
            {unconfirmed} notice {unconfirmed === 1 ? "email is" : "emails are"} unconfirmed.
          </strong>{" "}
          {unconfirmed === 1 ? "Its send started" : "Each send started"} but the result was not recorded, so it was not sent again. Check the
          email provider&apos;s log to see whether {unconfirmed === 1 ? "it" : "they"} arrived.
        </p>
      ) : null}
      <FormError error={error} />
      {canEdit ? (
        <div>
          <Button type="submit" loading={pending}>
            Save notices
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/** "Standard hourly rate for estimates": the last rate an hours budget estimate falls back to. */
function StandardRate({ slug, cents }: { slug: string; cents: number | null }) {
  const { run, pending } = useRun();
  const [value, setValue] = useState(cents === null ? "" : dollarsText(cents));
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(() => saveStandardRate(slug, value), { success: "Standard rate saved.", onError: setError });
      }}
    >
      <Field label="Standard hourly rate for estimates" hint="Optional. In dollars, such as 150.">
        <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" autoComplete="off" />
      </Field>
      <FormError error={error} />
      <div>
        <Button type="submit" loading={pending}>
          Save rate
        </Button>
      </div>
    </form>
  );
}

function dollarsText(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The monthly spend limit, with this month's spend beside it. */
function AssistantLimit({ slug, assistant }: { slug: string; assistant: { spentCents: number; limitCents: number } }) {
  const { run, pending } = useRun();
  const saved = String(assistant.limitCents / 100);
  const [limit, setLimit] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(() => updateAssistantLimit(slug, limit), { success: "Assistant limit saved.", onError: setError });
      }}
    >
      <div className={styles.formRow}>
        <Field label="Monthly limit" hint="In US dollars.">
          <Input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" style={{ maxWidth: 120 }} />
        </Field>
        <Field label="Assistant spend this month">
          <p className={styles.readout}>
            ${dollarsText(assistant.spentCents)} of ${dollarsText(assistant.limitCents)}
          </p>
        </Field>
      </div>
      <FormError error={error} />
      <div>
        <Button variant="primary" type="submit" loading={pending} disabled={limit.trim() === saved}>
          Save limit
        </Button>
      </div>
    </form>
  );
}

function Section({ title, note, id, children }: { title: string; note?: string; id?: string; children: ReactNode }) {
  return (
    <section className={styles.section} id={id}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {note ? <p className={styles.note}>{note}</p> : null}
      </div>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

/** The workspace logo: fetched from the workspace's first domain, or uploaded. It is also the browser tab icon. */
function WorkspaceLogo({
  slug,
  canEdit,
  logo,
  domain,
}: {
  slug: string;
  canEdit: boolean;
  logo: WorkspaceLogoInfo;
  domain: string | null;
}) {
  const { run, pending } = useRun();
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const source = logo.url ? (logo.source === "fetched" && domain ? `From ${domain}` : "Uploaded image") : "No logo";

  return (
    <div className={styles.stack}>
      <div className={styles.logoRow}>
        <Logo name={logo.name} colorKey={logo.slug} src={logo.url} size={32} />
        <span className={styles.logoText}>
          <span className={styles.logoLabel}>Workspace logo</span>
          <span className={styles.logoSource}>{source}</span>
        </span>
        {canEdit ? (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                setError(null);
                const data = new FormData();
                data.set("file", file);
                run(() => uploadWorkspaceLogo(slug, data), { success: "Logo uploaded.", onError: setError });
              }}
            />
            <IconButton
              size="sm"
              label={domain ? `Fetch logo from ${domain}` : "Fetch logo from the workspace domain"}
              icon={<IconFetch size={16} />}
              disabled={pending}
              onClick={() => {
                setError(null);
                run(() => refreshWorkspaceLogo(slug), { success: "Logo fetched.", onError: setError });
              }}
            />
            <IconButton
              size="sm"
              label="Upload logo"
              icon={<IconUploadImage size={16} />}
              disabled={pending}
              onClick={() => fileRef.current?.click()}
            />
            <IconButton
              size="sm"
              label="Remove logo"
              icon={<IconDelete size={16} />}
              disabled={pending || !logo.url}
              onClick={() => {
                setError(null);
                run(() => removeWorkspaceLogo(slug), { success: "Logo removed.", onError: setError });
              }}
            />
          </>
        ) : null}
      </div>
      <FormError error={error} />
    </div>
  );
}

function WorkspaceForm({
  slug,
  canEdit,
  workspace,
  timezones,
}: {
  slug: string;
  canEdit: boolean;
  workspace: Workspace;
  timezones: string[];
}) {
  const { run, pending } = useRun();
  const [name, setName] = useState(workspace.name);
  const [timezone, setTimezone] = useState(workspace.timezone);
  const [weekStartsOn, setWeekStartsOn] = useState(String(workspace.weekStartsOn));
  const [notesRequired, setNotesRequired] = useState(workspace.notesRequired);
  const [target, setTarget] = useState(String(workspace.billableTargetPct));
  const [error, setError] = useState<string | null>(null);
  const dirty =
    name !== workspace.name ||
    timezone !== workspace.timezone ||
    weekStartsOn !== String(workspace.weekStartsOn) ||
    notesRequired !== workspace.notesRequired ||
    target !== String(workspace.billableTargetPct);

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(
          () =>
            updateWorkspace(slug, {
              name,
              timezone,
              weekStartsOn: Number(weekStartsOn),
              notesRequired,
              billableTargetPct: target,
            }),
          { success: "Settings saved.", onError: setError },
        );
      }}
    >
      <Field label="Workspace name">
        <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} />
      </Field>
      <div className={styles.formRow}>
        <Field label="Time zone" hint="Entry dates and month locks follow this time zone.">
          <Select
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            disabled={!canEdit}
            options={timezones.map((tz) => ({ value: tz, label: tz.replace(/_/g, " ") }))}
          />
        </Field>
        <Field label="Week starts on">
          <Select
            value={weekStartsOn}
            onChange={(e) => setWeekStartsOn(e.target.value)}
            disabled={!canEdit}
            options={[
              { value: "1", label: "Monday" },
              { value: "0", label: "Sunday" },
            ]}
          />
        </Field>
      </div>
      <Field label="Billable target" hint="The share of available hours people should bill, from 0 to 100 percent.">
        <Input
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          disabled={!canEdit}
          inputMode="numeric"
          style={{ maxWidth: 120 }}
        />
      </Field>
      <Check
        label="Notes required"
        hint="Every time entry needs a note."
        checked={notesRequired}
        onChange={setNotesRequired}
        disabled={!canEdit}
      />
      <FormError error={error} />
      {canEdit ? (
        <div>
          <Button variant="primary" type="submit" loading={pending} disabled={!dirty}>
            Save settings
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function Domains({ slug, canEdit, domains, myDomain }: { slug: string; canEdit: boolean; domains: string[]; myDomain: string }) {
  const { run, pending } = useRun();
  const [error, setError] = useState<string | null>(null);
  const hasMine = domains.includes(myDomain);

  return (
    <div className={styles.stack}>
      {domains.length ? (
        <ul className={styles.list}>
          {domains.map((d) => (
            <li key={d} className={styles.listRow}>
              <span className={styles.listMain}>{d}</span>
              {canEdit ? (
                <IconButton
                  size="sm"
                  label={`Remove ${d}`}
                  icon={<IconClose size={16} />}
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    run(() => removeWorkspaceDomain(slug, d), { success: `Removed ${d}.`, onError: setError });
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>No domains. People join by invitation only.</p>
      )}
      {canEdit && myDomain && !hasMine ? (
        <div>
          <Button
            disabled={pending}
            onClick={() => {
              setError(null);
              run(() => addWorkspaceDomain(slug), { success: `People at ${myDomain} can now join.`, onError: setError });
            }}
          >
            Let people at {myDomain} join automatically
          </Button>
        </div>
      ) : null}
      <FormError error={error} />
    </div>
  );
}

function Months({ slug, canEdit, months }: { slug: string; canEdit: boolean; months: MonthRow[] }) {
  const { run, pending } = useRun();
  const [reopening, setReopening] = useState<string | null>(null);

  return (
    <>
      <ul className={styles.list}>
        {months.map(({ month, lock }) => (
          <li key={month} className={styles.listRow}>
            <span className={styles.listMain}>
              <span>{formatMonth(month)}</span>
              {lock ? <span className={styles.tag}>Closed{lock.by ? ` by ${lock.by}` : ""}</span> : null}
            </span>
            {canEdit ? (
              lock ? (
                <IconButton
                  size="sm"
                  label={`Reopen ${formatMonth(month)}`}
                  icon={<IconUnlock size={16} />}
                  disabled={pending}
                  onClick={() => setReopening(month)}
                />
              ) : (
                <IconButton
                  size="sm"
                  label={`Close ${formatMonth(month)}`}
                  icon={<IconLock size={16} />}
                  disabled={pending}
                  onClick={() => run(() => closeMonth(slug, month), { success: `Closed ${formatMonth(month)}.` })}
                />
              )
            ) : null}
          </li>
        ))}
      </ul>
      <Dialog
        open={reopening !== null}
        onClose={() => setReopening(null)}
        width="sm"
        title={reopening ? `Reopen ${formatMonth(reopening)}` : "Reopen month"}
        description="People can then add, change and delete entries in this month, and rate changes apply to it again. The audit log records that you reopened it."
        footer={
          <>
            <Button variant="quiet" onClick={() => setReopening(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={pending}
              onClick={() => {
                const month = reopening;
                if (!month) return;
                run(() => reopenMonth(slug, month), {
                  success: `Reopened ${formatMonth(month)}.`,
                  onOk: () => setReopening(null),
                });
              }}
            >
              Reopen month
            </Button>
          </>
        }
      />
    </>
  );
}
