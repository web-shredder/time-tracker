"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import styles from "./Tabs.module.css";

export type TabItem = { value: string; label: string; count?: number };

export type TabsProps = {
  items: TabItem[];
  value: string;
  onChange: (value: string) => void;
  "aria-label": string;
  /** Panel content for the selected tab. Omit when tabs switch a view elsewhere. */
  children?: ReactNode;
  size?: "md" | "sm";
};

export function Tabs({ items, value, onChange, children, size = "md", ...aria }: TabsProps) {
  const baseId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const tabId = (v: string) => `${baseId}-tab-${v}`;
  const panelId = `${baseId}-panel`;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((i) => i.value === value);
    let next = -1;
    if (e.key === "ArrowRight") next = (index + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(items[next].value);
    listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(items[next].value))}`)?.focus();
  }

  return (
    <div className={styles.root}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={aria["aria-label"]}
        className={`${styles.list} ${size === "sm" ? styles.sm : ""}`}
        onKeyDown={onKeyDown}
      >
        {items.map((item) => {
          const selected = item.value === value;
          return (
            <button
              key={item.value}
              id={tabId(item.value)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={children ? panelId : undefined}
              tabIndex={selected ? 0 : -1}
              className={styles.tab}
              onClick={() => onChange(item.value)}
            >
              {item.label}
              {item.count !== undefined ? <span className={styles.count}>{item.count}</span> : null}
            </button>
          );
        })}
      </div>
      {children ? (
        <div id={panelId} role="tabpanel" aria-labelledby={tabId(value)} className={styles.panel}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
