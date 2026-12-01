"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { TaskKind } from "@/domain/tasks/standard";
import { TASK_TEMPLATES } from "@/domain/tasks/templates";
import type { HarvestConnection } from "@/server/harvest/client";
import { cleanAccountId, cleanToken } from "@/server/harvest/credentials";
import type { ImportPreview, RunComparison } from "@/server/harvest/preview";
import { progressText } from "@/server/harvest/progress";
import {
  applyTaskMapping,
  checkHarvestConnection,
  dismissTaskMapping,
  previewHarvestImport,
  runHarvestImport,
  startHarvestImport,
  undoTaskMapping,
  type ImportOptions,
  type RunSummary,
  type TaskMappingRow,
} from "@/server/harvest-import";
import { chooseTaskTemplate } from "@/server/tasks";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { IconBack, IconCheck } from "@/ui/icons";
import { Select } from "@/ui/Select";
import { FormError, formatDate, useRun } from "../../_manage/shared";
import { HelpButton } from "@/app/help/HelpLink";
import manage from "../../_manage/manage.module.css";
import styles from "./import.module.css";
import type { ImportPageData, MappingRow, RunView, TasksData } from "./types";

const TOKEN_PAGE = "https://id.getharvest.com/developers";

/** done: finished; current: the step to do now; open: available later; waiting: needs an earlier step. */
type StepState = "done" | "current" | "open" | "waiting";

const n = (v: number) => v.toLocaleString("en-US");
const hours = (minutes: number) => (minutes / 60).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
/** Tenths of a minute (the comparison's unit) as hours. */
const tenthsHours = (t: number) => (t / 600).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (count: number, one: string, many: string) => `${n(count)} ${count === 1 ? one : many}`;
const KIND_LABEL: Record<TaskKind, string> = { client: "Client work", internal: "Internal", time_off: "Time off" };

function dateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function ImportScreen({ slug, pendingDeletion, data }: { slug: string; pendingDeletion: boolean; data: ImportPageData }) {
  const router = useRouter();
  const [accountId, setAccountId] = useState("");
  const [token, setToken] = useState("");
  const [connection, setConnection] = useState<{ key: string; value: HarvestConnection } | null>(null);
  const [options, setOptions] = useState<ImportOptions>({ activeOnly: false, from: null, people: "invite" });
  const [preview, setPreview] = useState<{ key: string; value: ImportPreview; fits: boolean; estimate: number } | null>(null);
  const [run, setRun] = useState<RunView | null>(data.latest);
  const [error, setError] = useState<{ step: number; message: string } | null>(null);
  const [editingConnect, setEditingConnect] = useState(false);
  const { run: act, pending } = useRun();
  const [busy, setBusy] = useState<"check" | "preview" | "import" | null>(null);

  const credsKey = `${cleanAccountId(accountId) ?? ""}:${cleanToken(token) ?? ""}`;
  const optionsKey = `${credsKey}:${JSON.stringify(options)}`;
  const connected = connection && connection.key === credsKey ? connection.value : null;
  const previewed = preview && preview.key === optionsKey ? preview : null;
  const running = run?.state === "running";
  const imported = data.imported || run?.state === "finished";

  // Take the newest run from the server when a refresh brings a new one.
  const [serverRun, setServerRun] = useState(data.latest);
  if (data.latest !== serverRun) {
    setServerRun(data.latest);
    if (data.latest && (!run || data.latest.id !== run.id || data.latest.state !== run.state)) setRun(data.latest);
  }

  // While an import runs (also after a reload), read its row once a second.
  useEffect(() => {
    if (!running || !run) return;
    let live = true;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/w/${encodeURIComponent(slug)}/import-runs/${run.id}`, { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { run: (RunView & { started_at: string; finished_at: string | null }) | null };
        if (!live || !body.run) return;
        const next: RunView = { ...body.run, startedAt: body.run.started_at, finishedAt: body.run.finished_at };
        setRun(next);
        if (next.state !== "running") router.refresh();
      } catch {
        // The next read tries again.
      }
    }, 1000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [running, run?.id, slug, router]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocked = pendingDeletion;

  function check() {
    setError(null);
    setBusy("check");
    act(() => checkHarvestConnection(slug, { accountId, token }), {
      onOk: (r) => {
        setBusy(null);
        setConnection({ key: credsKey, value: r.connection });
        setEditingConnect(false);
      },
      onError: (message) => {
        setBusy(null);
        setError({ step: 1, message });
      },
    });
  }

  function doPreview() {
    setError(null);
    setBusy("preview");
    act(() => previewHarvestImport(slug, { accountId, token, options }), {
      onOk: (r) => {
        setBusy(null);
        setPreview({ key: optionsKey, value: r.preview, fits: r.fits, estimate: r.estimateSeconds });
        document.getElementById("step-2")?.scrollIntoView({ block: "start" });
      },
      onError: (message) => {
        setBusy(null);
        setError({ step: 2, message });
      },
    });
  }

  function doImport() {
    setError(null);
    setBusy("import");
    act(
      async () => {
        const started = await startHarvestImport(slug, { options });
        if (!started.ok) return started;
        setRun({
          id: started.runId,
          state: "running",
          status: "running",
          dry_run: false,
          phase_kind: null,
          phase: null,
          step: 0,
          steps: 0,
          records: null,
          inserted: null,
          updated: null,
          skipped: null,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          error: null,
          summary: null,
        });
        return runHarvestImport(slug, { accountId, token, runId: started.runId });
      },
      {
        onOk: () => {
          setBusy(null);
          router.refresh();
        },
        onError: (message) => {
          setBusy(null);
          setError({ step: 3, message });
          router.refresh();
        },
      },
    );
  }

  // Each step is done, open or waiting; the first open step is the current one.
  const done = [
    Boolean(connected?.isAdmin) && !editingConnect,
    Boolean(previewed) || (imported && !running),
    imported && !running,
    imported && data.tasks.rows.length === 0,
    false,
  ];
  const open = [true, Boolean(connected?.isAdmin), Boolean(previewed) || running || imported, imported, imported];
  // While an import runs, or after one stopped, the import step is the current one.
  const stopped = run?.state === "failed" || run?.state === "stopped";
  const current = running || (stopped && !imported) ? 2 : done.findIndex((d, i) => !d && open[i]);
  const states: StepState[] = done.map((d, i) => (i === current ? "current" : d ? "done" : open[i] ? "open" : "waiting"));
  if (running || stopped) states[2] = "current";
  const railText = [
    connected ? (connected.isAdmin ? "Connected" : "Needs an administrator's token") : "Account ID and token",
    previewed ? "Previewed" : connected?.isAdmin ? "Choose what to import" : "After step 1",
    running ? "Running" : run?.state === "failed" || run?.state === "stopped" ? "Stopped, nothing saved" : imported ? "Imported" : previewed ? "Ready to start" : "After step 2",
    !imported ? "After the import" : data.tasks.rows.length === 0 ? (data.tasks.mapping ? "Mapped" : "Nothing to map") : `${plural(data.tasks.rows.length, "row", "rows")} to map`,
    imported ? "Invite people, add fees" : "After the import",
  ];
  const titles = ["Connect to Harvest", "Preview", "Import", "Map tasks", "Next steps"];

  const last = data.lastFinished;

  return (
    <div className={`${manage.page}`}>
      <Link href={`/w/${slug}/settings`} className={manage.back}>
        <IconBack />
        Settings
      </Link>
      <div className={manage.head}>
        <div className={manage.titleBlock}>
          <h1 className={manage.title}>Import from Harvest</h1>
          <p className={manage.subtitle}>
            Brings clients, projects, tasks, people, rates and time entries from a Harvest account into this workspace. Running the
            import again later updates the same records in place and adds new ones.
            {last ? (
              <>
                {" "}
                Last import: {dateTime(last.finishedAt)}
                {last.summary ? `, ${plural(last.summary.entriesRead, "time entry", "time entries")} read` : ""}.
              </>
            ) : null}
          </p>
        </div>
        <HelpButton topic="harvest" />
      </div>

      {blocked ? (
        <p className={styles.banner} role="status">
          This workspace is scheduled for deletion and is read-only, so it cannot import. An owner can cancel the deletion in Settings.
        </p>
      ) : null}

      <div className={styles.layout}>
        <ol className={styles.rail} aria-label="Import steps">
          {titles.map((title, i) => (
            <li key={title} className={styles.railItem} data-state={states[i]}>
              <a href={`#step-${i + 1}`}>
                <span className={styles.num} aria-hidden="true">
                  {states[i] === "done" ? <IconCheck size={12} /> : i + 1}
                </span>
                <span className={styles.railName}>{title}</span>
                <span className={styles.railState}>{railText[i]}</span>
              </a>
            </li>
          ))}
        </ol>

        <div className={styles.steps}>
          {/* Step 1 */}
          <Step n={1} title={titles[0]} state={states[0]}
            action={connected && !editingConnect ? <Button size="sm" variant="quiet" onClick={() => setEditingConnect(true)}>Change</Button> : null}
          >
            {connected && !editingConnect ? (
              <ConnectionLine c={connected} />
            ) : (
              <>
                <p className={styles.lead}>
                  The import reads Harvest with a personal access token from a Harvest administrator. Create one on the{" "}
                  <a className={manage.actionLink} href={TOKEN_PAGE} target="_blank" rel="noreferrer">
                    Harvest Developers page
                  </a>{" "}
                  with &quot;Create new personal access token&quot;, then copy the token and the account ID shown with it.
                </p>
                <form
                  className={styles.stepBody}
                  onSubmit={(e) => {
                    e.preventDefault();
                    check();
                  }}
                >
                  <div className={styles.fields}>
                    <Field label="Account ID" hint="A number, such as 123456.">
                      <Input
                        value={accountId}
                        onChange={(e) => setAccountId(e.target.value)}
                        inputMode="numeric"
                        autoComplete="off"
                        name="harvest-account-id"
                        spellCheck={false}
                      />
                    </Field>
                    <Field label="Personal access token" hint="Used for each step on this page only. It is never saved.">
                      <Input
                        type="password"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        autoComplete="off"
                        name="harvest-token"
                        spellCheck={false}
                      />
                    </Field>
                  </div>
                  {error?.step === 1 ? <FormError error={error.message} /> : null}
                  <div className={styles.row}>
                    <Button type="submit" variant="primary" loading={busy === "check"} disabled={blocked || pending || !accountId.trim() || !token.trim()}>
                      Check connection
                    </Button>
                    {!data.latest && !data.imported ? null : (
                      <span className={styles.note}>After a reload, paste the token again: the page does not keep it.</span>
                    )}
                  </div>
                </form>
              </>
            )}
            {connected && !connected.isAdmin ? <NonAdmin c={connected} /> : null}
          </Step>

          {/* Step 2 */}
          <Step n={2} title={titles[1]} state={states[1]}>
            {states[1] === "waiting" ? (
              <p className={styles.note}>
                {connected && !connected.isAdmin
                  ? "A preview needs a token from a Harvest administrator."
                  : "Check the connection first. The preview reads the whole Harvest account and saves nothing."}
              </p>
            ) : (
              <div className={styles.stepBody}>
                <p className={styles.lead}>Choose what to bring over, then preview. The preview reads the whole account and saves nothing.</p>
                <OptionsForm options={options} onChange={setOptions} disabled={pending || running} />
                {error?.step === 2 ? <FormError error={error.message} /> : null}
                <div className={styles.row}>
                  <Button variant={previewed ? "secondary" : "primary"} loading={busy === "preview"} disabled={blocked || pending || running} onClick={doPreview}>
                    {preview ? "Preview again" : "Preview import"}
                  </Button>
                  {busy === "preview" ? <span className={styles.note}>Reading the Harvest account. A large account takes a minute or more.</span> : null}
                  {preview && !previewed && busy !== "preview" ? <span className={styles.note}>The options changed. Preview again before importing.</span> : null}
                </div>
                {previewed ? <PreviewSummary p={previewed.value} people={options.people} /> : null}
              </div>
            )}
          </Step>

          {/* Step 3 */}
          <Step n={3} title={titles[2]} state={states[2]}>
            <ImportStep
              run={run}
              previewed={previewed}
              canStart={!blocked && !pending && !running && Boolean(previewed?.fits)}
              starting={busy === "import" && !running}
              error={error?.step === 3 ? error.message : null}
              onStart={doImport}
              hasToken={Boolean(connected)}
            />
          </Step>

          {/* Step 4 */}
          <Step n={4} title={titles[3]} state={states[3]}>
            {imported ? (
              <TasksStep slug={slug} tasks={data.tasks} disabled={blocked || running} />
            ) : (
              <p className={styles.note}>After the import, match the tasks from Harvest to this workspace&apos;s standard task list, so reports group work the same way.</p>
            )}
          </Step>

          {/* Step 5 */}
          <Step n={5} title={titles[4]} state={states[4]}>
            {imported ? (
              <NextStepsList slug={slug} next={data.next} />
            ) : (
              <p className={styles.note}>After the import: invite people, enter retainer fees and check roles.</p>
            )}
          </Step>
        </div>
      </div>
    </div>
  );
}

