"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { sizeFor } from "@/domain/timer-window";
import { setTimerWindowAuto } from "@/server/timer-window";
import { IconButton } from "@/ui/IconButton";
import { IconCheck } from "@/ui/icons";
import { useToast } from "@/ui/Toast";
import { useCreate } from "../../_create/CreateProvider";
import { useTimer } from "../Timer";
import { currentPip, mirrorDocument, openPip, openPopup, tryResize, windowSupport, type WindowSupport } from "./pip";
import { newProjectChannel, TimerWindow, type NewProjectMessage } from "./TimerWindow";
import styles from "./TimerWindowHost.module.css";

type HostApi = {
  support: WindowSupport;
  /** True while this tab's Picture-in-Picture timer window is open. */
  open: boolean;
  /** Opens the window, or closes the Picture-in-Picture window when it is open. Call from a click. */
  toggle: () => void;
  /** "Open the timer window when a timer starts". */
  auto: boolean;
  setAuto: (on: boolean) => void;
};

const HostContext = createContext<HostApi | null>(null);

const noSubscribe = () => () => {};

/**
 * Owns the timer window for one workspace tab. In Chrome and Edge the window is a Document
 * Picture-in-Picture window whose contents render here through a portal, so they share this tab's
 * timer state and server actions. Elsewhere the button opens /timer-window/[slug] in a small window.
 */
export function TimerWindowProvider({
  slug,
  timezone,
  initialAuto,
  children,
}: {
  slug: string;
  timezone: string;
  initialAuto: boolean;
  children: ReactNode;
}) {
  const timerApi = useTimer();
  const toast = useToast();
  const support = useSyncExternalStore(noSubscribe, windowSupport, () => "none" as WindowSupport);
  const [pip, setPip] = useState<Window | null>(null);
  const [auto, setAutoState] = useState(initialAuto);
  const opening = useRef(false);

  const initialSize = useCallback(
    () => sizeFor({ kind: "compact" }, { running: Boolean(timerApi?.timer), pairs: 3, notice: false }),
    [timerApi?.timer],
  );

  const show = useCallback(async () => {
    if (support === "popup") {
      openPopup(slug, initialSize());
      return;
    }
    if (support !== "pip" || opening.current) return;
    opening.current = true;
    try {
      const win = await openPip(initialSize());
      const stop = mirrorDocument(win, "Timer");
      win.document.body.classList.add(styles.body);
      win.addEventListener(
        "pagehide",
        () => {
          stop();
          setPip(null);
        },
        { once: true },
      );
      setPip(win);
    } finally {
      opening.current = false;
    }
  }, [support, slug, initialSize]);

  const toggle = useCallback(() => {
    const open = pip ?? currentPip();
    if (open) {
      open.close();
      return;
    }
    show().catch(() => {
      toast.show({ message: "The timer window could not open. Try again.", tone: "error" });
    });
  }, [pip, show, toast]);

  // Opens the window when a timer starts from a click in this tab. The browser needs a recent
  // user gesture; without one (a start in another tab, the assistant) it refuses, silently.
  const running = Boolean(timerApi?.timer);
  const wasRunning = useRef(running);
  useEffect(() => {
    const started = running && !wasRunning.current;
    wasRunning.current = running;
    if (!started || !auto || pip || support === "none") return;
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (activation && !activation.isActive) return;
    if (support === "popup") return; // A popup opened outside the click would be blocked.
    show().catch(() => {});
  }, [running, auto, pip, support, show]);

  // Closing the tab's last workspace screen closes the window with it (the browser also does).
  useEffect(() => () => pip?.close(), [pip]);

  const setAuto = useCallback(
    (on: boolean) => {
      setAutoState(on);
      void setTimerWindowAuto(slug, on).then((res) => {
        if (!res.ok) {
          setAutoState(!on);
          toast.show({ message: res.error, tone: "error" });
        }
      });
    },
    [slug, toast],
  );

  // The standalone timer window asks this tab to open New project, and hears back when it is created.
  const create = useCreate();
  useEffect(() => {
    if (!create?.canCreate || typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(newProjectChannel(slug));
    bc.onmessage = (e: MessageEvent<NewProjectMessage>) => {
      if (e.data?.type !== "new-project") return;
      window.focus();
      create.openProject({
        onCreated: (project) => bc.postMessage({ type: "project-created", project } satisfies NewProjectMessage),
      });
    };
    return () => bc.close();
  }, [create, slug]);

  const onSize = useCallback((size: { width: number; height: number }) => tryResize(pip, size), [pip]);

  const api = useMemo<HostApi>(() => ({ support, open: Boolean(pip), toggle, auto, setAuto }), [support, pip, toggle, auto, setAuto]);

  return (
    <HostContext.Provider value={api}>
      {children}
      {pip ? createPortal(<TimerWindow slug={slug} timezone={timezone} mode="pip" onSize={onSize} />, pip.document.body) : null}
    </HostContext.Provider>
  );
}

/** The pop-out icon button beside the timer in the top bar. Hidden on phones and outside a workspace tab. */
export function TimerWindowButton() {
  const host = useContext(HostContext);
  if (!host || host.support === "none") return null;
  const label = host.open ? "Close timer window" : "Open timer window";
  return (
    <span className={styles.button}>
      <IconButton
        className={styles.round}
        label={label}
        tooltipSide="bottom"
        icon={<PopOutIcon />}
        aria-pressed={host.open}
        data-active={host.open ? "" : undefined}
        onClick={host.toggle}
      />
    </span>
  );
}

/** The account menu item for the person's setting. */
export function TimerWindowSetting({ className }: { className: string }) {
  const host = useContext(HostContext);
  if (!host || host.support === "none") return null;
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={host.auto}
      className={`${className} ${styles.setting}`}
      onClick={() => host.setAuto(!host.auto)}
    >
      <span className={styles.settingCheck} aria-hidden="true">
        {host.auto ? <IconCheck size={12} strokeWidth={2.5} /> : null}
      </span>
      <span className={styles.settingLabel}>Open the timer window when a timer starts</span>
    </button>
  );
}

/** A window with a smaller window in its corner: Lucide picture-in-picture-2, at the app's stroke. */
function PopOutIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4" />
      <rect width="10" height="7" x="12" y="13" rx="2" />
    </svg>
  );
}
