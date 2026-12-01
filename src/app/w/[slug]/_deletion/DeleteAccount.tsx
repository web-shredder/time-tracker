"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState } from "react";
import { accountDeletionPlan, requestAccountDeletion } from "@/server/deletion/actions";
import type { AccountPlan, AccountWorkspace } from "@/server/deletion/types";
import { GRACE_DAYS } from "@/server/deletion/types";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { FormError, useRun } from "../_manage/shared";
import { Reauth } from "./Reauth";
import { count, hoursText } from "./format";
import styles from "./deletion.module.css";

const PHRASE = "delete my account";
const ROLE: Record<AccountWorkspace["role"], string> = { owner: "Owner", admin: "Admin", manager: "Manager", member: "Member" };

function outcome(w: AccountWorkspace): { text: string; blocked?: boolean } {
  const mine = `${count(w.entries, "entry", "entries")} (${hoursText(w.minutes)})`;
  if (w.action === "delete_workspace") {
    return { text: `You are its only active person, so the workspace and everything in it are deleted with your account, including your ${mine}.` };
  }
  if (w.action === "blocked") {
    return {
      blocked: true,
      text: `You are its only owner and ${count(w.others, "other person uses", "other people use")} it. Make someone else an owner, or delete the workspace, first.`,
    };
  }
  return {
    text: `You are removed. Your ${mine} stay as the workspace's business record, under "Removed person". Your name, email address, photo, rates and calendar connection are deleted.`,
  };
}

/** "Delete account" from the account menu. */
export function DeleteAccountDialog({ returnTo, onClose }: { returnTo: string; onClose: () => void }) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [plan, setPlan] = useState<AccountPlan | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);

  useEffect(() => {
    let live = true;
    accountDeletionPlan().then((r) => {
      if (!live) return;
      if (r.ok) {
        setPlan(r.plan);
        setReauth(!r.plan.recent_sign_in);
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, []);

  const blocked = plan?.workspaces.some((w) => w.action === "blocked") ?? false;
  const ready = Boolean(plan) && !blocked && !reauth && typed.trim().toLowerCase().replace(/\s+/g, " ") === PHRASE;

  return (
    <Dialog
      open
      onClose={onClose}
      width="md"
      scroll
      title="Delete account"
      description={`Deleting signs you out everywhere. Your sign-in and account are deleted after ${GRACE_DAYS} days; signing in again before then lets you cancel.`}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Keep account
          </Button>
          {blocked ? null : <Button
            variant="danger"
            loading={pending}
            disabled={!ready}
            onClick={() => {
              setError(null);
              run(() => requestAccountDeletion(typed), {
                onOk: () => router.push("/sign-in?account=scheduled"),
                onError: (e) => {
                  setError(e);
                  if (/^Sign in again/.test(e)) setReauth(true);
                },
              });
            }}
          >
            Delete account
          </Button>}
        </>
      }
    >
      <div className={styles.block}>
        {plan ? (
          plan.workspaces.length ? (
            <>
              <h3 className={styles.heading}>What happens in each workspace</h3>
              <ul className={styles.places}>
                {plan.workspaces.map((w) => {
                  const o = outcome(w);
                  return (
                    <li key={w.workspace_id} className={styles.place}>
                      <div className={styles.placeHead}>
                        <span className={styles.placeName}>{w.name}</span>
                        <span className={styles.placeRole}>{ROLE[w.role]}</span>
                      </div>
                      <p className={o.blocked ? styles.placeBlocked : styles.placeText}>{o.text}</p>
                      {o.blocked ? (
                        <div className={styles.inlineLinks}>
                          <Link className={styles.link} href={`/w/${w.slug}/team`} onClick={onClose}>
                            Make someone else an owner
                          </Link>
                          <Link className={styles.link} href={`/w/${w.slug}/settings`} onClick={onClose}>
                            Delete the workspace
                          </Link>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p className={styles.text}>You belong to no workspace. Only your sign-in is deleted.</p>
          )
        ) : error ? null : (
          <p className={styles.text}>Reading your workspaces…</p>
        )}
        {reauth && !blocked ? <Reauth next={returnTo} /> : null}
        {blocked ? (
          <p className={styles.textStrong}>Your account can be deleted once no workspace above needs you as its only owner.</p>
        ) : (
          <Field label={`Type ${PHRASE} to confirm`}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} disabled={reauth} />
          </Field>
        )}
        <FormError error={error} />
      </div>
    </Dialog>
  );
}
