"use client";

// Parts shared by the Projects, Clients and Team lists: the search field that "/" focuses, the
// URL-backed view state, sortable header cells, the row menu, the people stack, the last entry
// date with its exact date in a tooltip, keyboard movement between rows, and the sticky head.

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useSearchParams } from "next/navigation";
import { longDate, relativeDay } from "@/domain/relative";
import { Avatar } from "@/ui/Avatar";
import { IconButton } from "@/ui/IconButton";
import { IconClose, IconMore, IconMoveDown, IconMoveUp, IconSearch } from "@/ui/icons";
import { Popover } from "@/ui/Popover";
import { Tooltip } from "@/ui/Tooltip";
import { HeadCell } from "@/ui/columns/SizedTable";
import type { ColumnSizing } from "@/ui/columns/useColumnSizing";
import styles from "./lists.module.css";

/**
 * View state kept in the URL's query string. Values equal to their default are left out. The
 * URL changes with history.replaceState, so typing a search does not ask the server again.
 */
export function useUrlState<T extends Record<string, string>>(
  defaults: T,
  /** Older URL keys still read, by current key: { pgroup: "group" } reads ?group= when ?pgroup= is absent. */
  aliases: Partial<Record<keyof T, string>> = {},
): [T, (patch: Partial<T>) => void] {
  const params = useSearchParams();
  const [state, setState] = useState<T>(() => {
    const out = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof T)[]) {
      const alias = aliases[key];
      const v = params.get(key as string) ?? (alias ? params.get(alias) : null);
      if (v !== null) out[key] = v as T[keyof T];
    }
    return out;
  });
  const defaultsRef = useRef(defaults);
  const aliasesRef = useRef(aliases);
  const update = useCallback((patch: Partial<T>) => {
    setState((current) => {
      const next = { ...current, ...patch };
      const url = new URL(window.location.href);
      for (const alias of Object.values(aliasesRef.current)) if (alias) url.searchParams.delete(alias);
      for (const [key, value] of Object.entries(next)) {
        if (value === defaultsRef.current[key]) url.searchParams.delete(key);
        else url.searchParams.set(key, value as string);
      }
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
      return next;
    });
  }, []);
  return [state, update];
}

/** A search field. The "/" key focuses it from anywhere on the screen unless a field has focus. */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      ref.current?.focus();
      ref.current?.select();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className={styles.search}>
      <IconSearch size={16} className={styles.searchIcon} />
      <input
        ref={ref}
        type="text"
        role="searchbox"
        className={styles.searchInput}
        aria-label={label}
        aria-keyshortcuts="/"
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.preventDefault();
            onChange("");
          }
          if (e.key === "ArrowDown") {
            // Down from the search moves into the first row.
            const row = document.querySelector<HTMLElement>("[data-list-row]");
            if (row) {
              e.preventDefault();
              row.focus();
            }
          }
        }}
      />
      {value ? (
        <button type="button" className={styles.searchClear} aria-label="Clear search" onClick={() => {
          onChange("");
          ref.current?.focus();
        }}>
          <IconClose size={14} />
        </button>
      ) : (
        <kbd className={styles.searchKey} aria-hidden="true">/</kbd>
      )}
    </div>
  );
}

export type SortDir = "asc" | "desc";

/** A header cell whose label sorts the table. A second press reverses the order. */
export function SortHead({
  sizing,
  col,
  label,
  sort,
  dir,
  onSort,
  numeric,
  firstDir = "asc",
  title,
  children,
}: {
  sizing: ColumnSizing;
  col: string;
  label: string;
  sort: string;
  dir: SortDir;
  onSort: (col: string, dir: SortDir) => void;
  numeric?: boolean;
  /** The order of the first press, such as descending for figures and dates. */
  firstDir?: SortDir;
  /** A tooltip on the header that says what the column counts. */
  title?: string;
  children?: ReactNode;
}) {
  const active = sort === col;
  const button = (
    <button
      type="button"
      className={styles.sortButton}
      data-active={active ? "" : undefined}
      onClick={() => onSort(col, active ? (dir === "asc" ? "desc" : "asc") : firstDir)}
    >
      <span className={styles.sortLabel}>{children ?? label}</span>
      {active ? dir === "asc" ? <IconMoveUp size={12} className={styles.sortIcon} /> : <IconMoveDown size={12} className={styles.sortIcon} /> : null}
    </button>
  );
  return (
    <HeadCell
      sizing={sizing}
      col={col}
      label={label}
      className={`${numeric ? styles.numericHead : ""}`}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
    >
      {title ? <Tooltip label={title}>{button}</Tooltip> : button}
    </HeadCell>
  );
}

