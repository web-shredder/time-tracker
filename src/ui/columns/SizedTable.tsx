"use client";

import { useEffect, useRef, useState, type ReactNode, type ThHTMLAttributes } from "react";
import { IconButton } from "../IconButton";
import { IconColumns, IconReset } from "../icons";
import { Popover } from "../Popover";
import type { ColumnSizing } from "./useColumnSizing";
import styles from "./columns.module.css";

/**
 * The card and <table> of a sized table: the card scrolls sideways when the table is wider than
 * it, the sticky name column gets an edge once scrolled, and after a resize a small table menu
 * offers "Reset column widths". cardClassName is the card's look (padding, radius, surface);
 * className goes on the <table>. Children are the thead, tbody and tfoot; the colgroup is drawn
 * from the column specs.
 */
export function SizedTable({
  sizing,
  className,
  cardClassName,
  caption,
  children,
  after,
  "data-cost": dataCost,
}: {
  sizing: ColumnSizing;
  className?: string;
  cardClassName?: string;
  caption?: string;
  children: ReactNode;
  /** Inside the card under the table, outside the sideways scroll, such as a pager. */
  after?: ReactNode;
  "data-cost"?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => el.toggleAttribute("data-scrolled", el.scrollLeft > 0);
    const table = el.querySelector("table");
    const fit = () => {
      if (table) el.toggleAttribute("data-fits", table.offsetWidth <= el.clientWidth + 1);
    };
    onScroll();
    fit();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    ro?.observe(el);
    if (table) ro?.observe(table);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, []);
  const { className: sizedClass, ...tableProps } = sizing.tableProps;
  return (
    <div className={`${styles.card} ${cardClassName ?? ""}`}>
      <div ref={scrollRef} className={styles.scroll}>
        <table {...tableProps} className={`${className ?? ""} ${sizedClass}`} data-cost={dataCost}>
          {caption ? <caption className="visually-hidden">{caption}</caption> : null}
          <colgroup>
            {sizing.specs.map((c) => (
              <col key={c.key} {...sizing.colProps(c.key)} />
            ))}
          </colgroup>
          {children}
        </table>
      </div>
      {after}
      {sizing.frozen ? <TableMenu onReset={sizing.reset} /> : null}
    </div>
  );
}

function TableMenu({ onReset }: { onReset: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.menu}>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label="Table settings"
        className={styles.menuPanel}
        anchor={<IconButton size="sm" label="Table settings" icon={<IconColumns size={16} />} onClick={() => setOpen((o) => !o)} aria-expanded={open} />}
      >
        <button
          type="button"
          className={styles.menuItem}
          data-autofocus=""
          onClick={() => {
            setOpen(false);
            onReset();
          }}
        >
          <IconReset size={16} />
          Reset column widths
        </button>
      </Popover>
    </div>
  );
}

/**
 * A header cell with the resize handle on its right edge. label names the column for the
 * handle's accessible name when the header itself is an icon or hidden text.
 */
export function HeadCell({
  sizing,
  col,
  label,
  className,
  children,
  ...rest
}: {
  sizing: ColumnSizing;
  col: string;
  label: string;
  className?: string;
  children?: ReactNode;
} & Omit<ThHTMLAttributes<HTMLTableCellElement>, "className" | "children">) {
  const cell = sizing.cell(col, `${className ?? ""} ${styles.headCell}`);
  const handle = sizing.handleProps(col, label);
  return (
    <th scope="col" {...rest} {...cell}>
      {children}
      {handle ? <span {...handle} /> : null}
    </th>
  );
}
