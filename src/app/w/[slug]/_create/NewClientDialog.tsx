"use client";

// New client from anywhere: a name and an optional website, whose icon becomes the logo.
// "Create and add a project" saves the client and opens New project with it chosen.

import { useState } from "react";
import { createClient, setClientWebsite } from "@/server/clients";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";
import type { CreatedClient } from "./CreateProvider";
import styles from "./create.module.css";

export function NewClientDialog({
  slug,
  initialName,
  onClose,
  onCreated,
}: {
  slug: string;
  initialName: string;
  onClose: () => void;
  onCreated: (client: CreatedClient, addProject: boolean) => void;
}) {
  const [name, setName] = useState(initialName);
  const [website, setWebsite] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"client" | "project" | null>(null);

  async function save(addProject: boolean) {
    setError(null);
    setPending(addProject ? "project" : "client");
    try {
      const r = await createClient(slug, name);
      if (!r.ok) return setError(r.error);
      if (website.trim()) {
        const w = await setClientWebsite(slug, r.id, website.trim());
        // The client exists either way; a website that cannot be read is reported, not undone.
        if (!w.ok) {
          setError(`${name.trim()} was created. The website was not saved: ${w.error}`);
          onCreated({ id: r.id, name: name.trim() }, false);
          return;
        }
      }
      onCreated({ id: r.id, name: name.trim().replace(/\s+/g, " ") }, addProject);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setPending(null);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="New client"
      width="sm"
      footer={
        <div className={styles.footer}>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.footerButtons}>
            <Button variant="secondary" loading={pending === "project"} disabled={pending !== null} onClick={() => void save(true)}>
              Create and add a project
            </Button>
            <Button variant="primary" type="submit" form="new-client-form" loading={pending === "client"} disabled={pending !== null}>
              Create client
            </Button>
          </div>
        </div>
      }
    >
      <form
        id="new-client-form"
        className={styles.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <Field label="Client name">
          <Input value={name} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
        </Field>
        <Field label="Website" hint="Optional. Its icon becomes the logo.">
          <Input value={website} placeholder="example.com" inputMode="url" autoComplete="off" spellCheck={false} onChange={(e) => setWebsite(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}
