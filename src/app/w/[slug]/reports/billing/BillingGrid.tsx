"use client";

// The Billing screen: active client-work projects by row, the last 12 months by column, each cell
// the amount billed for that project and month, edited in place. The reports count a billed
// amount instead of a retainer's standing fee or an hourly month's amount at rate.
//
// Keyboard: arrow keys move between cells; Enter or typing a digit edits; Enter saves and moves
// down; Tab saves and moves right (Shift+Tab left); Escape cancels; Delete clears a cell. Pasting
// a column of amounts from a spreadsheet fills the focused cell and the rows below it.

import Link from "next/link";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatMoney, moneyInputValue, parseOptionalMoney } from "@/domain/money";
import { billingKey, parsePastedAmounts } from "@/domain/reports/revenue";
import { setBillingCells, type BillingCell, type BillingGrid as Grid } from "@/server/billings";
import { EmptyState } from "@/ui/EmptyState";
import { IconButton } from "@/ui/IconButton";
import { Tooltip } from "@/ui/Tooltip";
import { IconInvoices } from "@/ui/icons";
import { IconCheck } from "@/ui/icons";
import { Select } from "@/ui/Select";
import { useToast } from "@/ui/Toast";
import { useUrlState } from "../../_lists/parts";
import styles from "../reports.module.css";
import own from "./billing.module.css";

const TYPE_LABELS: Record<string, string> = { retainer: "Retainer", fixed_fee: "Fixed fee", hourly: "Hourly" };

/** "$4,500" for whole dollars, "$4,500.50" otherwise. */
function amount(cents: number): string {
  return formatMoney(cents).replace(/\.00$/, "");
}

function monthHead(month: string, first: boolean): { short: string; long: string } {
  const d = new Date(`${month}T00:00:00Z`);
  const short = d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short" });
  const long = d.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
  return { short: first || month.slice(5, 7) === "01" ? `${short} ’${month.slice(2, 4)}` : short, long };
}

type Billed = Record<string, { cents: number; note: string; invoiced?: boolean; typedCents?: number | null }>;

