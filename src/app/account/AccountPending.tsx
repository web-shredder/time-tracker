"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { cancelAccountDeletion, deleteAccountNow } from "@/server/deletion/actions";
import type { AccountWorkspace } from "@/server/deletion/types";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { ToastProvider } from "@/ui/Toast";
import { FormError, useRun } from "../w/[slug]/_manage/shared";
import { Reauth } from "../w/[slug]/_deletion/Reauth";
import { longDate } from "../w/[slug]/_deletion/format";
import entry from "../sign-in/entry.module.css";
import styles from "../w/[slug]/_deletion/deletion.module.css";

const PHRASE = "delete my account";

type Props = { email: string; dueAt: string; workspaces: AccountWorkspace[] };

export function AccountPending(props: Props) {
  return (
    <ToastProvider>
      <Pending {...props} />
    </ToastProvider>
  );
}

function Pending({ email, dueAt, workspaces }: Props) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [now, setNow] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const deleted = workspaces.filter((w) => w.action === "delete_workspace");
  const removed = workspaces.filter((w) => w.action !== "delete_workspace");

  return (
    <>
      <div className={entry.intro}>
        <h1 className={entry.title}>Your account is scheduled for deletion</h1>
        <p className={entry.lede}>
          The account {email} and its sign-in are deleted on {longDate(dueAt)}. Cancel to keep using it as before.
        </p>
      </div>
      <div className={entry.card}>
        <div className={styles.block}>
          {deleted.length ? (
            <p className={styles.text}>
              Deleted with the account, because you are their only person: {deleted.map((w) => w.name).join(", ")}.
            </p>
          ) : null}
          {removed.length ? (
            <p className={styles.text}>
              Removed from {removed.map((w) => w.name).join(", ")}, with your entries kept there under &quot;Removed person&quot;.
            </p>
          ) : null}
          <FormError error={error} />
          {!now ? (
            <div className={styles.actionsRow}>
              <Button
                variant="primary"
                loading={pending}
                onClick={() => {
                  setError(null);
                  run(() => cancelAccountDeletion(), { onOk: () => router.push("/sign-in"), onError: setError });
                }}
              >
                Cancel deletion
              </Button>
              <Button variant="dangerQuiet" disabled={pending} onClick={() => setNow(true)}>
                Delete now
              </Button>
            </div>
          ) : (
            <form
              className={styles.block}
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                run(() => deleteAccountNow(typed), {
                  onOk: () => router.push("/sign-in?account=deleted"),
                  onError: (m) => {
                    setError(m);
                    if (/^Sign in again/.test(m)) setReauth(true);
                  },
                });
              }}
            >
              <p className={styles.textStrong}>Deleted now, without waiting until {longDate(dueAt)}. This cannot be undone.</p>
              {reauth ? <Reauth next="/account" /> : null}
              <Field label={`Type ${PHRASE} to confirm`}>
                <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} autoFocus />
              </Field>
              <div className={styles.actionsRow}>
                <Button variant="quiet" onClick={() => setNow(false)}>
                  Back
                </Button>
                <Button type="submit" variant="danger" loading={pending} disabled={typed.trim().toLowerCase().replace(/\s+/g, " ") !== PHRASE}>
                  Delete account now
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
      <div className={entry.footer}>
        <span>Signed in as {email}</span>
        <form action="/auth/sign-out" method="post">
          <Button type="submit" variant="quiet" size="sm">
            Sign out
          </Button>
        </form>
      </div>
    </>
  );
}
