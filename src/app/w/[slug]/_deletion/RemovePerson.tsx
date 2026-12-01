"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState } from "react";
import { memberRemovalSummary, removeMember } from "@/server/deletion/actions";
import type { RemovalSummary } from "@/server/deletion/types";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import { FormError, useRun } from "../_manage/shared";
import { count, hoursText, monthText } from "./format";
import styles from "./deletion.module.css";

type Props = {
  slug: string;
  workspaceName: string;
  memberId: string;
  /** The caller's role: only an owner may delete a person's time. */
  callerRole: "owner" | "admin" | "manager" | "member";
  onClose: () => void;
};

/**
 * "Remove person" from Team, and "Leave workspace" from the account menu (memberId is the caller's
 * own). Two choices: keep their time (anonymized) or, for an owner, delete it too.
 */
export function RemovePersonDialog({ slug, workspaceName, memberId, callerRole, onClose }: Props) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [s, setS] = useState<RemovalSummary | null>(null);
  const [mode, setMode] = useState<"keep" | "delete">("keep");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    memberRemovalSummary(slug, memberId).then((r) => {
      if (!live) return;
      if (r.ok) setS(r.summary);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [slug, memberId]);

  const self = s?.self ?? false;
  const title = !s ? "Remove person" : self ? `Leave ${workspaceName}` : `Remove ${s.name}`;
  const canDelete = callerRole === "owner";
  const closed = s?.closed_months ?? [];
  const blocked = Boolean(s && (s.last_owner || s.pending));
  const squish = (v: string) => v.trim().replace(/\s+/g, " ");
  const ready = Boolean(s) && !blocked && (mode === "keep" || (closed.length === 0 && squish(typed) === squish(s?.name ?? "")));
  const they = self ? "your" : "their";
  const entries = s ? `${count(s.entries, "entry", "entries")} (${hoursText(s.minutes)})` : "";

  return (
    <Dialog
      open
      onClose={onClose}
      width="md"
      title={title}
      description={
        blocked
          ? undefined
          : self
            ? `You lose access to ${workspaceName}. To come back, an owner or admin invites you again.`
            : "They lose access to the workspace at once. This cannot be undone."
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {blocked ? "Close" : "Cancel"}
          </Button>
          {blocked ? null : (
            <Button
              variant="danger"
              loading={pending}
              disabled={!ready}
              onClick={() => {
                setError(null);
                run(() => removeMember(slug, memberId, mode, mode === "delete" ? typed : undefined), {
                  success: self ? undefined : mode === "keep" ? "Person removed. Their entries stay." : "Person and their entries deleted.",
                  onOk: (r) => {
                    if ("self" in r && r.self) router.push("/sign-in");
                    else onClose();
                  },
                  onError: setError,
                });
              }}
            >
              {self ? (mode === "keep" ? "Leave workspace" : "Leave and delete my time") : mode === "keep" ? "Remove person" : "Remove and delete time"}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.block}>
        {!s ? (
          error ? null : <p className={styles.text}>Counting entries…</p>
        ) : s.pending ? (
          <p className={styles.textStrong}>This workspace is scheduled for deletion and is read-only. Nobody can be removed until an owner cancels the deletion.</p>
        ) : s.last_owner ? (
          <div className={styles.block}>
            <p className={styles.textStrong}>Make someone else an owner first.</p>
            <p className={styles.text}>
              {self ? "You are" : `${s.name} is`} the workspace&apos;s only owner who can sign in. A workspace keeps at least one.
              {callerRole === "owner" ? " To delete the whole workspace instead, use Settings." : ""}
            </p>
            <div className={styles.inlineLinks}>
              <Link className={styles.link} href={`/w/${slug}/team`} onClick={onClose}>
                Team
              </Link>
              {callerRole === "owner" ? (
                <Link className={styles.link} href={`/w/${slug}/settings`} onClick={onClose}>
                  Settings
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            <fieldset className={styles.choices}>
              <legend className={styles.heading} style={{ marginBottom: "var(--space-3)" }}>
                {self ? "Your time entries" : `${s.name}'s time entries`}: {entries}
              </legend>
              <label className={styles.choice}>
                <input type="radio" name="mode" checked={mode === "keep"} onChange={() => setMode("keep")} />
                <span className={styles.choiceTitle}>{self ? "Leave and keep my time" : "Remove and keep their time"}</span>
                <span className={styles.choiceText}>
                  The entries stay under &quot;Removed person&quot;, so client hours and reports stay correct. {self ? "Your" : "Their"} name, email
                  address, photo, rates, preferences, timer and calendar connection are deleted.
                </span>
              </label>
              {canDelete ? (
                <label className={styles.choice}>
                  <input type="radio" name="mode" checked={mode === "delete"} disabled={closed.length > 0} onChange={() => setMode("delete")} />
                  <span className={styles.choiceTitle}>{self ? "Leave and delete my time" : "Remove and delete their time"}</span>
                  <span className={styles.choiceText}>
                    {closed.length > 0
                      ? `Not available: ${count(closed.length, "closed month holds", "closed months hold")} ${they} entries (${closed.map(monthText).join(", ")}). Reopen ${closed.length === 1 ? "it" : "them"} in Settings first.`
                      : `Also deletes the ${entries} and their billable and cost amounts. Client and retainer reports for past months change.`}
                  </span>
                </label>
              ) : null}
            </fieldset>
            {mode === "delete" ? (
              <Field label={`Type ${s.name} to confirm`}>
                <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
              </Field>
            ) : null}
          </>
        )}
        <FormError error={error} />
      </div>
    </Dialog>
  );
}
