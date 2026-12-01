"use client";

import { useActionState } from "react";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { signInWithPassword, type PasswordSignInState } from "./actions";
import styles from "./entry.module.css";

const initial: PasswordSignInState = { error: null };

/** Development-only form. The page renders it only when password sign-in is allowed. */
export function PasswordForm({ next }: { next: string | null }) {
  const [state, action, pending] = useActionState(signInWithPassword, initial);
  return (
    <form action={action} aria-label="Development sign-in" className={styles.section}>
      <p className={styles.sectionTitle}>Development sign-in</p>
      <input type="hidden" name="next" value={next ?? ""} />
      <Field label="Email">
        <Input name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password">
        <Input name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" variant="secondary" loading={pending}>
        {pending ? "Signing in…" : "Sign in with password"}
      </Button>
      {state.error ? (
        <p role="alert" className={styles.error}>
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
