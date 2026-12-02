"use client";

import Link from "next/link";
import { useState } from "react";
import { addCreator, createWorkspaceFor, removeCreator, setCreationMode, setPublicDemo } from "@/server/install/actions";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { IconButton } from "@/ui/IconButton";
import { Switch } from "@/ui/Switch";
import { IconBack, IconClose, IconCopy } from "@/ui/icons";
import { ToastProvider, useToast } from "@/ui/Toast";
import { FormError, useRun } from "../w/[slug]/_manage/shared";
import { suggestSlug } from "../start/slug";
import { Brand } from "../sign-in/brand";
import styles from "./install.module.css";

export type InstallWorkspace = {
  id: string;
  name: string;
  createdAt: string;
  people: number;
  entries: number;
  deletionDueAt: string | null;
  /** Open to anyone at /demo, read-only (migration 0057). */
  publicDemo: boolean;
};

/** Invitation emails sent by one workspace on one day (UTC), counts only. */
export type InstallInvitationDay = { workspaceId: string; workspaceName: string; day: string; emails: number };

type Props = {
  email: string;
  home: string;
  mode: "open" | "invite";
  creators: string[];
  workspaces: InstallWorkspace[];
  invitationDays: InstallInvitationDay[];
  /** The installation's daily cap on invitation emails. */
  invitationLimit: number;
  /** The database has the public demo (migration 0057). */
  demoAvailable: boolean;
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function InstallScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

function Screen({ email, home, mode, creators, workspaces, invitationDays, invitationLimit, demoAvailable }: Props) {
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
            <p className={styles.note}>
              Counts only. Client names, rates and amounts are not shown here.
              {demoAvailable ? " Public demo: anyone can open that workspace at /demo without signing in, read-only. Only a workspace of sample data qualifies." : null}
            </p>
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
                    {demoAvailable ? <th scope="col">Public demo</th> : null}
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
                      {demoAvailable ? (
                        <td>
                          <PublicDemoSwitch workspace={w} />
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
        <section className={styles.section} aria-labelledby="invitation-emails">
          <div className={styles.sectionHead}>
            <h2 id="invitation-emails" className={styles.sectionTitle}>
              Invitation emails
            </h2>
            <p className={styles.note}>
              Sent per workspace per day (UTC), last 14 days. At most {invitationLimit.toLocaleString("en-US")} a day for the installation, 20 per
              workspace and 30 per inviting person.
            </p>
          </div>
          <div className={styles.sectionBody}>
            {invitationDays.length === 0 ? (
              <p className={styles.note}>No invitation emails in the last 14 days.</p>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th scope="col">Day</th>
                      <th scope="col">Workspace</th>
                      <th scope="col" className={styles.num}>
                        Emails
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {invitationDays.map((d) => (
                      <tr key={`${d.day}-${d.workspaceId}`}>
                        <td>{day(`${d.day}T12:00:00Z`)}</td>
                        <td>{d.workspaceName}</td>
                        <td className={styles.num}>{d.emails.toLocaleString("en-US")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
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

function PublicDemoSwitch({ workspace }: { workspace: InstallWorkspace }) {
  const { run, pending } = useRun();
  return (
    <Switch
      checked={workspace.publicDemo}
      disabled={pending}
      label={`${workspace.name} is the public demo`}
      text={workspace.publicDemo ? "On" : "Off"}
      onChange={(on) =>
        run(() => setPublicDemo(workspace.id, on), { success: on ? `${workspace.name} is the public demo.` : "The public demo is off." })
      }
    />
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
  // When no invitation email went out: the sign-in link to send the owner by hand.
  const [handOff, setHandOff] = useState<{ who: string; address: string; link: string | null; note: string } | null>(null);
  const toast = useToast();
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        const who = ownerName.trim();
        const address = ownerEmail.trim().toLowerCase();
        setHandOff(null);
        run(() => createWorkspaceFor({ name, slug, ownerEmail, ownerName }), {
          onOk: (r) => {
            const inv = r.invitation;
            if (inv.status === "sent") {
              toast.show({ message: `Created ${name.trim()}. ${who} is its owner. Invitation sent to ${address}.` });
            } else {
              toast.show({ message: `Created ${name.trim()}. ${who} is its owner.` });
              setHandOff({
                who,
                address,
                link: inv.link,
                note: inv.status === "no_provider" ? "This app does not send email." : inv.status === "link_only" ? "" : inv.error,
              });
            }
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
      {handOff ? (
        <div className={styles.handOff} role="status">
          <p>
            {handOff.note} {handOff.link ? `Send ${handOff.who} this link.` : ""} They sign in with Google using {handOff.address}.
          </p>
          {handOff.link ? (
          <div className={styles.linkRow}>
            <Input value={handOff.link} readOnly aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} />
            <Button
              variant="secondary"
              icon={<IconCopy size={16} />}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(handOff.link ?? "");
                  toast.show({ message: "Invitation link copied." });
                } catch {
                  toast.show({ message: "Copying was refused. Select the link and copy it.", tone: "error" });
                }
              }}
            >
              Copy
            </Button>
          </div>
          ) : null}
        </div>
      ) : null}
      <div>
        <Button type="submit" variant="primary" loading={pending} disabled={!name.trim() || !slug.trim() || !ownerEmail.trim() || !ownerName.trim()}>
          Create workspace
        </Button>
      </div>
    </form>
  );
}
