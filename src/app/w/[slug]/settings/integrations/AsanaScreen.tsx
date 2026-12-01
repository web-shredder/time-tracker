"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  chooseEstimateField,
  connectAsana,
  disconnectAsana,
  loadAsanaStatus,
  loadEstimateFields,
  refreshAsana,
  type AsanaStatus,
} from "@/server/asana/actions";
import type { AsanaNumberField } from "@/server/asana/client";
import { AsanaMark } from "@/ui/AsanaMark";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconBack, IconFetch, IconLink } from "@/ui/icons";
import { Select } from "@/ui/Select";
import { useToast } from "@/ui/Toast";
import { FormError, formatDate, useRun } from "../../_manage/shared";
import styles from "../../_manage/manage.module.css";
import own from "./integrations.module.css";

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {note ? <p className={styles.note}>{note}</p> : null}
      </div>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

function when(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${formatDate(iso.slice(0, 10))}, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

export function AsanaScreen({ slug, initial }: { slug: string; initial: AsanaStatus }) {
  const [status, setStatus] = useState(initial);
  const router = useRouter();

  async function reload() {
    const r = await loadAsanaStatus(slug);
    if (r.ok) setStatus(r.status);
  }

  return (
    <div className={styles.page}>
      <Link href={`/w/${slug}/settings`} className={styles.back}>
        <IconBack size={14} />
        Settings
      </Link>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={`${styles.title} ${styles.subtitleWithMark}`}>
            <AsanaMark size={22} />
            Asana
          </h1>
          <p className={styles.subtitle}>Pick Asana tasks on entries, see hours against estimates, and forecast the coming weeks.</p>
        </div>
      </div>
      <div className={styles.sections}>
        {!status.enabled ? (
          <Section title="Connection">
            <p className={styles.muted}>
              This installation cannot store an Asana token yet. The operator sets CALENDAR_TOKEN_KEY (a 32-byte key, base64) in the server environment, as described in docs/setup/ASANA.md.
            </p>
          </Section>
        ) : status.connected ? (
          <Connected slug={slug} status={status} onChange={reload} />
        ) : (
          <Connect slug={slug} onConnected={() => (void reload(), router.refresh())} />
        )}
        <Section title="What the tracker does in Asana">
          <p className={styles.muted}>Read-only: the tracker reads Asana and writes nothing to it.</p>
          <p className={styles.faint}>
            It reads the projects you link, their open tasks, and tasks completed in the last 180 days, with assignees, due dates, sections and the estimate field. Tasks are read again when someone opens the picker and they are older than 5 minutes, once a day, and when you refresh.
          </p>
        </Section>
      </div>
    </div>
  );
}

function Connect({ slug, onConnected }: { slug: string; onConnected: () => void }) {
  const [token, setToken] = useState("");
  const [choices, setChoices] = useState<{ gid: string; name: string }[] | null>(null);
  const [choice, setChoice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { run, pending } = useRun();

  function submit(gid?: string) {
    setError(null);
    run(() => connectAsana(slug, token, gid), {
      onOk: (r) => {
        if (r.connected) {
          setToken("");
          setChoices(null);
          onConnected();
        } else if (r.choices) {
          setChoices(r.choices);
          setChoice(r.choices[0]?.gid ?? "");
        }
      },
      onError: setError,
    });
  }

  return (
    <Section
      title="Connection"
      note="Paste a personal access token from Asana's developer console. A service account's token keeps working when a person leaves."
    >
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit(choices ? choice : undefined);
        }}
      >
        {choices ? (
          <Field label="Asana workspace" hint="This token reaches more than one Asana workspace.">
            <Select value={choice} onChange={(e) => setChoice(e.target.value)} options={choices.map((c) => ({ value: c.gid, label: c.name }))} />
          </Field>
        ) : (
          <Field label="Personal access token" hint="Stored encrypted on the server. It is never shown again.">
            <Input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
        )}
        <FormError error={error} />
        <div className={own.actions}>
          <Button type="submit" variant="primary" loading={pending} disabled={!token.trim()}>
            <AsanaMark size={14} />
            {choices ? "Connect this workspace" : "Connect Asana"}
          </Button>
          {choices ? (
            <Button variant="secondary" onClick={() => setChoices(null)}>
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
    </Section>
  );
}

function Connected({ slug, status, onChange }: { slug: string; status: AsanaStatus; onChange: () => Promise<void> }) {
  const { run, pending } = useRun();
  const toast = useToast();
  const router = useRouter();
  const [fields, setFields] = useState<AsanaNumberField[] | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  function openFields() {
    setFieldError(null);
    run(() => loadEstimateFields(slug), { onOk: (r) => setFields(r.fields), onError: setFieldError });
  }

  return (
    <>
      <Section title="Connection">
        <div className={own.row}>
          <div className={own.account}>
            <AsanaMark size={18} />
            <div>
              <p className={own.strong}>{status.workspaceName}</p>
              <p className={styles.faint}>{status.userName ? `Token of ${status.userName}` : "Asana workspace"}</p>
            </div>
          </div>
          <div className={own.actions}>
            <IconButton
              label="Read Asana again now"
              icon={<IconFetch />}
              loading={pending}
              onClick={() =>
                run(() => refreshAsana(slug), {
                  onOk: (r) => (toast.show({ message: r.read === 1 ? "Read 1 Asana project." : `Read ${r.read} Asana projects.` }), void onChange()),
                  onError: (e) => (toast.show({ message: e, tone: "error" }), void onChange()),
                })
              }
            />
            <Button variant="dangerQuiet" onClick={() => setConfirm(true)}>
              Disconnect
            </Button>
          </div>
        </div>
        <dl className={own.facts}>
          <dt>Connected</dt>
          <dd>
            {when(status.connectedAt)}
            {status.connectedByName ? ` by ${status.connectedByName}` : ""}
          </dd>
          <dt>Last read</dt>
          <dd>{when(status.lastSyncedAt)}</dd>
          {status.lastError ? (
            <>
              <dt>Last error</dt>
              <dd className={own.error}>{status.lastError}</dd>
            </>
          ) : null}
        </dl>
      </Section>

      <Section title="Linked projects" note="Each tracker project can link to one or more Asana projects. Only owners and admins link them.">
        <dl className={own.facts}>
          <dt>Linked projects</dt>
          <dd>{status.linkedProjects}</dd>
          <dt>Tasks read</dt>
          <dd>{status.cachedTasks}</dd>
        </dl>
        <div>
          <Link href={`/w/${slug}/settings/integrations/link-projects`} className={styles.actionLink}>
            <IconLink size={16} />
            Link projects
          </Link>
        </div>
      </Section>

      <Section title="Estimate field" note="Optional. The Asana number field that holds a task's estimate, for hours against estimate and the forecast.">
        {fields === null ? (
          <div className={own.row}>
            <p className={status.estimateFieldName ? undefined : styles.muted}>
              {status.estimateFieldName ? `${status.estimateFieldName}, read as ${status.estimateUnit}` : "No estimate field."}
            </p>
            <Button variant="secondary" size="sm" loading={pending} onClick={openFields}>
              {status.estimateFieldName ? "Change field" : "Choose field"}
            </Button>
          </div>
        ) : (
          <Field label="Estimate field" hint="Duration fields are read as minutes, other number fields as hours.">
            <Select
              value={status.estimateFieldGid ?? ""}
              onChange={(e) => {
                const gid = e.target.value || null;
                run(() => chooseEstimateField(slug, gid), {
                  success: gid ? "Estimate field saved. Tasks were read again." : "Estimate field removed.",
                  onOk: () => (setFields(null), void onChange()),
                  onError: setFieldError,
                });
              }}
              options={[
                { value: "", label: "No estimate field" },
                ...fields.map((f) => ({ value: f.gid, label: `${f.name}${f.format === "duration" ? " (duration, minutes)" : " (hours)"}` })),
              ]}
            />
          </Field>
        )}
        <FormError error={fieldError} />
      </Section>

      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Disconnect Asana"
        description="Deletes the token, the tasks read from Asana and every project link. Entries keep the Asana task names stored on them."
        width="sm"
      >
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            setDisconnectError(null);
            run(() => disconnectAsana(slug, typed), {
              onOk: () => {
                setConfirm(false);
                setTyped("");
                toast.show({ message: "Asana disconnected." });
                void onChange();
                router.refresh();
              },
              onError: setDisconnectError,
            });
          }}
        >
          <Field label={`Type ${status.workspaceName} to confirm`}>
            <Input autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </Field>
          <FormError error={disconnectError} />
          <div className={styles.footerEnd}>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={pending}>
              Disconnect Asana
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
