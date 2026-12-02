"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { IconApiToken, IconDeleteAccount, IconDocs, IconInstallation, IconRemovePerson, IconSignIn } from "@/ui/icons";
import { RemovePersonDialog } from "./_deletion/RemovePerson";
import { DeleteAccountDialog } from "./_deletion/DeleteAccount";
import { GoogleMark } from "./time/calendar/GoogleMark";
import { Shell, type ShellProps } from "@/ui/Shell";
import { IconButton } from "@/ui/IconButton";
import { IconAssistant } from "@/ui/icons";
import { AssistantPanel } from "./assistant/AssistantPanel";
import { ReminderSetting } from "./_reminders/ReminderSetting";
import { useAssistant } from "./assistant/AssistantProvider";
import { clearAssistantStorage } from "./assistant/storage";
import { BottomBarTimer, TopBarTimer } from "./timer/Timer";
import { NoticesButton } from "./notices/NoticesButton";
import { TimerWindowProvider, TimerWindowSetting } from "./timer/window/TimerWindowHost";
import type { Inbox } from "@/server/notices/inbox";
import { CreateProvider } from "./_create/CreateProvider";
import { CommandButton, CommandMenuProvider } from "./_command/CommandMenu";

const noSubscribe = () => () => {};

function AssistantButton() {
  const a = useAssistant();
  // The shortcut as this platform writes it. The server's HTML says Ctrl J; a Mac shows ⌘J after hydration.
  const shortcut = useSyncExternalStore(
    noSubscribe,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘J" : "Ctrl J"),
    () => "Ctrl J",
  );
  if (!a) return null;
  return (
    <IconButton
      label={a.open ? "Close assistant" : "Open assistant"}
      icon={<IconAssistant />}
      shortcut={shortcut}
      tooltipSide="bottom"
      aria-expanded={a.open}
      data-active={a.open ? "" : undefined}
      onClick={a.toggle}
    />
  );
}

/** The app frame with the timer in the top bar and in the phone bottom bar, and the assistant. */
export function WorkspaceFrame({
  inbox,
  timezone,
  timerWindowAuto,
  reminder = null,
  calendarEnabled = false,
  memberId,
  installAdmin = false,
  demo = null,
  ...props
}: Omit<ShellProps, "timer" | "timerBottom" | "topEndExtra" | "accountItems" | "aside" | "asideOpen" | "beforeSignOut" | "hideSignOut"> & {
  inbox: Inbox;
  /** The workspace time zone, for editing an entry in the timer window. */
  timezone: string;
  /** The person's "Open the timer window when a timer starts" setting. */
  timerWindowAuto: boolean;
  /** The person's timesheet reminder switch, when the workspace sends reminders. */
  reminder?: { on: boolean; when: string } | null;
  /** Google Calendar is set up on this server: the account menu links to the person's calendar settings. */
  calendarEnabled?: boolean;
  /** The person's member id here, for "Leave workspace". */
  memberId: string;
  /** The person is an installation administrator: the account menu links to Installation. */
  installAdmin?: boolean;
  /** The public demo: the account menu has only Docs and Sign in (when the visitor is signed out). */
  demo?: { signedIn: boolean } | null;
}) {
  const a = useAssistant();
  const [dialog, setDialog] = useState<"leave" | "account" | null>(null);
  // Back from signing in again for an account deletion: reopen its dialog.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("confirm") !== "delete-account") return;
    url.searchParams.delete("confirm");
    window.history.replaceState(null, "", url);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opened once from the URL after a redirect
    setDialog("account");
  }, []);
  return (
    // CreateProvider is outside the timer window so the window's New project item can open the
    // dialog in this tab.
    <CreateProvider slug={props.workspace.slug} role={props.role}>
    <TimerWindowProvider slug={props.workspace.slug} timezone={timezone} initialAuto={timerWindowAuto}>
    <CommandMenuProvider slug={props.workspace.slug} role={props.role} projects={a?.setup.projects ?? []}>
    <Shell
      {...props}
      hideSignOut={demo !== null}
      accountItems={(className) =>
        demo ? (
          <>
            <a href="/docs" target="_blank" rel="noopener" role="menuitem" className={className}>
              <IconDocs size={16} />
              <span>Docs</span>
            </a>
            {demo.signedIn ? null : (
              <Link href="/sign-in" role="menuitem" className={className}>
                <IconSignIn size={16} />
                <span>Sign in</span>
              </Link>
            )}
          </>
        ) : (
        <>
          {calendarEnabled ? (
            <Link href={`/w/${props.workspace.slug}/calendar`} role="menuitem" className={className}>
              <GoogleMark size={16} />
              <span>Google Calendar</span>
            </Link>
          ) : null}
          <TimerWindowSetting className={className} />
          {reminder ? <ReminderSetting slug={props.workspace.slug} className={className} initialOn={reminder.on} when={reminder.when} /> : null}
          {/* Every role creates its own API tokens; members reach the page only from here. */}
          <Link href={`/w/${props.workspace.slug}/settings/api-tokens`} role="menuitem" className={className}>
            <IconApiToken size={16} />
            <span>API tokens</span>
          </Link>
          <a href="/docs" target="_blank" rel="noopener" role="menuitem" className={className}>
            <IconDocs size={16} />
            <span>Docs</span>
          </a>
          {installAdmin ? (
            <Link href="/install" role="menuitem" className={className}>
              <IconInstallation size={16} />
              <span>Installation</span>
            </Link>
          ) : null}
          <button type="button" role="menuitem" className={className} onClick={() => setDialog("leave")}>
            <IconRemovePerson size={16} />
            <span>Leave workspace</span>
          </button>
          <button type="button" role="menuitem" className={className} onClick={() => setDialog("account")}>
            <IconDeleteAccount size={16} />
            <span>Delete account</span>
          </button>
        </>
        )
      }
      // The public demo leaves the timer out: it only starts and stops timers.
      timer={demo ? undefined : <TopBarTimer />}
      timerBottom={demo ? undefined : (className) => <BottomBarTimer className={className} />}
      topEndExtra={
        <>
          <CommandButton />
          <NoticesButton slug={props.workspace.slug} inbox={inbox} />
          <AssistantButton />
        </>
      }
      aside={<AssistantPanel />}
      asideOpen={a?.open ?? false}
      beforeSignOut={clearAssistantStorage}
    />
    {dialog === "leave" ? (
      <RemovePersonDialog
        slug={props.workspace.slug}
        workspaceName={props.workspace.name}
        memberId={memberId}
        callerRole={props.role}
        onClose={() => setDialog(null)}
      />
    ) : null}
    {dialog === "account" ? (
      <DeleteAccountDialog returnTo={`/w/${props.workspace.slug}/time?confirm=delete-account`} onClose={() => setDialog(null)} />
    ) : null}
    </CommandMenuProvider>
    </TimerWindowProvider>
    </CreateProvider>
  );
}
