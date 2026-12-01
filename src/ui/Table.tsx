"use client";

import { useMemo, type KeyboardEvent, type ReactNode } from "react";
import { HeadCell, SizedTable } from "./columns/SizedTable";
import { useColumnSizing, type ColumnSpec } from "./columns/useColumnSizing";
import styles from "./Table.module.css";

export type TableColumn<Row> = {
  key: string;
  header: ReactNode;
  /** Right-aligns the column and uses tabular figures. */
  numeric?: boolean;
  /** Starting width in pixels ("120px" or 120). Leave out for a name column, which takes the free space. */
  width?: string | number;
  /** Smallest width: a name column's readable minimum (default 160), a fixed column's drag limit. */
  min?: number;
  /** Hides the column under 768px wide. */
  hideOnMobile?: boolean;
  /** Hides the column when the table card is narrower than a width; overrides hideOnMobile. */
  hide?: ColumnSpec["hide"];
  /** Held at the left while the table scrolls sideways (the first name column). */
  sticky?: boolean;
  /** Not resizable, such as an action column. */
  fixed?: boolean;
  /** The column's name for the resize handle, when header is not plain text. */
  label?: string;
  render: (row: Row) => ReactNode;
};

export type TableProps<Row> = {
  /** Names the table for the person's saved column widths, such as "clients". */
  tableKey: string;
  columns: TableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** When set, rows show hover and respond to click and Enter. */
  onRowClick?: (row: Row) => void;
  /** A totals row rendered under the body. Keys match column keys. */
  footer?: Partial<Record<string, ReactNode>>;
  caption?: string;
  /** Muted row, such as an archived record. */
  rowMuted?: (row: Row) => boolean;
};

function px(width: string | number | undefined): number | undefined {
  if (width === undefined) return undefined;
  if (typeof width === "number") return width;
  const n = Number.parseFloat(width);
  return Number.isFinite(n) ? n : undefined;
}

export function Table<Row>({ tableKey, columns, rows, rowKey, onRowClick, footer, caption, rowMuted }: TableProps<Row>) {
  const clickable = Boolean(onRowClick);
  const specs = useMemo<ColumnSpec[]>(
    () =>
      columns.map((c, i) => ({
        key: c.key,
        width: px(c.width),
        min: c.min,
        hide: c.hide ?? (c.hideOnMobile ? "phone" : undefined),
        // The first name column holds its place unless the caller says otherwise.
        sticky: c.sticky ?? (i === 0 && c.width === undefined),
        resizable: !c.fixed,
      })),
    [columns],
  );
  const sizing = useColumnSizing(tableKey, specs);
  const cell = (c: TableColumn<Row>) => sizing.cell(c.key, c.numeric ? styles.numeric : undefined);

  return (
    <SizedTable sizing={sizing} cardClassName={styles.scroller} className={`${styles.table} ${clickable ? styles.clickable : ""}`} caption={caption}>
      <thead>
        <tr>
          {columns.map((c) => (
            <HeadCell
              key={c.key}
              sizing={sizing}
              col={c.key}
              label={c.label ?? (typeof c.header === "string" ? c.header : c.key)}
              className={c.numeric ? styles.numeric : undefined}
            >
              {c.header}
            </HeadCell>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={rowKey(row)}
            data-muted={rowMuted?.(row) ? "" : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={clickable ? () => onRowClick?.(row) : undefined}
            onKeyDown={
              clickable
                ? (e: KeyboardEvent<HTMLTableRowElement>) => {
                    if (e.key === "Enter") onRowClick?.(row);
                  }
                : undefined
            }
          >
            {columns.map((c) => (
              <td key={c.key} {...cell(c)}>
                {c.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {footer ? (
        <tfoot>
          <tr>
            {columns.map((c) => (
              <td key={c.key} {...cell(c)}>
                {footer[c.key] ?? null}
              </td>
            ))}
          </tr>
        </tfoot>
      ) : null}
    </SizedTable>
  );
}

/** Secondary text inside a cell, such as a client name under a project. */
export function CellNote({ children }: { children: ReactNode }) {
  return <span className={styles.note}>{children}</span>;
}