function Step({ n: number, title, state, action, children }: { n: number; title: string; state: StepState; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={`step-${number}`} className={styles.step} data-state={state} aria-labelledby={`step-${number}-title`}>
      <div className={styles.stepHead} data-state={state}>
        <span className={styles.num} aria-hidden="true">
          {state === "done" ? <IconCheck size={12} /> : number}
        </span>
        <h2 id={`step-${number}-title`} className={styles.stepTitle}>
          <span className="visually-hidden">Step {number}: </span>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function ConnectionLine({ c }: { c: HarvestConnection }) {
  return (
    <p className={styles.summaryLine}>
      {c.companyName ? <>Connected to {c.companyName} </> : <>Connected </>}
      as {c.personName || c.personEmail}
      {c.isAdmin ? ", a Harvest administrator." : "."}
    </p>
  );
}

function NonAdmin({ c }: { c: HarvestConnection }) {
  const who = c.personName || c.personEmail;
  return (
    <div className={styles.callout} data-tone="warning" role="status">
      <p className={styles.calloutTitle}>{who} is not a Harvest administrator</p>
      <p>Harvest shows other people, rates and everyone&apos;s time only to administrators. An import with this token would be missing:</p>
      <ul>
        <li>everyone&apos;s time except {who}&apos;s own entries</li>
        <li>the other people, their capacity and their billable and cost rates</li>
        <li>project rates and person rates on projects</li>
      </ul>
      <p>The import does not run with it. Ask a Harvest administrator to create a token, or sign in to Harvest as one and create it there.</p>
    </div>
  );
}

function OptionsForm({ options, onChange, disabled }: { options: ImportOptions; onChange: (o: ImportOptions) => void; disabled: boolean }) {
  return (
    <div className={styles.options}>
      <fieldset className={styles.fieldset} disabled={disabled}>
        <legend className={styles.legend}>Archived clients and projects</legend>
        <Radio name="archived" checked={!options.activeOnly} onChange={() => onChange({ ...options, activeOnly: false })} label="Import them" hint="They arrive archived, with their history." />
        <Radio name="archived" checked={options.activeOnly} onChange={() => onChange({ ...options, activeOnly: true })} label="Leave them out" hint="Their time entries are left out too." />
      </fieldset>
      <fieldset className={styles.fieldset} disabled={disabled}>
        <legend className={styles.legend}>Earliest date</legend>
        <Input
          type="date"
          aria-label="Earliest date to import"
          value={options.from ?? ""}
          max={new Date().toISOString().slice(0, 10)}
          onChange={(e) => onChange({ ...options, from: e.target.value || null })}
        />
        <span className={styles.radioHint}>Leave empty to import all time. Entries before this date are left out.</span>
      </fieldset>
      <fieldset className={styles.fieldset} disabled={disabled}>
        <legend className={styles.legend}>People from Harvest</legend>
        <Radio
          name="people"
          checked={options.people === "invite"}
          onChange={() => onChange({ ...options, people: "invite" })}
          label="Add as invited members"
          hint="Each can sign in with Google using the email address Harvest has."
        />
        <Radio
          name="people"
          checked={options.people === "placeholder"}
          onChange={() => onChange({ ...options, people: "placeholder" })}
          label="Add as archived placeholders"
          hint="Their entries show their name; they cannot sign in until you restore them on the Team screen."
        />
      </fieldset>
    </div>
  );
}

function Radio({ name, checked, onChange, label, hint }: { name: string; checked: boolean; onChange: () => void; label: string; hint: string }) {
  return (
    <label className={styles.radio}>
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span>
        {label}
        <span className={styles.radioHint}>{hint}</span>
      </span>
    </label>
  );
}

function PeopleNames({ title, list }: { title: string; list: { name: string; email: string }[] }) {
  if (list.length === 0) return null;
  return (
    <p>
      {title}: {list.map((p) => `${p.name} (${p.email})`).join(", ")}
    </p>
  );
}

function PreviewSummary({ p, people }: { p: ImportPreview; people: ImportOptions["people"] }) {
  const t = p.projects.byType;
  const types = [
    [t.retainer, "retainer", "retainers"],
    [t.fixed_fee, "fixed fee", "fixed fee"],
    [t.hourly, "hourly", "hourly"],
    [t.internal, "internal", "internal"],
    [t.time_off, "time off", "time off"],
  ] as const;
  const maxYear = Math.max(1, ...p.entries.byYear.map((y) => y.minutes));
  const w = p.warnings;
  const warnings: string[] = [];
  if (w.closedMonth) warnings.push(`${plural(w.closedMonth, "entry is", "entries are")} in months this workspace has closed (${hours(w.closedMonthMinutes)} hours). They are skipped; reopen those months in Settings to import them.`);
  if (w.retainersTodayBudget) warnings.push(`${plural(w.retainersTodayBudget, "retainer uses", "retainers use")} today's monthly budget for its whole history, because Harvest keeps only the current budget. Change the terms on the project if the budget changed.`);
  if (w.billableWithoutRate) warnings.push(`${plural(w.billableWithoutRate, "billable entry has", "billable entries have")} no billable rate in Harvest. They are stored with a rate of 0.`);
  if (w.overOneDay) warnings.push(`${plural(w.overOneDay, "entry is", "entries are")} over 24 hours and ${w.overOneDay === 1 ? "is" : "are"} imported whole.`);
  if (w.zeroHours) warnings.push(`${plural(w.zeroHours, "entry has", "entries have")} zero hours and ${w.zeroHours === 1 ? "is" : "are"} skipped.`);
  if (w.runningTimers) warnings.push(`${plural(w.runningTimers, "timer is", "timers are")} still running in Harvest and ${w.runningTimers === 1 ? "is" : "are"} skipped until stopped.`);
  if (w.overOneWeek) warnings.push(`${plural(w.overOneWeek, "entry is", "entries are")} over one week long and skipped.`);
  if (w.missingReference) warnings.push(`${plural(w.missingReference, "entry points", "entries point")} at a client, project, task or person that is not imported, and ${w.missingReference === 1 ? "is" : "are"} skipped.`);
  if (p.people.withoutEmail) warnings.push(`${plural(p.people.withoutEmail, "person has", "people have")} no email address or one shared with someone else in Harvest, and get a placeholder address that cannot sign in.`);
  const ex = p.excluded;
  const left: string[] = [];
  if (ex.clients || ex.projects) left.push(`${plural(ex.clients, "archived client", "archived clients")} and ${plural(ex.projects, "archived project", "archived projects")}, with ${plural(ex.entriesArchived, "entry", "entries")}`);
  if (ex.entriesBeforeFrom) left.push(`${plural(ex.entriesBeforeFrom, "entry", "entries")} before the earliest date`);

  return (
    <div className={styles.stepBody}>
      <dl className={styles.facts}>
        <dt>Clients</dt>
        <dd>
          {plural(p.clients.total, "client", "clients")}, {n(p.clients.new)} new{p.clients.archived ? `, ${n(p.clients.archived)} archived in Harvest` : ""}.
        </dd>
        <dt>Projects</dt>
        <dd>
          {plural(p.projects.total, "project", "projects")}:{" "}
          {types.filter(([c]) => c > 0).map(([c, one, many]) => `${n(c)} ${c === 1 ? one : many}`).join(", ")}.
          {p.projects.archived ? ` ${n(p.projects.archived)} archived in Harvest.` : ""}
        </dd>
        <dt>Tasks</dt>
        <dd>{plural(p.tasks.total, "task", "tasks")}. In step 4 you match them to this workspace&apos;s standard list.</dd>
        <dt>People</dt>
        <dd>
          {[
            p.people.added.length
              ? `${plural(p.people.added.length, "active person", "active people")} added ${people === "invite" ? (p.people.added.length === 1 ? "as an invited member" : "as invited members") : "as archived placeholders"}`
              : null,
            p.people.inactive.length ? `${plural(p.people.inactive.length, "inactive person", "inactive people")} added archived` : null,
            p.people.matched.length ? `${plural(p.people.matched.length, "person matches", "people match")} someone already here by email` : null,
          ]
            .filter(Boolean)
            .join("; ")}
          .
          {p.people.matched.length + p.people.added.length + p.people.inactive.length > 0 ? (
            <details className={styles.people}>
              <summary>Show names</summary>
              <div className={styles.peopleList}>
                <PeopleNames title="Match by email" list={p.people.matched} />
                <PeopleNames title="Added" list={p.people.added} />
                <PeopleNames title="Inactive, added archived" list={p.people.inactive} />
              </div>
            </details>
          ) : null}
        </dd>
        <dt>Time entries</dt>
        <dd>
          {p.entries.total === 0 ? (
            "No entries to import."
          ) : (
            <>
              {plural(p.entries.total, "entry", "entries")} ({n(p.entries.new)} new) from {formatDate(p.entries.first!)} to {formatDate(p.entries.last!)}:{" "}
              {hours(p.entries.minutes)} hours, {hours(p.entries.billableMinutes)} billable.
            </>
          )}
        </dd>
        {left.length ? (
          <>
            <dt>Left out</dt>
            <dd>{left.join("; ")}.</dd>
          </>
        ) : null}
      </dl>

      {p.entries.byYear.length > 0 ? (
        <div className={styles.stepBody}>
          <h3 className={styles.subhead}>Hours per year</h3>
          <div className={styles.bars} role="list">
            {p.entries.byYear.map((y) => (
              <div key={y.year} role="listitem" style={{ display: "contents" }} aria-label={`${y.year}: ${hours(y.minutes)} hours`}>
                <span className={styles.barYear}>{y.year}</span>
                <span className={styles.barTrack} aria-hidden="true">
                  <span className={styles.barFill} style={{ width: `${(100 * y.minutes) / maxYear}%` }} />
                </span>
                <span className={styles.barValue}>{hours(y.minutes)} h</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {warnings.length ? (
        <div className={styles.callout}>
          <p className={styles.calloutTitle}>Before you import</p>
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function ImportStep({
  run,
  previewed,
  canStart,
  starting,
  error,
  onStart,
  hasToken,
}: {
  run: RunView | null;
  previewed: { fits: boolean; estimate: number } | null;
  canStart: boolean;
  starting: boolean;
  error: string | null;
  onStart: () => void;
  hasToken: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const running = run?.state === "running";
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [running]);

  const start = (
    <div className={styles.stepBody}>
      <p className={styles.lead}>
        The import writes everything in one database transaction: if any part fails, nothing is saved. Running it again later updates the same
        records in place.
      </p>
      {previewed && !previewed.fits ? (
        <div className={styles.callout} data-tone="warning" role="status">
          <p>
            This account is too large for the import screen&apos;s time limit (about {duration(previewed.estimate)} needed). Choose a later earliest
            date in step 2, or ask the person who runs this installation to import with the command line.
          </p>
        </div>
      ) : null}
      {error && run?.state !== "failed" ? <FormError error={error} /> : null}
      <div className={styles.row}>
        <Button variant="highlight" onClick={onStart} disabled={!canStart} loading={starting}>
          {run && run.state !== "running" ? "Start import again" : "Start import"}
        </Button>
        <span className={styles.note}>
          {previewed?.fits ? `About ${duration(previewed.estimate)}. Keep this page open; a reload keeps the progress.` : "Preview first, in step 2."}
        </span>
      </div>
    </div>
  );

  if (!run) return start;

  if (running) {
    const pct = run.steps ? Math.round((100 * run.step) / run.steps) : 0;
    const elapsed = (now - new Date(run.startedAt).getTime()) / 1000;
    return (
      <div className={styles.progress} role="status" aria-live="polite">
        <p className={styles.summaryLine}>Importing. {duration(elapsed)} so far.</p>
        <span className={styles.progressTrack} aria-hidden="true">
          <span className={styles.progressFill} style={{ width: `${pct}%` }} />
        </span>
        <p className={`${styles.note} tabular`}>{progressText(run) ?? "Reading the Harvest account."}</p>
        <p className={styles.note}>Nothing is visible in the workspace until the import finishes. You can reload this page; the progress continues here.</p>
      </div>
    );
  }

  if (run.state === "finished" && run.summary) {
    return (
      <div className={styles.stepBody}>
        <p className={styles.summaryLine}>
          Imported {run.finishedAt ? dateTime(run.finishedAt) : ""} in {duration(run.summary.readSeconds + run.summary.writeSeconds)}.
        </p>
        {run.summary.tables.every((t) => t.counts.inserted === 0 && t.counts.updated === 0) ? (
          <p className={styles.summaryLine}>Nothing changed in Harvest since the last import, so no record was written.</p>
        ) : null}
        <Outcome s={run.summary} />
        {hasToken ? start : <p className={styles.note}>To import again, paste the token in step 1 and preview.</p>}
      </div>
    );
  }

  const message =
    run.state === "stopped"
      ? "The import stopped before it finished (the server request ended), so nothing was saved. Run it again; if it stops again, choose a later earliest date in step 2."
      : (run.error ?? "The import stopped, so nothing was saved. Run it again.");
  return (
    <div className={styles.stepBody}>
      <div className={styles.callout} data-tone="danger" role="alert">
        <p className={styles.calloutTitle}>The import did not finish</p>
        <p>{message}</p>
      </div>
      {hasToken ? start : <p className={styles.note}>Paste the token in step 1 and preview again to retry.</p>}
    </div>
  );
}

const REASONS: Record<string, string> = {
  zero_hours: "zero hours",
  running_timer: "timer still running",
  over_one_week: "over one week",
  locked_month: "in a closed month",
  missing_from_database: "not written",
  missing_person: "person not imported",
  missing_project: "project not imported",
  missing_task: "task not imported",
  missing_client: "client not imported",
};

function Outcome({ s }: { s: RunSummary }) {
  const c = s.comparison;
  const counts = new Map(s.tables.map((t) => [t.table, t.counts]));
  const changed = (t: string) => {
    const x = counts.get(t as never);
    return x ? `${n(x.inserted)} new, ${n(x.updated)} updated` : "";
  };
  return (
    <div className={styles.stepBody}>
      <dl className={styles.facts}>
        <dt>Clients</dt>
        <dd>{changed("clients")}</dd>
        <dt>Projects</dt>
        <dd>{changed("projects")}</dd>
        <dt>Tasks</dt>
        <dd>{changed("tasks")}</dd>
        <dt>People</dt>
        <dd>{changed("members")}</dd>
        <dt>Time entries</dt>
        <dd>{changed("time_entries")}</dd>
      </dl>
      {c ? <Comparison c={c} /> : null}
    </div>
  );
}

function why(f: RunComparison["total"]): string {
  if (f.harvest === f.database) return "Same";
  const parts: string[] = [];
  if (f.rounding) parts.push("rounding to whole minutes");
  if (f.missing) parts.push(`${tenthsHours(f.missing)} h skipped`);
  if (f.unexplained) parts.push(`${tenthsHours(f.unexplained)} h not explained`);
  return parts.join(", ").replace(/^./, (ch) => ch.toUpperCase());
}

function Comparison({ c }: { c: RunComparison }) {
  const diff = (f: RunComparison["total"]) => {
    const d = (f.database - f.harvest) / 600;
    if (Math.abs(d) < 0.005) return "0.00";
    return `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}`;
  };
  const entries = c.counts.find((x) => x.table === "time_entries");
  const clean = c.missing.length === 0 && c.differing === 0 && c.extraInDatabase === 0 && c.total.unexplained === 0;
  return (
    <div className={styles.stepBody}>
      <h3 className={styles.subhead}>Harvest compared with this workspace</h3>
      <p className={styles.note}>
        Checked inside the import before it was saved. Harvest stores hours to two decimals and this workspace stores whole minutes, so small
        differences are rounding.
      </p>
      <div className={styles.ledgerWrap}>
        <table className={styles.ledger}>
          <thead>
            <tr>
              <th scope="col">Year</th>
              <th scope="col">Harvest h</th>
              <th scope="col">Imported h</th>
              <th scope="col" className={styles.hideNarrow}>Difference</th>
              <th scope="col">Why</th>
            </tr>
          </thead>
          <tbody>
            {c.byYear.map((y) => (
              <tr key={y.key}>
                <td>{y.key}</td>
                <td>{tenthsHours(y.harvest)}</td>
                <td>{tenthsHours(y.database)}</td>
                <td className={styles.hideNarrow}>{diff(y)}</td>
                <td>{why(y)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>All time</td>
              <td>{tenthsHours(c.total.harvest)}</td>
              <td>{tenthsHours(c.total.database)}</td>
              <td className={styles.hideNarrow}>{diff(c.total)}</td>
              <td>{why(c.total)}</td>
            </tr>
            <tr>
              <td>Billable</td>
              <td>{tenthsHours(c.billable.harvest)}</td>
              <td>{tenthsHours(c.billable.database)}</td>
              <td className={styles.hideNarrow}>{diff(c.billable)}</td>
              <td>{why(c.billable)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className={styles.summaryLine}>
        {entries ? `${n(entries.harvest)} entries in Harvest, ${n(entries.database)} in this workspace.` : null}{" "}
        {clean ? "Every Harvest entry is here with the same hours, date, person, project and billable flag." : null}
      </p>
      {c.missing.length ? (
        <div className={styles.callout}>
          <p className={styles.calloutTitle}>Not imported</p>
          <ul>
            {c.missing.map((m) => (
              <li key={`${m.table}:${m.reason}`}>
                {plural(m.records, m.table === "time_entries" ? "entry" : "record", m.table === "time_entries" ? "entries" : "records")}
                {m.table !== "time_entries" ? ` (${m.table})` : ""}: {REASONS[m.reason] ?? m.reason}
                {m.hours ? `, ${m.hours.toFixed(2)} h` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {c.differing || c.extraInDatabase ? (
        <div className={styles.callout} data-tone="warning">
          <ul>
            {c.differing ? <li>{plural(c.differing, "entry differs", "entries differ")} from Harvest in a field other than rounding.</li> : null}
            {c.extraInDatabase ? <li>{plural(c.extraInDatabase, "imported entry is", "imported entries are")} no longer in Harvest.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function TasksStep({ slug, tasks, disabled }: { slug: string; tasks: TasksData; disabled: boolean }) {
  const { run, pending } = useRun();
  const [template, setTemplate] = useState(tasks.template ?? "");
  const initial = useMemo(() => {
    const out: Record<string, { target: string; group: string }> = {};
    for (const r of tasks.rows) {
      const kind = r.kind ?? "client";
      out[rowKey(r)] = { target: r.suggestion?.targetId ?? "", group: tasks.groups[kind][0]?.id ?? "" };
    }
    return out;
  }, [tasks]);
  const [choices, setChoices] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  // New rows from the server (after the list changes or a mapping is undone) reset the choices.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setChoices(initial);
  }

  const m = tasks.mapping;
  const chosenTemplate = TASK_TEMPLATES.find((t) => t.key === template);

  const apply = () => {
    setError(null);
    const rows: TaskMappingRow[] = tasks.rows.map((r) => {
      const c = choices[rowKey(r)];
      const kind = r.kind ?? "client";
      return c.target === "keep" ? { taskId: r.taskId, kind, keepGroupId: c.group } : { taskId: r.taskId, kind, targetId: c.target };
    });
    run(() => applyTaskMapping(slug, rows), {
      success: "Task mapping applied.",
      onError: setError,
    });
  };

  return (
    <div className={styles.stepBody}>
      {m ? (
        <div className={styles.callout} data-tone="ok" role="status">
          <p className={styles.calloutTitle}>Task mapping applied {dateTime(m.createdAt)}</p>
          <p>
            {plural(m.moved, "entry", "entries")} ({hours(m.minutes)} hours) moved to standard tasks, and {plural(m.merged, "Harvest task", "Harvest tasks")}{" "}
            archived as merged
            {m.kept ? `; ${plural(m.kept, "task", "tasks")} kept on the standard list` : ""}. Hours, billable flags and rates did not change.
          </p>
          <div className={styles.row}>
            <Button size="sm" disabled={pending || disabled} onClick={() => run(() => undoTaskMapping(slug), { success: "Task mapping undone." })}>
              Undo task mapping
            </Button>
            <Button size="sm" variant="quiet" disabled={pending || disabled} onClick={() => run(() => dismissTaskMapping(slug), { success: "Task mapping kept." })}>
              Keep this mapping
            </Button>
          </div>
        </div>
      ) : null}

      {tasks.rows.length === 0 ? (
        !m ? <p className={styles.summaryLine}>Every imported task is on the standard list or merged into it.</p> : null
      ) : (
        <>
          <p className={styles.lead}>
            Harvest&apos;s tasks become this workspace&apos;s standard tasks, so reports group the same work the same way. Each row is one Harvest task on
            one kind of project. Entries keep their hours, billable flags and rates; you can undo this.
          </p>

          {tasks.canSwapTemplate ? (
            <div className={styles.stepBody}>
              <h3 className={styles.subhead}>Which list fits your agency?</h3>
              <div className={styles.row}>
                <Select
                  className={styles.templatePick}
                  aria-label="Standard task list"
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                  options={[
                    ...(tasks.template ? [] : [{ value: "", label: "Current list (changed)" }]),
                    ...TASK_TEMPLATES.map((t) => ({ value: t.key, label: t.key === tasks.template ? `${t.name} (current)` : t.name })),
                  ]}
                  disabled={pending || disabled}
                />
                {template && template !== (tasks.template ?? "") ? (
                  <Button
                    disabled={pending || disabled}
                    onClick={() => run(() => chooseTaskTemplate(slug, template), { success: `Standard list changed to ${chosenTemplate?.name}.`, onError: setError })}
                  >
                    Use this list
                  </Button>
                ) : null}
              </div>
              {chosenTemplate ? <p className={styles.note}>{chosenTemplate.summary} Internal and time off tasks stay the same.</p> : null}
            </div>
          ) : null}

          <MappingTable rows={tasks.rows} tasks={tasks} choices={choices} onChange={(k, v) => setChoices((c) => ({ ...c, [k]: v }))} disabled={pending || disabled} />
          {error ? <FormError error={error} /> : null}
          <div className={styles.row}>
            <Button variant="primary" disabled={pending || disabled || tasks.rows.some((r) => !choices[rowKey(r)]?.target)} onClick={apply}>
              Apply task mapping
            </Button>
            <span className={styles.note}>You can skip this and map tasks later from here or from the Tasks screen.</span>
          </div>
        </>
      )}
    </div>
  );
}

const rowKey = (r: MappingRow) => `${r.taskId}:${r.kind ?? "none"}`;

const WHY: Record<string, string> = {
  name: "Same name",
  similar: "Similar name",
  description: "Matches the task description",
  fallback: "No close match. Check this one.",
};

function MappingTable({
  rows,
  tasks,
  choices,
  onChange,
  disabled,
}: {
  rows: MappingRow[];
  tasks: TasksData;
  choices: Record<string, { target: string; group: string }>;
  onChange: (key: string, value: { target: string; group: string }) => void;
  disabled: boolean;
}) {
  return (
    <table className={styles.mapTable}>
      <thead>
        <tr>
          <th scope="col">Harvest task</th>
          <th scope="col" className={styles.numCell}>Entries</th>
          <th scope="col" className={styles.numCell}>Hours</th>
          <th scope="col">Moves to</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const kind = r.kind ?? "client";
          const key = rowKey(r);
          const c = choices[key] ?? { target: "", group: "" };
          const suggested = r.suggestion && c.target === r.suggestion.targetId;
          return (
            <tr key={key}>
              <td>
                <span className={styles.mapName}>
                  <span>{r.name}</span>
                  <span className={styles.mapKind}>{r.kind ? `On ${KIND_LABEL[r.kind].toLowerCase()} projects` : "No entries"}</span>
                </span>
              </td>
              <td className={styles.numCell}>{n(r.entries)}</td>
              <td className={styles.numCell}>{hours(r.minutes)}</td>
              <td className={styles.choiceCell}>
                <div className={styles.mapChoice}>
                  <Select
                    aria-label={`Standard task for ${r.name}${r.kind ? `, ${KIND_LABEL[r.kind].toLowerCase()}` : ""}`}
                    value={c.target}
                    disabled={disabled}
                    onChange={(e) => onChange(key, { ...c, target: e.target.value })}
                    options={[
                      ...tasks.standard[kind].map((t) => ({ value: t.id, label: `${t.name} (${t.group})` })),
                      { value: "keep", label: "Keep as its own task" },
                    ]}
                  />
                  {c.target === "keep" ? (
                    <Select
                      aria-label={`Group for ${r.name}`}
                      value={c.group}
                      disabled={disabled}
                      onChange={(e) => onChange(key, { ...c, group: e.target.value })}
                      options={tasks.groups[kind].map((g) => ({ value: g.id, label: `In the group ${g.name}` }))}
                    />
                  ) : suggested ? (
                    <span className={styles.why} data-look={r.suggestion!.via === "fallback" ? "1" : undefined}>
                      {r.suggestion!.via === "synonym" ? `Suggested: "${r.suggestion!.matched}" in the name` : WHY[r.suggestion!.via]}
                    </span>
                  ) : null}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function NextStepsList({ slug, next }: { slug: string; next: ImportPageData["next"] }) {
  const items: { title: string; body: ReactNode; links: { href: string; label: string }[] }[] = [
    {
      title: next.invited.length ? `Invite people: ${plural(next.invited.length, "person has", "people have")} not signed in` : "People",
      body: next.invited.length ? (
        <>
          {next.invited.slice(0, 8).map((p) => p.name).join(", ")}
          {next.invited.length > 8 ? ` and ${n(next.invited.length - 8)} more` : ""}. Each signs in with Google using the email address Harvest has; tell
          them the address of this app.
          {next.placeholders ? ` ${plural(next.placeholders, "archived person has", "archived people have")} entries and cannot sign in.` : ""}
        </>
      ) : (
        <>Everyone the import added has signed in{next.placeholders ? `; ${plural(next.placeholders, "archived person has", "archived people have")} entries and cannot sign in` : ""}.</>
      ),
      links: [{ href: `/w/${slug}/team`, label: "Open Team" }],
    },
    {
      title: "Enter retainer fees and contract dates",
      body: (
        <>
          Harvest holds no monthly fees, so imported retainers have hours only.{" "}
          {next.retainersWithoutFee ? `${plural(next.retainersWithoutFee, "active retainer has", "active retainers have")} no monthly fee yet.` : "Every active retainer has a fee."}
        </>
      ),
      links: [
        { href: `/w/${slug}/reports/retainers/terms`, label: "Open Retainer terms" },
        { href: `/w/${slug}/reports/renewals`, label: "Open Renewals" },
      ],
    },
    {
      title: "Add client websites",
      body: next.clientsWithoutWebsite
        ? `${plural(next.clientsWithoutWebsite, "active client has", "active clients have")} no website, so ${next.clientsWithoutWebsite === 1 ? "it shows" : "they show"} no logo.`
        : "Every active client has a website.",
      links: [{ href: `/w/${slug}/clients`, label: "Open Clients" }],
    },
    {
      title: "Review roles",
      body: `Everyone the import adds is a Member. Now: ${plural(next.roles.owner, "owner", "owners")}, ${plural(next.roles.admin, "admin", "admins")}, ${plural(next.roles.manager, "manager", "managers")}, ${plural(next.roles.member, "member", "members")}. Admins and managers see more; only owners see cost rates.`,
      links: [{ href: `/w/${slug}/team`, label: "Open Team" }],
    },
  ];
  return (
    <ul className={styles.checklist}>
      {items.map((it) => (
        <li key={it.title} className={styles.checkItem}>
          <div>
            <p className={styles.checkTitle}>{it.title}</p>
            <p className={styles.note}>{it.body}</p>
          </div>
          <div className={styles.checkLinks}>
            {it.links.map((l) => (
              <Link key={l.href + l.label} href={l.href} className={manage.actionLink}>
                {l.label}
              </Link>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}
