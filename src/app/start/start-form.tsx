"use client";

import { useActionState, useState } from "react";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import styles from "../sign-in/entry.module.css";
import { createWorkspace, type CreateWorkspaceState } from "./actions";
import { suggestSlug } from "./slug";

const initial: CreateWorkspaceState = { error: null, name: "", slug: "" };

export function StartForm() {
  const [state, action, pending] = useActionState(createWorkspace, initial);
  const [name, setName] = useState(state.name);
  const [slug, setSlug] = useState(state.slug);
  const [slugEdited, setSlugEdited] = useState(false);

  return (
    <form action={action} className={styles.form}>
      <Field label="Workspace name">
        <Input
          name="name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(suggestSlug(e.target.value));
          }}
        />
      </Field>
      <Field label="Web address" hint="3 to 40 lowercase letters, digits or hyphens">
        <Input
          name="slug"
          required
          minLength={3}
          maxLength={40}
          pattern="[a-z0-9\-]{3,40}"
          title="3 to 40 lowercase letters, digits or hyphens"
          value={slug}
          onChange={(e) => {
            setSlugEdited(true);
            setSlug(e.target.value.toLowerCase());
          }}
        />
      </Field>
      <Button type="submit" variant="primary" className={styles.wide} loading={pending}>
        {pending ? "Creating…" : "Create workspace"}
      </Button>
      {state.error ? (
        <p role="alert" className={styles.error}>
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
