"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cancelWorkspaceDeletion, deleteWorkspaceNow, requestWorkspaceDeletion, workspaceDeletionSummary } from "@/server/deletion/actions";
import type { WorkspaceDeletionSummary } from "@/server/deletion/types";
import { GRACE_DAYS } from "@/server/deletion/types";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { FormError, useRun } from "../_manage/shared";
import { Reauth } from "./Reauth";
import { hoursText, longDate } from "./format";
import styles from "./deletion.module.css";

export type PendingDeletion = { dueAt: string; requestedBy: string };

type Props = { slug: string; workspaceName: string; pending: PendingDeletion | null };

const OPEN_PARAM = "confirm";

/** The body of Settings' "Delete workspace" section, for owners. */
export function DeleteWorkspace({ slug, workspaceName, pending }: Props) {
  const { run, pending: busy } = useRun();
  const [open, setOpen] = useState<"schedule" | "now" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Back from signing in again: reopen the dialog the person was in.
  useEffect(() => {
    const url = new URL(window.location.href);
    const which = url.searchParams.get(OPEN_PARAM);
    if (which === "delete-workspace" || which === "delete-workspace-now") {
      url.searchParams.delete(OPEN_PARAM);
      window.history.replaceState(null, "", url);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- opened once from the URL after a redirect
      setOpen(which === "delete-workspace" ? "schedule" : "now");
    }
  }, []);

  if (pending) {
    return (
      <div className={styles.block}>
        <p className={styles.textStrong}>
          Scheduled for permanent deletion on {longDate(pending.dueAt)}, by {pending.requestedBy}.
        </p>
        <p className={styles.text}>
          The workspace is read-only for everyone until then. Cancel the deletion to make it writable again, or delete it now.
        </p>
        <FormError error={error} />
        <div className={styles.actionsRow}>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              setError(null);
              run(() => cancelWorkspaceDeletion(slug), { success: "Deletion canceled. The workspace is writable again.", onError: setError });
            }}
          >
            Cancel deletion
          </Button>
          <Button variant="dangerQuiet" disabled={busy} onClick={() => setOpen("now")}>
            Delete now
          </Button>
        </div>
        {open === "now" ? <ConfirmDialog slug={slug} workspaceName={workspaceName} mode="now" onClose={() => setOpen(null)} /> : null}
      </div>
    );
  }

  return (
    <div className={styles.block}>
      <p className={styles.text}>
        Deletes the workspace&apos;s clients, projects, tasks, people, time entries, rates, contracts and files, for everyone. The workspace
        becomes read-only at once and is deleted after {GRACE_DAYS} days; any owner can cancel before then.
      </p>
      <div>
        <Button variant="danger" onClick={() => setOpen("schedule")}>
          Delete workspace
        </Button>
      </div>
      {open === "schedule" ? <ConfirmDialog slug={slug} workspaceName={workspaceName} mode="schedule" onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/** The ledger of what deleting the workspace removes, from the database's counts. */
export function WorkspaceLedger({ s }: { s: WorkspaceDeletionSummary }) {
  const rows: [string, string][] = [
    [
      "People",
      s.people_all > s.people
        ? `${s.people.toLocaleString("en-US")} active, ${(s.people_all - s.people).toLocaleString("en-US")} archived or removed`
        : s.people.toLocaleString("en-US"),
    ],
    ["Clients", s.clients.toLocaleString("en-US")],
    ["Projects", s.projects.toLocaleString("en-US")],
    ["Time entries", s.entries.toLocaleString("en-US")],
    ["Hours logged", hoursText(s.minutes)],
    ["Entry dates", s.first_entry && s.last_entry ? `${longDate(s.first_entry)} to ${longDate(s.last_entry)}` : "No entries"],
    ["Logo files", s.logos.toLocaleString("en-US")],
  ];
  return (
    <dl className={styles.ledger} aria-label="What is deleted">
      {rows.map(([k, v]) => (
        <div key={k} className={styles.ledgerRow}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ConfirmDialog({ slug, workspaceName, mode, onClose }: { slug: string; workspaceName: string; mode: "schedule" | "now"; onClose: () => void }) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [summary, setSummary] = useState<WorkspaceDeletionSummary | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);

  useEffect(() => {
    let live = true;
    workspaceDeletionSummary(slug).then((r) => {
      if (!live) return;
      if (r.ok) {
        setSummary(r.summary);
        setReauth(!r.summary.recent_sign_in);
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [slug]);

  const onError = (e: string) => {
    setError(e);
    if (/^Sign in again/.test(e)) setReauth(true);
  };
  const squish = (v: string) => v.trim().replace(/\s+/g, " ");
  const matches = squish(typed) === squish(workspaceName);
  const next = `/w/${slug}/settings?${OPEN_PARAM}=${mode === "schedule" ? "delete-workspace" : "delete-workspace-now"}`;

  return (
    <Dialog
      open
      onClose={onClose}
      width="md"
      title={mode === "schedule" ? `Delete ${workspaceName}` : `Delete ${workspaceName} now`}
      description={
        mode === "schedule"
          ? `The workspace becomes read-only for everyone now. After ${GRACE_DAYS} days it and everything below are permanently deleted. Any owner can cancel before then.`
          : "Everything below is permanently deleted as soon as you confirm. This cannot be undone or canceled."
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Keep workspace
          </Button>
          <Button
            variant="danger"
            loading={pending}
            disabled={!matches || reauth || !summary}
            onClick={() => {
              setError(null);
              if (mode === "schedule") {
                run(() => requestWorkspaceDeletion(slug, typed), {
                  onOk: (r) => {
                    if ("dueAt" in r) onClose();
                  },
                  success: "Deletion scheduled. The workspace is read-only.",
                  onError,
                });
              } else {
                run(() => deleteWorkspaceNow(slug, typed), {
                  onOk: () => router.push("/sign-in"),
                  onError,
                });
              }
            }}
          >
            {mode === "schedule" ? "Schedule deletion" : "Delete permanently"}
          </Button>
        </>
      }
    >
      <div className={styles.block}>
        {summary ? <WorkspaceLedger s={summary} /> : <p className={styles.text}>Counting what the workspace holds…</p>}
        <p className={styles.text}>
          Kept after deletion: one line in this installation&apos;s deletion log with these counts and a one-way hash of the workspace&apos;s
          web address. No names, email addresses or entries.
        </p>
        {mode === "schedule" ? (
          <p className={styles.text}>
            Export everything first:{" "}
            <a className={styles.link} href={`/api/w/${slug}/export`} download>
              Download all data
            </a>{" "}
            (a ZIP of CSV files).
          </p>
        ) : null}
        {reauth ? <Reauth next={next} /> : null}
        <Field label={`Type ${workspaceName} to confirm`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} data-autofocus disabled={reauth} />
        </Field>
        <FormError error={error} />
      </div>
    </Dialog>
  );
}
