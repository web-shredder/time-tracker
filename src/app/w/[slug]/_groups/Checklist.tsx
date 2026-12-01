"use client";

// Choosing several items at once: groups or teams in a popover, people in a dialog. Each list has
// a search field when it is long, a checkbox per item with its color square, logo or photo, and
// one button that applies the choice.

import { useMemo, useState, type ReactNode } from "react";
import { matchWords } from "@/domain/search";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { ColorSquare } from "@/ui/GroupTag";
import { Input } from "@/ui/Field";
import { Popover } from "@/ui/Popover";
import styles from "./groups.module.css";

export type CheckItem = {
  id: string;
  label: string;
  /** Small text after the label, such as a team's name or "Archived". */
  meta?: string;
  color?: number;
  avatarUrl?: string | null;
  person?: boolean;
  disabled?: boolean;
};

function Mark({ item }: { item: CheckItem }) {
  if (item.person) return <Avatar name={item.label} src={item.avatarUrl ?? null} size={20} />;
  if (item.color !== undefined) return <ColorSquare color={item.color} size={12} />;
  return null;
}

/** The list itself: search (over 8 items), checkboxes, the chosen count. */
export function CheckList({
  items,
  chosen,
  onToggle,
  label,
  empty,
}: {
  items: CheckItem[];
  chosen: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  label: string;
  empty: string;
}) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => items.filter((i) => matchWords(q, i.label, i.meta ?? "")), [items, q]);
  return (
    <div className={styles.checkList}>
      {items.length > 8 ? (
        <Input
          aria-label={`Search ${label.toLowerCase()}`}
          placeholder="Search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          data-autofocus=""
        />
      ) : null}
      {shown.length ? (
        <ul className={styles.checkItems} aria-label={label}>
          {shown.map((item) => (
            <li key={item.id}>
              <label className={styles.checkItem} data-disabled={item.disabled ? "" : undefined}>
                <input
                  type="checkbox"
                  checked={chosen.has(item.id)}
                  disabled={item.disabled}
                  onChange={(e) => onToggle(item.id, e.target.checked)}
                />
                <Mark item={item} />
                <span className={styles.checkLabel}>{item.label}</span>
                {item.meta ? <span className={styles.checkMeta}>{item.meta}</span> : null}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.checkEmpty}>{q ? `Nothing matches "${q}".` : empty}</p>
      )}
    </div>
  );
}

/** A popover with a checklist that saves the whole choice with one button. */
export function ChecklistPopover({
  anchor,
  open,
  onClose,
  label,
  items,
  initial,
  onApply,
  empty,
  applyLabel = "Save",
  pending,
  footer,
}: {
  anchor: ReactNode;
  open: boolean;
  onClose: () => void;
  label: string;
  items: CheckItem[];
  initial: string[];
  onApply: (ids: string[]) => void;
  empty: string;
  applyLabel?: string;
  pending?: boolean;
  footer?: ReactNode;
}) {
  const [chosen, setChosen] = useState(() => new Set(initial));
  return (
    <Popover open={open} onClose={onClose} anchor={anchor} label={label} align="start" className={styles.checkPopover}>
      <CheckList
        items={items}
        chosen={chosen}
        label={label}
        empty={empty}
        onToggle={(id, on) =>
          setChosen((s) => {
            const n = new Set(s);
            if (on) n.add(id);
            else n.delete(id);
            return n;
          })
        }
      />
      <div className={styles.checkFooter}>
        {footer}
        <Button size="sm" variant="primary" loading={pending} disabled={items.length === 0} onClick={() => onApply([...chosen])}>
          {applyLabel}
        </Button>
      </div>
    </Popover>
  );
}

/** A dialog to add several people at once, such as to a team. */
export function AddPeopleDialog({
  title,
  description,
  people,
  onClose,
  onAdd,
  pending,
}: {
  title: string;
  description?: string;
  people: CheckItem[];
  onClose: () => void;
  onAdd: (ids: string[]) => void;
  pending?: boolean;
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description={description}
      width="sm"
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={pending} disabled={chosen.size === 0} onClick={() => onAdd([...chosen])}>
            {chosen.size > 1 ? `Add ${chosen.size} people` : "Add person"}
          </Button>
        </>
      }
    >
      <CheckList
        items={people}
        chosen={chosen}
        label="People"
        empty="Everyone is already on this team."
        onToggle={(id, on) =>
          setChosen((s) => {
            const n = new Set(s);
            if (on) n.add(id);
            else n.delete(id);
            return n;
          })
        }
      />
    </Dialog>
  );
}

/** The ten group colors, as a row of squares to choose from. */
export function ColorChoice({ value, onChange, name }: { value: number; onChange: (color: number) => void; name: string }) {
  return (
    <div className={styles.colors} role="radiogroup" aria-label={`${name} color`}>
      {Array.from({ length: 10 }, (_, i) => i + 1).map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={`Color ${c}`}
          className={styles.colorButton}
          onClick={() => onChange(c)}
        >
          <ColorSquare color={c} size={16} />
        </button>
      ))}
    </div>
  );
}

/** A short set of checkboxes in one wrapping line, for a form field such as a project's groups. */
export function InlineChecks({
  items,
  chosen,
  onChange,
  label,
}: {
  items: CheckItem[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  label: string;
}) {
  return (
    <div className={styles.inlineChecks} role="group" aria-label={label}>
      {items.map((item) => (
        <label key={item.id} className={styles.inlineCheck}>
          <input
            type="checkbox"
            checked={chosen.includes(item.id)}
            onChange={(e) => onChange(e.target.checked ? [...chosen, item.id] : chosen.filter((id) => id !== item.id))}
          />
          <Mark item={item} />
          <span>{item.label}</span>
          {item.meta ? <span className={styles.checkMeta}>{item.meta}</span> : null}
        </label>
      ))}
    </div>
  );
}

/** The first of the ten colors no group uses yet, for a new group or team; 1 when all are used. */
export function nextColor(used: number[]): number {
  for (let c = 1; c <= 10; c++) if (!used.includes(c)) return c;
  return 1;
}
