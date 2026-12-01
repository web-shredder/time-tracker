"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { MAX_COLUMN_WIDTH, type TableWidths } from "@/domain/table-widths";
import { useTableWidths } from "./TablePrefs";
import styles from "./columns.module.css";

/**
 * Column sizing for every table in the app, the shared Table and the hand-built report tables.
 *
 * Starting layout: a column with a width keeps it; a column without one is flexible and shares
 * the space the fixed columns leave, never below its min. When the visible columns' minimums
 * exceed the card, the table keeps its minimum width and the card scrolls sideways, with the
 * leading sticky columns (the name) held in place. Columns marked hide drop out when the table's
 * card is narrower than a width (a container query, so the assistant panel narrowing the content
 * counts as much as a small window): "wide" under 1360px, "desktop" under 1180px, "tablet" under
 * 1040px, "narrow" under 840px, "phone" under 640px. Give the least important columns the widest
 * level, so the names stay readable.
 *
 * Resizing (one model everywhere): the first drag, double-click or arrow key freezes every
 * column at its current width; from then on a change moves only the boundary being dragged, the
 * columns to its right keep their widths and move over, and the table's width is the sum of its
 * columns, so it grows the card's scroll width or leaves room at the card's right edge. The
 * person's widths are saved per table (TablePrefs). Reset returns to the starting layout.
 */

export type ColumnSpec = {
  key: string;
  /** Starting width in pixels. Leave out for a flexible column (a name), which takes the free space. */
  width?: number;
  /** Starting width when the card is under 640px, when it differs. */
  phoneWidth?: number;
  /** Smallest width when resized, and a flexible column's smallest share. Defaults to 48, or 160 for a flexible column. */
  min?: number;
  hide?: "wide" | "desktop" | "tablet" | "narrow" | "phone";
  /** Held at the left while the card scrolls sideways. Only leading columns; a flexible one must be the last of them. */
  sticky?: boolean;
  /** Defaults to true. */
  resizable?: boolean;
};

/** Card width tiers (columns.module.css): a 1360+, b 1180+, c 1040+, d 840+, e 640+, f under 640. */
type Tier = "a" | "b" | "c" | "d" | "e" | "f";
const TIERS: Tier[] = ["a", "b", "c", "d", "e", "f"];
const HIDDEN_IN: Record<NonNullable<ColumnSpec["hide"]>, Tier[]> = {
  wide: ["b", "c", "d", "e", "f"],
  desktop: ["c", "d", "e", "f"],
  tablet: ["d", "e", "f"],
  narrow: ["e", "f"],
  phone: ["f"],
};

const FLEX_MIN = 160;
const FIXED_MIN = 48;
export const KEY_STEP = 8;

function minOf(c: ColumnSpec): number {
  return c.min ?? (c.width === undefined ? FLEX_MIN : Math.min(FIXED_MIN, c.width));
}

function visible(c: ColumnSpec, tier: Tier): boolean {
  return !c.hide || !HIDDEN_IN[c.hide].includes(tier);
}