export function BillingGrid({ slug, grid, invoicesOn = false }: { slug: string; grid: Grid; invoicesOn?: boolean }) {
  const toast = useToast();
  const [view, setView] = useUrlState({ client: "", pgroup: "", type: "" });
  const [billed, setBilled] = useState<Billed>(grid.billed);
  const [focus, setFocus] = useState<{ r: number; c: number }>({ r: 0, c: grid.months.length - 1 });
  const [editing, setEditing] = useState<{ r: number; c: number; text: string } | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const rows = useMemo(
    () =>
      grid.projects.filter(
        (p) => (!view.client || p.clientId === view.client) && (!view.pgroup || p.groupIds.includes(view.pgroup)) && (!view.type || p.type === view.type),
      ),
    [grid.projects, view.client, view.pgroup, view.type],
  );
  const months = grid.months;
  const at = (r: number, c: number) => billed[billingKey(rows[r].id, months[c])];

  const cellEl = (r: number, c: number) => tableRef.current?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`);
  const moveTo = (r: number, c: number) => {
    const nr = Math.max(0, Math.min(rows.length - 1, r));
    const nc = Math.max(0, Math.min(months.length - 1, c));
    setFocus({ r: nr, c: nc });
    requestAnimationFrame(() => cellEl(nr, nc)?.focus());
  };

  /** Saves cells with an optimistic update; on a refusal the cells go back and a toast says why. */
  const save = (cells: BillingCell[], message?: string) => {
    if (cells.length === 0) return;
    const before = billed;
    const next = { ...billed };
    for (const cell of cells) {
      const key = billingKey(cell.projectId, cell.month);
      if (cell.amountCents === null) delete next[key];
      else next[key] = { cents: cell.amountCents, note: next[key]?.note ?? "" };
    }
    setBilled(next);
    void setBillingCells(slug, cells).then(
      (r) => {
        if (!r.ok) {
          setBilled(before);
          toast.show({ message: r.error, tone: "error" });
        } else if (message) toast.show({ message });
      },
      () => {
        setBilled(before);
        toast.show({ message: "Could not reach the server. Try again.", tone: "error" });
      },
    );
  };

  const commit = (r: number, c: number, text: string): boolean => {
    const parsed = parseOptionalMoney(text);
    if (!parsed.ok) {
      toast.show({ message: parsed.error, tone: "error" });
      return false;
    }
    const current = at(r, c)?.cents ?? null;
    if (parsed.value !== current) save([{ projectId: rows[r].id, month: months[c], amountCents: parsed.value }]);
    return true;
  };

  const onCellKey = (e: KeyboardEvent<HTMLElement>, r: number, c: number) => {
    if (editing) return;
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[e.key]) {
      e.preventDefault();
      moveTo(r + moves[e.key][0], c + moves[e.key][1]);
    } else if ((e.key === "Enter" || e.key === "F2") && !at(r, c)?.invoiced) {
      e.preventDefault();
      setEditing({ r, c, text: moneyInputValue(at(r, c)?.cents ?? null) });
    } else if (e.key === "Tab") {
      const step = e.shiftKey ? -1 : 1;
      const index = r * months.length + c + step;
      if (index < 0 || index >= rows.length * months.length) return;
      e.preventDefault();
      moveTo(Math.floor(index / months.length), index % months.length);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (at(r, c) && !at(r, c)?.invoiced) save([{ projectId: rows[r].id, month: months[c], amountCents: null }]);
    } else if (/^[\d.$]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !at(r, c)?.invoiced) {
      e.preventDefault();
      setEditing({ r, c, text: e.key });
    }
  };

  const onEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!editing) return;
    const { r, c, text } = editing;
    if (e.key === "Escape") {
      e.preventDefault();
      setEditing(null);
      cellEl(r, c)?.focus();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      if (!commit(r, c, text)) return;
      setEditing(null);
      if (e.key === "Enter") moveTo(r + 1, c);
      else {
        const index = r * months.length + c + (e.shiftKey ? -1 : 1);
        if (index >= 0 && index < rows.length * months.length) moveTo(Math.floor(index / months.length), index % months.length);
        else moveTo(r, c);
      }
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLTableElement>) => {
    if (editing) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    const parsed = parsePastedAmounts(text);
    const bad = parsed.find((p) => !p.ok);
    if (bad && !bad.ok) {
      toast.show({ message: `Nothing pasted: ${bad.error}`, tone: "error" });
      return;
    }
    const cells: BillingCell[] = [];
    parsed.forEach((p, i) => {
      const r = focus.r + i;
      if (!p.ok || p.cents === null || r >= rows.length) return;
      cells.push({ projectId: rows[r].id, month: months[focus.c], amountCents: p.cents });
    });
    const skipped = parsed.length - (rows.length - focus.r);
    save(cells, `Pasted ${cells.length} ${cells.length === 1 ? "amount" : "amounts"}${skipped > 0 ? `; ${skipped} below the last row left out` : ""}.`);
  };

  const monthTotals = months.map((m) => rows.reduce((n, p) => n + (billed[billingKey(p.id, m)]?.cents ?? 0), 0));
  const total = monthTotals.reduce((n, v) => n + v, 0);

  const filters = (
    <div className={styles.controls}>
      <Select
        size="sm"
        aria-label="Client"
        className={styles.filter}
        value={view.client}
        onChange={(e) => setView({ client: e.target.value })}
        options={[{ value: "", label: "All clients" }, ...grid.clients.map((c) => ({ value: c.id, label: c.name }))]}
      />
      {grid.groups.length ? (
        <Select
          size="sm"
          aria-label="Project group"
          className={styles.filter}
          value={view.pgroup}
          onChange={(e) => setView({ pgroup: e.target.value })}
          options={[{ value: "", label: "All project groups" }, ...grid.groups.map((g) => ({ value: g.id, label: g.name }))]}
        />
      ) : null}
      <Select
        size="sm"
        aria-label="Project type"
        className={styles.filterNarrow}
        value={view.type}
        onChange={(e) => setView({ type: e.target.value })}
        options={[{ value: "", label: "All types" }, ...Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }))]}
      />
    </div>
  );

  return (
    <section className={styles.report}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Billing</h1>
          <p className={styles.meta}>
            Amounts billed per project, {monthHead(months[0], true).long} to {monthHead(months.at(-1)!, true).long}
          </p>
        </div>
        {filters}
      </header>
      <p className={styles.note}>
        The reports count a billed amount in place of a retainer&apos;s standing fee or an hourly month&apos;s hours at rate. Arrow keys move, Enter edits,
        and a column pasted from a spreadsheet fills the rows below the selected cell.
        {invoicesOn ? " A month with the invoice mark counts its sent invoices and is changed on the invoices; standing fees are faint." : null}
      </p>

      {rows.length === 0 ? (
        <EmptyState title="No projects" description="No active retainer, fixed-fee or hourly project matches these filters." />
      ) : (
        <div className={`${styles.card} ${own.scroll}`}>
          <table ref={tableRef} className={own.grid} onPaste={onPaste} aria-label="Amounts billed by project and month" role="grid">
            <colgroup>
              <col className={own.nameCol} />
              {months.map((m) => (
                <col key={m} className={own.monthCol} />
              ))}
              <col className={own.totalCol} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={own.name}>
                  Client and project
                </th>
                {months.map((m, i) => {
                  const h = monthHead(m, i === 0);
                  return (
                    <th key={m} scope="col" className={styles.num} aria-label={h.long} data-current={m === grid.currentMonth ? "" : undefined}>
                      {h.short}
                    </th>
                  );
                })}
                <th scope="col" className={`${styles.num} ${own.total}`}>
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p, r) => {
                const rowTotal = months.reduce((n, m) => n + (billed[billingKey(p.id, m)]?.cents ?? 0), 0);
                return (
                  <tr key={p.id}>
                    <th scope="row" className={own.name}>
                      <Link href={`/w/${slug}/projects/${p.id}?tab=billing`} className={own.nameLink} title={`${p.clientName}, ${p.name}, ${TYPE_LABELS[p.type].toLowerCase()}`}>
                        <span className={own.client}>{p.clientName}</span> <span>{p.name}</span>
                      </Link>
                    </th>
                    {months.map((m, c) => {
                      const key = billingKey(p.id, m);
                      const cell = billed[key];
                      const standing = grid.standing[key];
                      const isEditing = editing?.r === r && editing.c === c;
                      const label = `${p.clientName}, ${p.name}, ${monthHead(m, true).long}`;
                      return (
                        <td
                          key={m}
                          role="gridcell"
                          data-cell={`${r}-${c}`}
                          tabIndex={focus.r === r && focus.c === c && !isEditing ? 0 : -1}
                          className={`${styles.num} ${own.cell}`}
                          aria-label={`${label}: ${cell ? `${amount(cell.cents)}${cell.invoiced ? ", invoiced" : ", billed"}` : standing !== undefined ? `no billed amount, standing fee ${amount(standing)}` : "no billed amount"}`}
                          onFocus={() => setFocus({ r, c })}
                          onKeyDown={(e) => onCellKey(e, r, c)}
                          onDoubleClick={() => {
                            if (!cell?.invoiced) setEditing({ r, c, text: moneyInputValue(cell?.cents ?? null) });
                          }}
                        >
                          {isEditing ? (
                            <input
                              className={own.input}
                              value={editing.text}
                              inputMode="decimal"
                              aria-label={`Billed amount, ${label}`}
                              autoFocus
                              onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
                              onChange={(e) => setEditing({ r, c, text: e.target.value })}
                              onKeyDown={onEditKey}
                              onBlur={() => {
                                if (commit(r, c, editing.text)) setEditing(null);
                              }}
                            />
                          ) : cell?.invoiced ? (
                            <Tooltip
                              label={`From sent invoices.${cell.typedCents !== null && cell.typedCents !== undefined ? ` Typed amount ${amount(cell.typedCents)} is not counted.` : ""}`}
                            >
                              <span className={own.invoiced} tabIndex={-1}>
                                <IconInvoices size={12} className={own.invoicedMark} aria-hidden="true" />
                                {amount(cell.cents)}
                              </span>
                            </Tooltip>
                          ) : cell ? (
                            amount(cell.cents)
                          ) : standing !== undefined ? (
                            <span className={own.standing}>
                              <span className={own.standingFigure}>{amount(standing)}</span>
                              <span className={own.useStanding}>
                                <IconButton
                                  size="sm"
                                  tabIndex={-1}
                                  label={`Use standing fee, ${amount(standing)}`}
                                  icon={<IconCheck size={14} />}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setFocus({ r, c });
                                    save([{ projectId: p.id, month: m, amountCents: standing }]);
                                  }}
                                />
                              </span>
                            </span>
                          ) : null}
                        </td>
                      );
                    })}
                    <td className={`${styles.num} ${own.total}`}>{rowTotal > 0 ? amount(rowTotal) : null}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className={own.name}>
                  Billed
                </th>
                {monthTotals.map((v, i) => (
                  <td key={months[i]} className={styles.num}>
                    {v > 0 ? amount(v) : null}
                  </td>
                ))}
                <td className={`${styles.num} ${own.total}`}>{total > 0 ? amount(total) : null}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}
