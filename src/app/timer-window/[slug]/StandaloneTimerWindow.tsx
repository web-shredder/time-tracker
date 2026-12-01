"use client";

import { useCallback } from "react";
import { tryResize } from "../../w/[slug]/timer/window/pip";
import { TimerWindow } from "../../w/[slug]/timer/window/TimerWindow";

/** The timer window in its own small browser window. It resizes itself to each view where the browser allows. */
export function StandaloneTimerWindow({ slug, timezone, canCreateProjects }: { slug: string; timezone: string; canCreateProjects: boolean }) {
  const onSize = useCallback((size: { width: number; height: number }) => {
    // Only a window this page's tab opened may resize itself; a normal tab is left alone.
    if (window.opener) tryResize(window, size);
  }, []);
  return <TimerWindow slug={slug} timezone={timezone} mode="popup" onSize={onSize} canCreateProjects={canCreateProjects} />;
}
