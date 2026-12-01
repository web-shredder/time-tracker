"use client";

import { useCallback, useState, useTransition, type ReactNode } from "react";
import { useToast } from "@/ui/Toast";
import styles from "./manage.module.css";

export type ActionResult = { ok: true } | { ok: false; error: string };

/**
 * Runs a server action in a transition. On failure it shows the error as a toast unless the
 * caller handles it; on success it shows the success message, when given.
 */
export function useRun() {
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  const run = useCallback(
    <R extends ActionResult>(
      action: () => Promise<R>,
      opts: {
        success?: string;
        onOk?: (r: R & { ok: true }) => void;
        onError?: (error: string) => void;
        /** Runs inside the transition first, for an optimistic update. */
        optimistic?: () => void;
      } = {},
    ) => {
      startTransition(async () => {
        opts.optimistic?.();
        let result: R;
        try {
          result = await action();
        } catch {
          const error = "Could not reach the server. Try again.";
          if (opts.onError) opts.onError(error);
          else toast.show({ message: error, tone: "error" });
          return;
        }
        if (result.ok) {
          if (opts.success) toast.show({ message: opts.success });
          opts.onOk?.(result as R & { ok: true });
        } else if (opts.onError) {
          opts.onError(result.error);
        } else {
          toast.show({ message: result.error, tone: "error" });
        }
      });
    },
    [toast],
  );

  return { run, pending };
}

/** A dialog form's error line, shown above the buttons. */
export function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className={styles.formError} role="alert">
      {error}
    </p>
  );
}

export function Check({
  label,
  hint,
  checked,
  onChange,
  disabled,
  name,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
}) {
  return (
    <label className={styles.check}>
      <input type="checkbox" name={name} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className={styles.checkText}>
        <span>{label}</span>
        {hint ? <span className={styles.checkHint}>{hint}</span> : null}
      </span>
    </label>
  );
}

/** Dialog state for a dialog that edits one row at a time. */
export function useEditing<T>() {
  const [item, setItem] = useState<T | null>(null);
  const [open, setOpen] = useState(false);
  return {
    item,
    open,
    start: (value: T) => {
      setItem(value);
      setOpen(true);
    },
    close: () => setOpen(false),
  };
}

/** "2026-11-01" as "Nov 1, 2026". */
export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "2026-11-01" as "November 2026", or "Nov 2026" when short. */
export function formatMonth(date: string, short = false): string {
  return new Date(`${date.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: short ? "short" : "long",
    year: "numeric",
  });
}

export function rolloverText(months: number): string {
  return months === 0 ? "None" : `${months} ${months === 1 ? "month" : "months"}`;
}

export const TYPE_LABELS: Record<string, string> = {
  retainer: "Retainer",
  fixed_fee: "Fixed fee",
  hourly: "Hourly",
  internal: "Internal",
  time_off: "Time off",
};

export const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  manager: "Manager",
  member: "Member",
};