export type MenuItem =
  | { kind: "link"; label: string; href: string; icon?: ReactNode }
  | { kind: "button"; label: string; onSelect: () => void; icon?: ReactNode; danger?: boolean };

/** The "More actions" icon button at the end of a row and its menu. Clicks inside do not open the row. */
export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.rowMenu} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label={label}
        portal
        className={styles.menuPanel}
        anchor={<IconButton size="sm" label={label} icon={<IconMore size={16} />} aria-expanded={open} onClick={() => setOpen((o) => !o)} />}
      >
        <div role="menu" aria-label={label} className={styles.menuList} onKeyDown={menuKeys}>
          {items.map((item, i) =>
            item.kind === "link" ? (
              <Link key={item.label} href={item.href} role="menuitem" className={styles.menuItem} data-autofocus={i === 0 ? "" : undefined} onClick={() => setOpen(false)}>
                {item.icon}
                {item.label}
              </Link>
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className={styles.menuItem}
                data-danger={item.danger ? "" : undefined}
                data-autofocus={i === 0 ? "" : undefined}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.icon}
                {item.label}
              </button>
            ),
          )}
        </div>
      </Popover>
    </div>
  );
}

function menuKeys(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const i = items.indexOf(document.activeElement as HTMLElement);
  items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
}

/** Up to four people's photos, then "+N" for the rest. The names are in the tooltip. */
export function PeopleStack({ people, count }: { people: { id: string; name: string; avatarUrl: string | null }[]; count: number }) {
  if (count === 0) return null;
  const more = count - people.length;
  const names = people.map((p) => p.name).join(", ") + (more > 0 ? `, and ${more} more` : "");
  return (
    <Tooltip label={names}>
      <span className={styles.people} aria-label={`${count} ${count === 1 ? "person" : "people"}: ${names}`} role="img">
        {people.map((p) => (
          <Avatar key={p.id} name={p.name} src={p.avatarUrl} size={20} className={styles.peopleMark} />
        ))}
        {more > 0 ? <span className={styles.peopleMore}>+{more}</span> : null}
      </span>
    </Tooltip>
  );
}

/** "3 days ago" with the exact date in a tooltip. Blank without a date. */
export function LastEntry({ date, today }: { date: string | null; today: string }) {
  if (!date) return null;
  return (
    <Tooltip label={longDate(date)}>
      <span className={styles.lastEntry}>{relativeDay(date, today)}</span>
    </Tooltip>
  );
}

/**
 * Row keyboard movement: Up and Down move focus between rows marked data-list-row, Home and
 * End go to the first and last, and Enter opens the row (the row's own onKeyDown).
 */
export function onRowsKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const target = e.target as HTMLElement;
  if (!target.matches("[data-list-row]")) return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-list-row]"));
  const i = rows.indexOf(target);
  const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
  if (next < 0) {
    if (e.key === "ArrowUp") document.querySelector<HTMLElement>('[role="searchbox"]')?.focus();
    e.preventDefault();
    return;
  }
  const row = rows[Math.min(next, rows.length - 1)];
  if (row) {
    e.preventDefault();
    row.focus();
    row.scrollIntoView({ block: "nearest" });
  }
}

/** Sets --sticky-top on the page to the height of its sticky head, so the table's header pins under it. */
export function useStickyHead(pageRef: RefObject<HTMLElement | null>, headRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const page = pageRef.current;
    const head = headRef.current;
    if (!page || !head) return;
    const set = () => page.style.setProperty("--sticky-top", `${head.offsetHeight}px`);
    set();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(set);
    ro?.observe(head);
    return () => ro?.disconnect();
  }, [pageRef, headRef]);
}

/** "47 projects" for the toolbar. */
export function countText(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}
