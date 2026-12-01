"use client";

import { useSyncExternalStore } from "react";
import { Shell, type ShellProps } from "@/ui/Shell";
import { IconButton } from "@/ui/IconButton";
import { IconAssistant } from "@/ui/icons";
import { AssistantPanel } from "./assistant/AssistantPanel";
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
  ...props
}: Omit<ShellProps, "timer" | "timerBottom" | "topEndExtra" | "accountItems" | "aside" | "asideOpen" | "beforeSignOut"> & {
  inbox: Inbox;
  /** The workspace time zone, for editing an entry in the timer window. */
  timezone: string;
  /** The person's "Open the timer window when a timer starts" setting. */
  timerWindowAuto: boolean;
}) {
  const a = useAssistant();
  return (
    // CreateProvider is outside the timer window so the window's New project item can open the
    // dialog in this tab.
    <CreateProvider slug={props.workspace.slug} role={props.role}>
    <TimerWindowProvider slug={props.workspace.slug} timezone={timezone} initialAuto={timerWindowAuto}>
    <CommandMenuProvider slug={props.workspace.slug} role={props.role} projects={a?.setup.projects ?? []}>
    <Shell
      {...props}
      accountItems={(className) => <TimerWindowSetting className={className} />}
      timer={<TopBarTimer />}
      timerBottom={(className) => <BottomBarTimer className={className} />}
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
    </CommandMenuProvider>
    </TimerWindowProvider>
    </CreateProvider>
  );
}
