"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./Popover.module.css";

export type PopoverProps = {
  open: boolean;
  onClose: () => void;
  /** The control that opens the popover; it stays outside the panel. */
  anchor: ReactNode;
  /** Accessible name of the panel. */
  label: string;
  align?: "start" | "center" | "end";
  /** "sheet" pins the panel above the phone bottom bar instead of under the anchor. */
  placement?: "below" | "sheet";
  className?: string;
  /** Fill the parent's free space, for an item in a row of equal items such as the phone bottom bar. */
  stretch?: boolean;
  /**
   * Render the panel in document.body at a fixed position, so a scrolling or clipping ancestor
   * (a table card) cannot cut it off. It opens below the anchor, or above when there is no room
   * below, and stays inside the viewport.
   */
  portal?: boolean;
  children: ReactNode;
};

/**
 * A glass panel under its anchor (or above the phone bottom bar). Closes on Escape and on a
 * pointer down outside both the anchor and the panel; focus moves into the panel when it opens
 * and back to the anchor on Escape.
 */
export function Popover({
  open,
  onClose,
  anchor,
  label,
  align = "end",
  placement = "below",
  className,
  stretch,
  portal = false,
  children,
}: PopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    // A field takes focus; otherwise the panel itself does, so no button shows a focus ring
    // after a pointer opened it, and Tab moves into the panel next.
    const first = panel?.querySelector<HTMLElement>("[data-autofocus], input:not([type=hidden]):not([hidden])");
    (first ?? panel)?.focus();
    function onPointer(e: PointerEvent) {
      const target = e.target as Node;
      if (rootRef.current?.contains(target)) return;
      // A Combobox list or a tooltip portaled elsewhere still counts as inside when it is in the panel.
      if (panel?.contains(target)) return;
      closeRef.current();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      closeRef.current();
      rootRef.current?.querySelector<HTMLElement>("[data-popover-anchor] button, [data-popover-anchor] a")?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const [fixed, setFixed] = useState<{ style: CSSProperties; side: "below" | "above" } | null>(null);
  useLayoutEffect(() => {
    if (!open || !portal) return;
    function place() {
      const anchorEl = rootRef.current?.querySelector<HTMLElement>("[data-popover-anchor]");
      const panel = panelRef.current;
      if (!anchorEl || !panel) return;
      const a = anchorEl.getBoundingClientRect();
      const gap = 8;
      const margin = 8;
      const h = panel.offsetHeight;
      const w = panel.offsetWidth;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const roomBelow = vh - a.bottom - gap - margin;
      const roomAbove = a.top - gap - margin;
      const side = h <= roomBelow || roomBelow >= roomAbove ? "below" : "above";
      const top = side === "below" ? a.bottom + gap : Math.max(margin, a.top - gap - h);
      let left = align === "start" ? a.left : align === "center" ? a.left + a.width / 2 - w / 2 : a.right - w;
      left = Math.min(Math.max(margin, left), vw - w - margin);
      setFixed({ style: { position: "fixed", top, left, right: "auto", translate: "none" }, side });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, portal, align]);

  const panel = open ? (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className={`${styles.panel} glass-menu ${className ?? ""}`}
      data-align={align}
      data-placement={placement}
      data-portal={portal ? "" : undefined}
      data-side={portal ? (fixed?.side ?? "below") : undefined}
      // Measured before it shows: hidden until placed.
      style={portal ? (fixed?.style ?? { position: "fixed", top: 0, left: 0, right: "auto", translate: "none", visibility: "hidden" }) : undefined}
    >
      {children}
    </div>
  ) : null;

  return (
    <div className={styles.root} ref={rootRef} data-stretch={stretch ? "" : undefined}>
      <div data-popover-anchor="" className={styles.anchor}>
        {anchor}
      </div>
      {portal && panel ? createPortal(panel, document.body) : panel}
    </div>
  );
}
