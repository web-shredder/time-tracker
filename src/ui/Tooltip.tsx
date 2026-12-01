"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import styles from "./Tooltip.module.css";

export type TooltipProps = {
  /** The text. For an icon-only control it repeats the control's accessible name. */
  label: string;
  /** Extra text for the tooltip that the name does not say, such as a shortcut ("N"). */
  shortcut?: string;
  side?: "top" | "bottom";
  /**
   * Show only when the text is cut: the trigger, or the [data-truncate] element inside it, is
   * narrower than its content. For names in table cells.
   */
  ifTruncated?: boolean;
  /** Lets a sentence-long label wrap onto a second line. */
  wrap?: boolean;
  /** Hides the tooltip, such as while the control's own menu is open over it. */
  hidden?: boolean;
  /** One focusable element. */
  children: ReactElement;
};

const OPEN_DELAY = 350;

/**
 * A short label shown on pointer hover (after a short delay) and at once on keyboard focus.
 * Escape hides it. It does not take pointer events, so it never covers what it labels.
 */
export function Tooltip({ label, shortcut, side = "top", ifTruncated = false, wrap = false, hidden = false, children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{
    x: number;
    y: number;
    side: "top" | "bottom";
    host: HTMLElement;
    /** The trigger's top and bottom, for flipping a tooltip that does not fit. */
    top: number;
    bottom: number;
  } | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const timer = useRef<number | null>(null);

  const clear = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const show = useCallback((el: HTMLElement, delay: number) => {
    if (ifTruncated) {
      const text = el.matches("[data-truncate]") ? el : el.querySelector<HTMLElement>("[data-truncate]");
      if (!text || text.scrollWidth <= text.clientWidth + 1) return;
    }
    triggerRef.current = el;
    clear();
    if (delay === 0) setOpen(true);
    else timer.current = window.setTimeout(() => setOpen(true), delay);
  }, [ifTruncated]);

  const hide = useCallback(() => {
    clear();
    setOpen(false);
  }, []);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    // The trigger's own window and document: a Picture-in-Picture timer window renders this
    // component from the tab's React tree into its own document.
    const doc = triggerRef.current.ownerDocument;
    const view = doc.defaultView ?? window;
    const flip = side === "top" && r.top < 48 ? "bottom" : side === "bottom" && view.innerHeight - r.bottom < 48 ? "top" : side;
    // Inside a modal dialog the tooltip renders in the dialog, which sits in the top layer above the body.
    const host = triggerRef.current.closest("dialog") ?? doc.body;
    setPos({ x: r.left + r.width / 2, y: flip === "top" ? r.top : r.bottom, side: flip, host, top: r.top, bottom: r.bottom });
  }, [open, side]);

  // Keep the tooltip inside its window, which matters in the small timer window: shift it
  // sideways off an edge, and put it on the other side of the trigger when it does not fit.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!open || !pos || !tip) return;
    const view = tip.ownerDocument.defaultView ?? window;
    const t = tip.getBoundingClientRect();
    const margin = 8;
    const half = t.width / 2;
    const x = Math.min(Math.max(pos.x, margin + half), view.innerWidth - margin - half);
    let next: "top" | "bottom" = pos.side;
    if (pos.side === "bottom" && pos.bottom + 8 + t.height > view.innerHeight - 4 && pos.top - 8 - t.height >= 4) next = "top";
    else if (pos.side === "top" && pos.top - 8 - t.height < 4 && pos.bottom + 8 + t.height <= view.innerHeight - 4) next = "bottom";
    if (Math.abs(x - pos.x) > 0.5 || next !== pos.side) {
      setPos({ ...pos, x, side: next, y: next === "top" ? pos.top : pos.bottom });
    }
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    const view = triggerRef.current?.ownerDocument.defaultView ?? window;
    view.addEventListener("keydown", onKey);
    view.addEventListener("scroll", hide, true);
    return () => {
      view.removeEventListener("keydown", onKey);
      view.removeEventListener("scroll", hide, true);
    };
  }, [open, hide]);

  useEffect(() => clear, []);

  return (
    <span
      className={styles.anchor}
      data-tooltip-trigger=""
      onPointerEnter={(e: PointerEvent<HTMLElement>) => {
        const el = (e.currentTarget.firstElementChild as HTMLElement | null) ?? e.currentTarget;
        if (e.pointerType === "mouse") show(el, OPEN_DELAY);
      }}
      onPointerLeave={hide}
      onFocus={(e: FocusEvent<HTMLElement>) => {
        if (e.target.matches(":focus-visible")) show(e.target, 0);
      }}
      onBlur={hide}
    >
      {children}
      {open && pos && !hidden
        ? createPortal(
            <span
              ref={tipRef}
              id={id}
              role="tooltip"
              className={styles.tooltip}
              data-side={pos.side}
              data-wrap={ifTruncated || wrap ? "" : undefined}
              style={{ left: pos.x, top: pos.y }}
            >
              {label}
              {shortcut ? <kbd className={styles.kbd}>{shortcut}</kbd> : null}
            </span>,
            pos.host,
          )
        : null}
    </span>
  );
}
