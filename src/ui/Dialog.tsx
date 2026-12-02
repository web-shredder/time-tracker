"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconButton } from "./IconButton";
import { IconClose } from "./icons";
import styles from "./Dialog.module.css";

export type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  /** One sentence under the title. */
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: "sm" | "md" | "lg";
  /**
   * For a long form: the dialog scrolls inside the window and the footer stays pinned at its
   * bottom. Lists that open from fields near the end open upward when there is no room below.
   * A dialog without it switches to this layout by itself while it is taller than the window
   * allows at its usual position (a short window, or a form that grew).
   */
  scroll?: boolean;
};

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({ open, onClose, title, description, children, footer, width = "md", scroll = false }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const [tall, setTall] = useState(false);

  // The usual position is 12% of the window from the top; a panel that would pass the bottom edge
  // from there takes the scrolling layout instead, so its footer stays reachable.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || scroll || !panel) return;
    const measure = () => setTall(panel.offsetHeight + window.innerHeight * 0.12 + 32 > window.innerHeight);
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(panel);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [open, scroll]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      const first = dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog.querySelector<HTMLElement>(FOCUSABLE);
      first?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
    // A route the app router keeps alive while hidden (cacheComponents) cleans its effects up but
    // keeps its DOM; an open modal dialog there would leave the page the person moved to inert.
    // Closing on cleanup frees it, and the effect opens the dialog again if the route comes back.
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [open]);

  function onKeyDown(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.key !== "Tab" || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    <dialog
      ref={ref}
      className={`${styles.dialog} ${width === "sm" ? styles.sm : width === "lg" ? styles.lg : ""} ${scroll || tall ? styles.scroll : ""} glass-menu`}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      onKeyDown={onKeyDown}
    >
      {open ? (
        <div ref={panelRef} className={styles.panel}>
          <header className={styles.header}>
            <h2 id={titleId} className={styles.title}>
              {title}
            </h2>
            {description ? (
              <p id={descId} className={styles.description}>
                {description}
              </p>
            ) : null}
          </header>
          {children ? <div className={styles.body}>{children}</div> : null}
          {footer ? <footer className={styles.footer}>{footer}</footer> : null}
          {/* Last in the tab order, so the first field keeps the initial focus. */}
          <span className={styles.close}>
            <IconButton label="Close" icon={<IconClose />} size="sm" onClick={onClose} tooltipSide="bottom" />
          </span>
        </div>
      ) : null}
    </dialog>
  );
}
