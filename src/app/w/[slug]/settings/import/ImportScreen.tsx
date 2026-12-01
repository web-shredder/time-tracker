"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { runHarvestImport, startImportRun, type ImportCounts } from "@/server/workspace";
import { progressText, type ImportRunRow } from "@/server/harvest/progress";
import { Button } from "@/ui/Button";
import { IconBack } from "@/ui/icons";
import { Field, Input } from "@/ui/Field";
import { Table, type TableColumn } from "@/ui/Table";
import { FormError, useRun } from "../../_manage/shared";
import styles from "../../_manage/manage.module.css";

const TABLE_LABELS: Record<string, string> = {
  clients: "Clients",
  tasks: "Tasks",
  members: "People",
  projects: "Projects",
  retainer_terms: "Retainer terms",
  project_rates: "Project rates",
  project_tasks: "Project tasks",
  project_members: "Project people",
  project_member_rates: "Person rates on projects",
  member_rates: "Person rates",
  time_entries: "Time entries",
  time_entry_money: "Entry billable rates",
  time_entry_costs: "Entry cost rates",
};

type CountRow = ImportCounts["tables"][number];

export function ImportScreen({ slug }: { slug: string }) {
  const { run, pending } = useRun();
  const [accountId, setAccountId] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportCounts | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const [mode, setMode] = useState<"check" | "import">("check");
  const [elapsed, setElapsed] = useState(0);
  const [runId, setRunId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImportRunRow | null>(null);

  useEffect(() => {
    if (!pending) return;
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => {
      window.clearInterval(timer);
      setElapsed(0);
    };
  }, [pending]);

  // While the import runs, read its progress row once a second.
  useEffect(() => {
    if (!pending || !runId) return;
    let live = true;
    const poll = async () => {
      try {
        const res = await fetch(`/api/w/${encodeURIComponent(slug)}/import-runs/${runId}`, { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { run: ImportRunRow | null };
        if (live && body.run) setProgress(body.run);
      } catch {
        // The next poll tries again; the elapsed time keeps showing.
      }
    };
    const timer = window.setInterval(poll, 1000);
    return () => {
      live = false;
      window.clearInterval(timer);
      setProgress(null);
    };
  }, [pending, runId, slug]);
  const step = pending ? progressText(progress) : null;

  const key = `${accountId.trim()}:${token.trim()}`;
  const canImport = checked === key && result?.dryRun === true;

  function start(dryRun: boolean) {
    setError(null);
    setMode(dryRun ? "check" : "import");
    if (dryRun) setResult(null);
    setRunId(null);
    run(
      async () => {
        // The server makes the progress row and its id; the import then writes to that row only.
        const started = await startImportRun(slug, dryRun);
        if (started.ok) setRunId(started.runId);
        return runHarvestImport(slug, { accountId, token, dryRun, runId: started.ok ? started.runId : undefined });
      },
      {
      success: dryRun ? "Check finished. Nothing was saved." : "Import finished.",
      onOk: (r) => {
        setResult(r.result);
        setChecked(dryRun ? key : null);
        if (!dryRun) setToken("");
      },
      onError: setError,
      },
    );
  }

  const columns: TableColumn<CountRow>[] = [
    { key: "table", header: "Records", render: (r) => TABLE_LABELS[r.table] ?? r.table },
    { key: "inserted", header: "New", width: "96px", numeric: true, render: (r) => r.counts.inserted.toLocaleString("en-US") },
    { key: "updated", header: "Updated", width: "96px", numeric: true, render: (r) => r.counts.updated.toLocaleString("en-US") },
    {
      key: "skipped",
      header: "Skipped",
      width: "96px",
      numeric: true,
      render: (r) => (r.counts.skipped ? r.counts.skipped.toLocaleString("en-US") : <span className={styles.faint}>0</span>),
    },
  ];

  return (
    <div className={`${styles.page} ${styles.narrow}`}>
      <Link href={`/w/${slug}/settings`} className={styles.back}>
        <IconBack />
        Settings
      </Link>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Import from Harvest</h1>
          <p className={styles.subtitle}>
            Check first: it reads the whole account and counts what would change, then saves nothing. Running the import
            again later updates records in place.
          </p>
        </div>
      </div>

      <form
        className={styles.form}
        style={{ maxWidth: 480 }}
        onSubmit={(e) => {
          e.preventDefault();
          start(true);
        }}
      >
        <Field label="Harvest account ID" hint="In Harvest, under Developers, next to your personal access token.">
          <Input
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            name="harvest-account-id"
            data-autofocus
          />
        </Field>
        <Field label="Personal access token" hint="Used for this import only. It is not saved.">
          <Input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="new-password"
            name="harvest-token"
            spellCheck={false}
          />
        </Field>
        <FormError error={error} />
        <div className={styles.actions}>
          <Button type="submit" loading={pending && mode === "check"} disabled={pending || !accountId || !token}>
            Check
          </Button>
          <Button
            variant="primary"
            loading={pending && mode === "import"}
            disabled={pending || !canImport}
            onClick={() => start(false)}
          >
            Import
          </Button>
        </div>
        <p className={styles.note} role="status" aria-live="polite">
          {pending
            ? `${mode === "check" ? "Checking" : "Importing"} the Harvest account, ${elapsed} ${elapsed === 1 ? "second" : "seconds"} so far. A large account can take a few minutes. Keep this page open.`
            : canImport
              ? "The check finished. Import saves these changes."
              : "Run a check before importing."}
          {step ? (
            <>
              <br />
              <span className="tabular">{step}</span>
            </>
          ) : null}
        </p>
      </form>

      {result ? (
        <div className={styles.stack}>
          <h2 className={styles.sectionTitle}>{result.dryRun ? "What the import would change" : "What the import changed"}</h2>
          <Table tableKey="settings.import" caption="Import counts" columns={columns} rows={result.tables} rowKey={(r) => r.table} />
          <ul className={styles.note}>
            <li>Entries skipped in closed months: {result.skippedLocked.toLocaleString("en-US")}</li>
            <li>Entries skipped with zero hours: {result.skippedZeroHours.toLocaleString("en-US")}</li>
            <li>
              Records skipped for a missing client, project, task or person: {result.skippedInvalid.toLocaleString("en-US")}
            </li>
          </ul>
        </div>
      ) : null}
    </div>
  );
}
