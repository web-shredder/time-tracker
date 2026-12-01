"use client";

import Link from "next/link";
import { useState } from "react";
import { addCreator, createWorkspaceFor, removeCreator, setCreationMode } from "@/server/install/actions";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { IconBack, IconClose } from "@/ui/icons";
import { ToastProvider } from "@/ui/Toast";
import { FormError, useRun } from "../w/[slug]/_manage/shared";
import { suggestSlug } from "../start/slug";
import { Brand } from "../sign-in/brand";
import styles from "./install.module.css";

export type InstallWorkspace = { id: string; name: string; createdAt: string; people: number; entries: number; deletionDueAt: string | null };

type Props = { email: string; home: string; mode: "open" | "invite"; creators: string[]; workspaces: InstallWorkspace[] };

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function InstallScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

function Screen({ email, home, mode, creators, workspaces }: Props) {
  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <Brand />
        <Link href={home} className={styles.back}>
          <IconBack size={16} />
          Back to your workspace
        </Link>
      </header>
      <main className={styles.main}>
        <div className={styles.head}>
          <h1 className={styles.title}>Installation</h1>
          <p className={styles.lede}>Settings for everyone who uses this installation. Signed in as {email}, an installation administrator.</p>
        </div>
        <section className={styles.section} aria-labelledby="creation">
          <div className={styles.sectionHead}>
            <h2 id="creation" className={styles.sectionTitle}>
              Workspace creation
            </h2>
            <p className={styles.note}>Who may create a new workspace from the start page. People invited to a workspace can always join it.</p>
          </div>
          <div className={styles.sectionBody}>
            <Mode mode={mode} />
            <Creators creators={creators} mode={mode} />
          </div>
        </section>
        <section className={styles.section} aria-labelledby="workspaces">
          <div className={styles.sectionHead}>
            <h2 id="workspaces" className={styles.sectionTitle}>
              Workspaces
            </h2>
            <p className={styles.note}>Counts only. Client names, rates and amounts are not shown here.</p>
          </div>
          <div className={styles.sectionBody}>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Workspace</th>
                    <th scope="col" className={styles.num}>
                      People
                    </th>
                    <th scope="col" className={styles.num}>
                      Entries
                    </th>
                    <th scope="col">Created</th>
                    <th scope="col">Deletion</th>
                  </tr>
                </thead>
                <tbody>
                  {workspaces.map((w) => (
                    <tr key={w.id}>
                      <td>{w.name}</td>
                      <td className={styles.num}>{w.people.toLocaleString("en-US")}</td>
                      <td className={styles.num}>{w.entries.toLocaleString("en-US")}</td>
                      <td>{day(w.createdAt)}</td>
                      <td>{w.deletionDueAt ? `Scheduled for ${day(w.deletionDueAt)}` : "Not scheduled"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
        <section className={styles.section} aria-labelledby="create">
          <div className={styles.sectionHead}>
            <h2 id="create" className={styles.sectionTitle}>
              Create workspace for someone
            </h2>
            <p className={styles.note}>The workspace starts with the standard task list. Its owner joins when they sign in with this address; you do not join it.</p>
          </div>
          <div className={styles.sectionBody}>
            <CreateFor />
          </div>
        </section>
      </main>
    </div>
  );
}

function Mode({ mode }: { mode: "open" | "invite" }) {
  const { run, pending } = useRun();
  const options: { value: "open" | "invite"; title: string; text: string }[] = [
    { value: "open", title: "Open", text: "Anyone who signs in can create a workspace." },
    { value: "invite", title: "By invitation", text: "Only the addresses listed below can create a workspace." },
  ];
  return (
    <fieldset className={styles.choices} disabled={pending}>
      <legend className={styles.label}>Who may create a workspace</legend>
      {options.map((o) => (
        <label key={o.value} className={styles.choice}>
          <input
            type="radio"
            name="mode"
            checked={mode === o.value}
            onChange={() => run(() => setCreationMode(o.value), { success: o.value === "open" ? "Anyone can create a workspace." : "Workspace creation is by invitation." })}
          />
          <span className={styles.choiceTitle}>{o.title}</span>
          <span className={styles.choiceText}>{o.text}</span>
        </label>
      ))}
    </fieldset>
  );
}

function Creators({ creators, mode }: { creators: string[]; mode: "open" | "invite" }) {
  const { run, pending } = useRun();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={styles.stack}>
      <h3 className={styles.label}>Allowed creators</h3>
      {mode === "open" ? <p className={styles.note}>Used while creation is by invitation.</p> : null}
      {creators.length ? (
        <ul className={styles.list}>
          {creators.map((c) => (
            <li key={c} className={styles.listRow}>
              <span>{c}</span>
              <IconButton
                size="sm"
                label={`Remove ${c}`}
                icon={<IconClose size={16} />}
                disabled={pending}
                onClick={() => run(() => removeCreator(c), { success: `Removed ${c}.` })}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>No addresses yet.</p>
      )}
      <form
        className={styles.addRow}
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          run(() => addCreator(email), { success: `${email.trim().toLowerCase()} can create a workspace.`, onOk: () => setEmail(""), onError: setError });
        }}
      >
        <Field label="Email address">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" autoComplete="off" />
        </Field>
        <Button type="submit" loading={pending} disabled={!email.trim()}>
          Add address
        </Button>
      </form>
      <FormError error={error} />
    </div>
  );
}

function CreateFor() {
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        run(() => createWorkspaceFor({ name, slug, ownerEmail, ownerName }), {
          success: `Created ${name.trim()}. ${ownerName.trim()} is its owner.`,
          onOk: () => {
            setName("");
            setSlug("");
            setSlugEdited(false);
            setOwnerEmail("");
            setOwnerName("");
          },
          onError: setError,
        });
      }}
    >
      <div className={styles.formRow}>
        <Field label="Workspace name">
          <Input
            value={name}
            maxLength={120}
            onChange={(e) => {
              setName(e.target.value);
              if (!slugEdited) setSlug(suggestSlug(e.target.value));
            }}
          />
        </Field>
        <Field label="Web address" hint="3 to 40 lowercase letters, digits or hyphens">
          <Input
            value={slug}
            maxLength={40}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(e.target.value.toLowerCase());
            }}
          />
        </Field>
      </div>
      <div className={styles.formRow}>
        <Field label="Owner's email address">
          <Input type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Owner's name">
          <Input value={ownerName} maxLength={120} onChange={(e) => setOwnerName(e.target.value)} autoComplete="off" />
        </Field>
      </div>
      <FormError error={error} />
      <div>
        <Button type="submit" variant="primary" loading={pending} disabled={!name.trim() || !slug.trim() || !ownerEmail.trim() || !ownerName.trim()}>
          Create workspace
        </Button>
      </div>
    </form>
  );
}
