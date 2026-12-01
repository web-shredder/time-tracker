"use client";

import { Button } from "@/ui/Button";
import styles from "./deletion.module.css";

/**
 * Shown when the person's sign-in is more than 15 minutes old: a deletion needs a fresh one. The
 * form ends this session and returns through sign-in to `next`.
 */
export function Reauth({ next }: { next: string }) {
  return (
    <form action="/auth/reauth" method="post" className={styles.reauth}>
      <input type="hidden" name="next" value={next} />
      <p>Your sign-in is more than 15 minutes old. Sign in again to confirm; you come back to this page.</p>
      <Button type="submit" size="sm">
        Sign in again
      </Button>
    </form>
  );
}
