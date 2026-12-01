"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { Tooltip } from "../Tooltip";
import styles from "./columns.module.css";

// One observer for every truncatable name on the page.
let observer: ResizeObserver | null = null;
const watched = new WeakMap<Element, () => void>();

function observe(el: HTMLElement, check: () => void) {
  if (typeof ResizeObserver === "undefined") return;
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) watched.get(entry.target)?.();
  });
  watched.set(el, check);
  observer.observe(el);
}

function unobserve(el: HTMLElement) {
  watched.delete(el);
  observer?.unobserve(el);
}

/**
 * Text that ends in an ellipsis when its column is too narrow. When it is cut, it shows the full
 * text in a tooltip on hover, and, unless it sits inside a link or button (focusable is false),
 * it becomes focusable so the tooltip also opens on keyboard focus.
 */
export function Truncate({
  text,
  className,
  focusable = true,
  children,
}: {
  text: string;
  className?: string;
  focusable?: boolean;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const cut = el.scrollWidth > el.clientWidth + 1;
      el.toggleAttribute("data-cut", cut);
      if (focusable && cut) el.tabIndex = 0;
      else el.removeAttribute("tabindex");
    };
    observe(el, check);
    return () => unobserve(el);
  }, [focusable, text]);
  return (
    <Tooltip label={text} ifTruncated>
      <span ref={ref} data-truncate="" className={`${styles.truncate} ${className ?? ""}`}>
        {children ?? text}
      </span>
    </Tooltip>
  );
}

/** A link whose text may be cut: the link is the focus target, so the tooltip opens on its focus. */
export function TruncateLink({ href, text, className }: { href: string; text: string; className?: string }) {
  return (
    <Tooltip label={text} ifTruncated>
      <Link href={href} data-truncate="" className={`${styles.truncate} ${className ?? ""}`}>
        {text}
      </Link>
    </Tooltip>
  );
}
