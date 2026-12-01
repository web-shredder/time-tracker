"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { createApiToken, revokeApiToken, type ApiTokenRow } from "@/server/usage/actions";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconBack, IconCopy, IconDelete } from "@/ui/icons";
import { useToast } from "@/ui/Toast";
import { Check, FormError, useRun } from "../../_manage/shared";
import manage from "../../_manage/manage.module.css";
import styles from "../../_usage/usage.module.css";

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className={manage.section}>
      <div className={manage.sectionHead}>
        <h2 className={manage.sectionTitle}>{title}</h2>
        {note ? <p className={manage.note}>{note}</p> : null}
      </div>
      <div className={manage.sectionBody}>{children}</div>
    </section>
  );
}

/** The scopes in the order the form lists them, with what each lets a token do. */
const SCOPES: { scope: string; label: string; hint: string }[] = [
  { scope: "usage:write", label: "Add AI usage", hint: "usage:write. Posts AI usage entries. Reads nothing." },
  { scope: "reports:read", label: "Read time and retainers", hint: "reports:read. Entries, hours, retainers, clients, projects and people, without rates, fees or emails." },
  { scope: "rates:read", label: "Include billable rates and fees", hint: "rates:read. Adds billable rates and amounts and retainer fees. Never cost or margin." },
  { scope: "people:read", label: "Include emails", hint: "people:read. Adds people's email addresses." },
];

function when(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function ApiTokensScreen({ slug, tokens }: { slug: string; tokens: ApiTokenRow[] }) {
  const router = useRouter();
  const toast = useToast();
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["usage:write"]);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; token: string; reads: boolean; writes: boolean } | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenRow | null>(null);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const endpoint = `${origin}/api/w/${slug}/usage`;
  const readsNeeded = scopes.some((s) => s === "rates:read" || s === "people:read") && !scopes.includes("reports:read");

  function toggle(scope: string, on: boolean) {
    setScopes((list) => (on ? [...list, scope] : list.filter((s) => s !== scope)));
  }

  function create() {
    run(() => createApiToken(slug, name, scopes), {
      onError: setError,
      onOk: (r) => {
        setError(null);
        setCreated({ name: name.trim(), token: r.token, reads: scopes.includes("reports:read"), writes: scopes.includes("usage:write") });
        setName("");
        router.refresh();
      },
    });
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.show({ message: `${what} copied.` });
    } catch {
      toast.show({ message: "Copying was refused. Select the text and copy it.", tone: "error" });
    }
  }

  const curl = !created
    ? ""
    : created.writes
      ? `curl -X POST ${endpoint} \\\n  -H "Authorization: Bearer ${created.token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"client":"Example Client","project":"Retainer","task":"Content writing","model":"claude-sonnet-5.5","input_tokens":12000,"output_tokens":800,"external_id":"run-1"}'`
      : `curl "${origin}/api/w/${slug}/v1/hours?from=2026-11-01&to=2026-11-30&group=client" \\\n  -H "Authorization: Bearer ${created.token}"`;

  return (
    <div className={manage.page}>
      <Link href={`/w/${slug}/settings`} className={manage.back}>
        <IconBack />
        Settings
      </Link>
      <div className={manage.head}>
        <div className={manage.titleBlock}>
          <h1 className={manage.title}>API tokens</h1>
          <p className={manage.subtitle}>
            Agents and scripts post AI usage entries to /api/w/{slug}/usage and read time, hours and retainers from /api/w/{slug}/v1 with a token. A token stops working when it is revoked or when the person who created it is no longer an owner or admin.
          </p>
        </div>
      </div>
      <div className={manage.sections}>
        <Section title="New token" note="The token is shown once. Only a fingerprint of it is stored.">
          <div className={styles.form}>
            <Field label="Name" hint="What uses it, such as Report agent.">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
            </Field>
            <fieldset className={styles.scopes}>
              <legend className={styles.scopesLegend}>Scopes</legend>
              {SCOPES.map((s) => (
                <Check key={s.scope} label={s.label} hint={s.hint} checked={scopes.includes(s.scope)} onChange={(on) => toggle(s.scope, on)} />
              ))}
            </fieldset>
            {readsNeeded ? <p className={manage.note}>Rates and emails are added to reads: choose Read time and retainers too.</p> : null}
            <div>
              <Button variant="primary" onClick={create} loading={pending} disabled={!name.trim() || scopes.length === 0 || readsNeeded}>
                Create token
              </Button>
            </div>
          </div>
          <FormError error={error} />
        </Section>
        <Section title="Tokens" note="No scope reads cost, margin or cost rates.">
          {tokens.length === 0 ? (
            <p className={manage.note}>No tokens yet.</p>
          ) : (
            <div className={styles.tableScroll}>
              <table className={styles.plainTable}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Scopes</th>
                    <th>Created by</th>
                    <th>Created</th>
                    <th>Last used</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((t) => (
                    <tr key={t.id} className={t.revokedAt ? styles.revoked : undefined}>
                      <td>
                        <div className={styles.cellText}>{t.name}</div>
                        <div className={`${styles.small} ${styles.secondary}`}>
                          Ends in {t.hint}
                          {t.revokedAt ? `, revoked ${when(t.revokedAt)}` : ""}
                        </div>
                      </td>
                      <td className={styles.small}>{t.scopes.join(", ")}</td>
                      <td>{t.createdByName ?? ""}</td>
                      <td className={styles.figure}>{when(t.createdAt)}</td>
                      <td className={styles.figure}>{when(t.lastUsedAt)}</td>
                      <td style={{ width: 40 }}>
                        {t.revokedAt ? null : <IconButton label={`Revoke ${t.name}`} icon={<IconDelete />} size="sm" onClick={() => setRevoking(t)} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </div>

      {created ? (
        <Dialog
          open
          onClose={() => setCreated(null)}
          title={`Token for ${created.name}`}
          description="Copy it now. It is not shown again."
          width="lg"
          footer={
            <Button variant="primary" onClick={() => setCreated(null)}>
              Done
            </Button>
          }
        >
          <div className={styles.form}>
            <div className={styles.secret}>
              <div className={styles.secretValue}>{created.token}</div>
              <IconButton label="Copy token" icon={<IconCopy />} onClick={() => copy(created.token, "Token")} />
            </div>
            <div className={styles.secret}>
              <pre className={styles.code}>{curl}</pre>
              <IconButton label="Copy the curl command" icon={<IconCopy />} onClick={() => copy(curl, "Command")} />
            </div>
          </div>
        </Dialog>
      ) : null}

      {revoking ? (
        <Dialog
          open
          onClose={() => setRevoking(null)}
          title={`Revoke ${revoking.name}?`}
          description="Requests with this token are refused from now on. A revoked token cannot be restored."
          width="sm"
          footer={
            <>
              <Button variant="quiet" onClick={() => setRevoking(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={pending}
                onClick={() =>
                  run(() => revokeApiToken(slug, revoking.id), {
                    success: `${revoking.name} revoked.`,
                    onOk: () => {
                      setRevoking(null);
                      router.refresh();
                    },
                  })
                }
              >
                Revoke token
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}
