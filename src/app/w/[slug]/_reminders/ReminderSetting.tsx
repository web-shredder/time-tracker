"use client";

import { useState, useTransition } from "react";
import { setOwnReminder } from "@/server/reminders/actions";
import { IconCheck } from "@/ui/icons";
import { useToast } from "@/ui/Toast";
import styles from "../timer/window/TimerWindowHost.module.css";

/** The account menu's "Timesheet reminder" switch: the person's own weekly reminder email. */
export function ReminderSetting({ slug, className, initialOn, when }: { slug: string; className: string; initialOn: boolean; when: string }) {
  const [on, setOn] = useState(initialOn);
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      aria-busy={pending || undefined}
      className={`${className} ${styles.setting}`}
      onClick={() => {
        const next = !on;
        setOn(next);
        start(async () => {
          const r = await setOwnReminder(slug, next).catch(() => ({ ok: false as const, error: "Could not reach the server. Try again." }));
          if (!r.ok) {
            setOn(!next);
            toast.show({ message: r.error, tone: "error" });
          }
        });
      }}
    >
      <span className={styles.settingCheck} aria-hidden="true">
        {on ? <IconCheck size={12} strokeWidth={2.5} /> : null}
      </span>
      <span className={styles.settingLabel}>Timesheet reminder, {when}</span>
    </button>
  );
}
