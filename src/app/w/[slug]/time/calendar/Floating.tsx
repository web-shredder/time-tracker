"use client";

import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./calendar.module.css";

/**
 * A glass panel placed beside a rectangle on the page (a calendar block or a list row), in
 * document.body so the calendar's scrolling cannot clip it. It opens to the right of the anchor,
 * else to the left, else below, and stays inside the viewport; on a phone it is a sheet at the
 * bottom. Escape and a pointer down outside close it, and focus returns to `returnFocus`.
 */
export function Floating({
  anchor,
  label,
  onClose,
  returnFocus,
  focus = "[data-autofocus]",
  children,
}: {
  /** The element to focus when the panel opens, as a selector inside it. */
  focus?: string;
  anchor: DOMRect;
  label: string;
  onClose: () => void;
  returnFocus?: HTMLElement | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  // Measured before it shows: hidden until the layout effect places it.
  const initial: CSSProperties = { visibility: "hidden", top: 0, left: 0 };

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const place = (top: number | null, left: number | null) => {
      panel.style.top = top === null ? "" : `${top}px`;
      panel.style.left = left === null ? "" : `${left}px`;
      panel.style.visibility = "";
    };
    // On a phone the panel is a sheet at the bottom (calendar.module.css).
    if (vw < 768) {
      place(null, null);
      return;
    }
    const gap = 8;
    const margin = 12;
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    let left: number;
    let top = Math.min(Math.max(margin, anchor.top), vh - h - margin);
    if (anchor.right + gap + w <= vw - margin) left = anchor.right + gap;
    else if (anchor.left - gap - w >= margin) left = anchor.left - gap - w;
    else {
      left = Math.min(Math.max(margin, anchor.left), vw - w - margin);
      top = anchor.bottom + gap + h <= vh - margin ? anchor.bottom + gap : Math.max(margin, anchor.top - gap - h);
    }
    place(top, left);
  }, [anchor]);

  useEffect(() => {
    const panel = ref.current;
    const first = panel?.querySelector<HTMLElement>(focus);
    (first ?? panel)?.focus();
    function onPointer(e: PointerEvent) {
      const target = e.target as Node;
      if (panel?.contains(target)) return;
      closeRef.current();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      closeRef.current();
      returnFocus?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [returnFocus, focus]);

  return createPortal(
    <div ref={ref} role="dialog" aria-label={label} tabIndex={-1} className={`${styles.floating} glass-menu`} style={initial}>
      {children}
    </div>,
    document.body,
  );
}