const cssKey = (key: string) => `--cw-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

export type ColumnSizing = {
  tableKey: string;
  specs: ColumnSpec[];
  frozen: boolean;
  tableRef: React.RefObject<HTMLTableElement | null>;
  /** Props for the <table>: the sizing class, data-frozen and the width variables. */
  tableProps: { className: string; style: CSSProperties; "data-frozen"?: ""; ref: React.RefObject<HTMLTableElement | null> };
  /** Props for one <col>. */
  colProps: (key: string) => { className?: string; style: CSSProperties };
  /** className and style for a header or body cell of the column; pass the cell's own class to merge. */
  cell: (key: string, className?: string) => { className?: string; style?: CSSProperties; "data-col": string };
  /** The drag handle at the right edge of a header cell. */
  handleProps: (key: string, label: string) => HandleProps | null;
  reset: () => void;
  /**
   * The columns shown at the card's current width: the colSpan of a full-width row (a row's
   * detail). Spanning a hidden column too would give that column a share of the width.
   */
  visibleColumns: number;
};

export type HandleProps = {
  role: "separator";
  "aria-orientation": "vertical";
  "aria-label": string;
  "aria-valuenow": number | undefined;
  "aria-valuemin": number;
  "aria-valuemax": number;
  tabIndex: 0;
  className: string;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onDoubleClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
};

/** Sum of starting widths per tier, flexible columns at their minimum. */
function startingMins(specs: ColumnSpec[]): Record<Tier, number> {
  const out = {} as Record<Tier, number>;
  for (const tier of TIERS) {
    let fixed = 0;
    let flexCount = 0;
    let flexMin = 0;
    for (const c of specs) {
      if (!visible(c, tier)) continue;
      if (c.width === undefined) {
        flexCount++;
        flexMin = Math.max(flexMin, minOf(c));
      } else fixed += tier === "f" && c.phoneWidth !== undefined ? c.phoneWidth : c.width;
    }
    // Flexible columns share the rest equally, so each gets the largest minimum among them.
    out[tier] = fixed + flexCount * flexMin;
  }
  return out;
}

export function useColumnSizing(tableKey: string, specs: ColumnSpec[]): ColumnSizing {
  const [saved, setSaved] = useTableWidths(tableKey);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const specsKey = specs.map((c) => `${c.key}:${c.width ?? "f"}:${c.hide ?? ""}:${c.sticky ? 1 : 0}`).join("|");
  // Saved widths count only when they name a column that is still in the table.
  const widths = useMemo(() => {
    if (!saved) return null;
    const keys = new Set(specs.map((c) => c.key));
    return Object.keys(saved).some((k) => keys.has(k)) ? saved : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, specsKey]);
  const frozen = widths !== null;

  const frozenWidth = useCallback(
    (c: ColumnSpec, w: TableWidths) => Math.max(minOf(c), w[c.key] ?? c.width ?? minOf(c)),
    [],
  );

  /** The CSS variables for a set of frozen widths, or the starting layout when null. */
  const varsFor = useCallback(
    (w: TableWidths | null): Record<string, string> => {
      const vars: Record<string, string> = {};
      if (w) {
        for (const tier of TIERS) {
          const sum = specs.filter((c) => visible(c, tier)).reduce((s, c) => s + frozenWidth(c, w), 0);
          vars[`--tw-${tier}`] = `${sum}px`;
        }
        for (const c of specs) vars[cssKey(c.key)] = `${frozenWidth(c, w)}px`;
      } else {
        const mins = startingMins(specs);
        for (const tier of TIERS) vars[`--tmin-${tier}`] = `${mins[tier]}px`;
        for (const c of specs) if (c.width !== undefined) vars[cssKey(c.key)] = `${c.width}px`;
      }
      // Sticky columns sit after the sticky columns before them.
      let left = 0;
      for (const c of specs) {
        if (!c.sticky) break;
        vars[`--sl-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`] = `${left}px`;
        left += w ? frozenWidth(c, w) : (c.width ?? 0);
      }
      return vars;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [specsKey, frozenWidth],
  );

  const applyToDom = useCallback(
    (w: TableWidths) => {
      const table = tableRef.current;
      if (!table) return;
      table.setAttribute("data-frozen", "");
      for (const [k, v] of Object.entries(varsFor(w))) table.style.setProperty(k, v);
    },
    [varsFor],
  );

  /** Every column's rendered width now; a hidden column keeps its saved or starting width. */
  const measure = useCallback((): TableWidths => {
    const table = tableRef.current;
    const out: TableWidths = {};
    for (const c of specs) {
      const th = table?.querySelector<HTMLElement>(`thead th[data-col="${CSS.escape(c.key)}"]`);
      const rect = th && th.getClientRects().length > 0 ? th.getBoundingClientRect().width : 0;
      out[c.key] = Math.round(rect > 0 ? rect : (widths?.[c.key] ?? c.width ?? minOf(c)));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specsKey, widths]);

  /** The width that shows the widest visible content of the column, header included. */
  const fitWidth = useCallback(
    (key: string): number | null => {
      const table = tableRef.current;
      if (!table) return null;
      table.setAttribute("data-measuring", "");
      let width = 0;
      for (const el of table.querySelectorAll<HTMLElement>(`[data-col="${CSS.escape(key)}"]`)) {
        if (el.getClientRects().length > 0) width = Math.max(width, el.getBoundingClientRect().width);
      }
      table.removeAttribute("data-measuring");
      return width > 0 ? Math.ceil(width) + 1 : null;
    },
    [],
  );

  const clamp = useCallback(
    (key: string, w: number) => {
      const c = specs.find((s) => s.key === key);
      return Math.min(MAX_COLUMN_WIDTH, Math.max(c ? minOf(c) : FIXED_MIN, Math.round(w)));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [specsKey],
  );

  const setOne = useCallback(
    (key: string, width: number) => {
      const next = { ...measure(), [key]: clamp(key, width) };
      applyToDom(next);
      setSaved(next);
    },
    [measure, clamp, applyToDom, setSaved],
  );

  const handleProps = useCallback(
    (key: string, label: string): HandleProps | null => {
      const c = specs.find((s) => s.key === key);
      if (!c || c.resizable === false) return null;
      return {
        role: "separator",
        "aria-orientation": "vertical",
        "aria-label": `Resize ${label} column`,
        "aria-valuenow": widths?.[key],
        "aria-valuemin": minOf(c),
        "aria-valuemax": MAX_COLUMN_WIDTH,
        tabIndex: 0,
        className: styles.handle,
        onPointerDown: (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const handle = e.currentTarget;
          handle.setPointerCapture(e.pointerId);
          const start = measure();
          const startX = e.clientX;
          let latest = start;
          document.documentElement.setAttribute("data-col-resizing", "");
          handle.setAttribute("data-dragging", "");
          const move = (ev: globalThis.PointerEvent) => {
            latest = { ...start, [key]: clamp(key, start[key] + ev.clientX - startX) };
            applyToDom(latest);
          };
          const end = () => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", end);
            handle.removeEventListener("pointercancel", end);
            document.documentElement.removeAttribute("data-col-resizing");
            handle.removeAttribute("data-dragging");
            if (latest !== start) setSaved(latest);
          };
          handle.addEventListener("pointermove", move);
          handle.addEventListener("pointerup", end);
          handle.addEventListener("pointercancel", end);
        },
        onDoubleClick: () => {
          const w = fitWidth(key);
          if (w !== null) setOne(key, w);
        },
        onKeyDown: (e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            const now = measure()[key];
            setOne(key, now + (e.key === "ArrowRight" ? KEY_STEP : -KEY_STEP));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const w = fitWidth(key);
            if (w !== null) setOne(key, w);
          }
        },
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [specsKey, widths, measure, clamp, applyToDom, setSaved, fitWidth, setOne],
  );

  const reset = useCallback(() => {
    const table = tableRef.current;
    if (table) {
      table.removeAttribute("data-frozen");
      for (const name of [...table.style]) if (name.startsWith("--")) table.style.removeProperty(name);
    }
    setSaved(null);
  }, [setSaved]);

  const style = useMemo(() => varsFor(widths) as CSSProperties, [varsFor, widths]);

  const [visibleColumns, setVisibleColumns] = useState(specs.length);
  useEffect(() => {
    const table = tableRef.current;
    if (!table || typeof ResizeObserver === "undefined") return;
    // The observer reports once on observe, then on each change of the card's width.
    const ro = new ResizeObserver(() => {
      const shown = Array.from(table.querySelectorAll(":scope > colgroup > col")).filter((c) => getComputedStyle(c).display !== "none").length;
      setVisibleColumns(shown || specs.length);
    });
    ro.observe(table.parentElement ?? table);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specsKey]);
  const bySpec = useMemo(() => new Map(specs.map((c) => [c.key, c])), [specs]);

  return {
    tableKey,
    specs,
    frozen,
    tableRef,
    tableProps: { className: styles.sized, style, ...(frozen ? { "data-frozen": "" as const } : {}), ref: tableRef },
    colProps: (key) => {
      const c = bySpec.get(key);
      const hide = c?.hide ? styles[`hide-${c.hide}`] : undefined;
      const style: Record<string, string> = { width: `var(${cssKey(key)})` };
      // In a card under 640px the starting layout uses the phone width (columns.module.css, .phoneCol).
      if (c?.phoneWidth !== undefined) style["--cw-phone-value"] = `${c.phoneWidth}px`;
      return { className: [hide, c?.phoneWidth !== undefined ? styles.phoneCol : ""].filter(Boolean).join(" ") || undefined, style: style as CSSProperties };
    },
    cell: (key, className) => {
      const c = bySpec.get(key);
      const classes = [className, c?.hide ? styles[`hide-${c.hide}`] : "", c?.sticky ? styles.sticky : ""].filter(Boolean).join(" ");
      return {
        className: classes || undefined,
        style: c?.sticky ? ({ left: `var(--sl-${key.replace(/[^A-Za-z0-9_-]/g, "_")})` } as CSSProperties) : undefined,
        "data-col": key,
      };
    },
    handleProps,
    reset,
    visibleColumns,
  };
}
