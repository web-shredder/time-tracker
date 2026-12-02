"use client";

import { useEffect, useRef } from "react";
import { isCrawler } from "@/lib/demo/crawler";
import { buttonClass } from "@/ui/Button";
import styles from "../sign-in/entry.module.css";

/** Where the form posts; the proxy answers it (src/proxy.ts DEMO_START_PATH). */
const START = "/demo/start";

/**
 * "Open the demo": a plain form that posts to /demo/start, so it works with JavaScript off. With
 * JavaScript on, it posts itself once the page loads, unless the browser looks like a crawler or
 * the person came back to this page with the back button (then they stay here and can choose).
 */
export function DemoStart() {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (entry?.type === "back_forward") return;
    if (isCrawler(navigator.userAgent)) return;
    form.current?.requestSubmit();
  }, []);
  return (
    <form ref={form} method="post" action={START} className={styles.actions}>
      <button type="submit" className={`${buttonClass("primary")} ${styles.wide}`}>
        Open the demo
      </button>
    </form>
  );
}
