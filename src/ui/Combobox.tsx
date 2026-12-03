"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { controlClass } from "./Field";
import { IconAdd, IconCheck, IconChevronsUpDown } from "./icons";
import styles from "./Combobox.module.css";

export type ComboboxOption = {
  value: string;
  label: string;
  group?: string;
  /** A 16px mark before the label, such as the client's logo. Also shown on the selected value. */
  leading?: ReactNode;
  /** Text read with the option and, with `details`, shown under the list while the option is active. */
  description?: string;
  /** Short faint text at the end of the option, such as its group in a filtered list. */
  meta?: string;
  /** A unique key when one value is listed twice, such as a task under Recent and under its group. */
  key?: string;
};

export type ComboboxProps = {
  options: ComboboxOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  /** Accessible name when the combobox is not inside a Field. */
  "aria-label"?: string;
  /** Text shown when no option matches. */
  emptyText?: string;
  /** false hides the selected option's group name inside the input, for narrow fields. */
  showGroup?: boolean;
  /** Replaces the label and group filter. Returns the options to show, in order. */
  filter?: (options: ComboboxOption[], query: string) => ComboboxOption[];
  /**
   * "columns" lays the groups out in two columns on wide screens, after a first group that spans
   * both (such as Recent). Arrow keys still move down each column, then to the next.
   */
  layout?: "list" | "columns";
  /** Shows the active option's description in a footer under the list. */
  details?: boolean;
  /** With layout "columns", the group that spans both columns, such as "Recent". */
  fullWidthGroup?: string;
  /**
   * An action listed after the options, such as "New project" or "Create client Acme". It stays at
   * the end while the person types; label returns null to hide it for a query.
   */
  action?: { label: (query: string) => string | null; onSelect: (query: string) => void; icon?: ReactNode };
};

const ACTION_VALUE = "\u0000action";

/** Fields narrower than this (px) show the selected label without its group name. */
const NARROW_FIELD = 280;

/** Case-insensitive substring match on the label, or on the group name. */
export function filterOptions(options: ComboboxOption[], query: string): ComboboxOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return options.filter(
    (o) => o.label.toLowerCase().includes(q) || (o.group ? o.group.toLowerCase().includes(q) : false),
  );
}

export type Section = { group: string | undefined; items: { option: ComboboxOption; index: number }[] };

/** Groups filtered options in first-seen order and gives each a flat index for keyboard movement. */
export function groupOptions(options: ComboboxOption[]): Section[] {
  const sections: Section[] = [];
  const byGroup = new Map<string | undefined, Section>();
  for (const option of options) {
    let section = byGroup.get(option.group);
    if (!section) {
      section = { group: option.group, items: [] };
      byGroup.set(option.group, section);
      sections.push(section);
    }
    section.items.push({ option, index: -1 });
  }
  let i = 0;
  for (const s of sections) for (const item of s.items) item.index = i++;
  return sections;
}

type Block = { column: boolean; sections: Section[] };

/**
 * Where the open list sits. `at` is set when the list is in the top layer: its left edge, its
 * top edge (or, opening upward, its bottom edge measured from the viewport's bottom) and the
 * field's width, all in viewport pixels.
 */
type Place = { shift: number; up: boolean; listMax: number | null; at: { left: number; y: number; fieldWidth: number } | null };

const sameAt = (a: Place["at"], b: Place["at"]) =>
  a === b || (!!a && !!b && a.left === b.left && a.y === b.y && a.fieldWidth === b.fieldWidth);

/**
 * The list's blocks. A plain list is one block. With layout "columns", ungrouped sections and the
 * full-width group come first, then the other groups split into two columns with about the same
 * height (a heading counts as most of a row); the first column takes the extra group on a tie.
 * Sections keep their order, so arrow keys go down the first column, then the second.
 */
export function arrange(sections: Section[], layout: "list" | "columns", fullWidthGroup?: string): Block[] {
  if (layout !== "columns") return [{ column: false, sections }];
  const spans = (s: Section) => !s.group || s.group === fullWidthGroup;
  const head = sections.filter(spans);
  const rest = sections.filter((s) => !spans(s));
  if (rest.length < 2) return [{ column: false, sections }];
  const weight = (list: Section[]) => list.reduce((w, s) => w + s.items.length + 0.8, 0);
  let split = 1;
  let best = Infinity;
  for (let k = 1; k < rest.length; k++) {
    const tallest = Math.max(weight(rest.slice(0, k)), weight(rest.slice(k)));
    if (tallest < best) {
      best = tallest;
      split = k;
    }
  }
  if (weight(rest.slice(0, split)) < weight(rest.slice(split)) && split + 1 < rest.length) {
    const alt = Math.max(weight(rest.slice(0, split + 1)), weight(rest.slice(split + 1)));
    if (alt <= best) split++;
  }
  return [
    { column: false, sections: head },
    { column: true, sections: rest.slice(0, split) },
    { column: true, sections: rest.slice(split) },
  ];
}

export function Combobox({
  options,
  value,
  onChange,
  placeholder,
  id,
  disabled,
  emptyText = "No matches",
  showGroup = true,
  filter = filterOptions,
  layout = "list",
  details = false,
  fullWidthGroup,
  action,
  ...aria
}: ComboboxProps) {
  const autoId = useId();
  const inputId = id ?? `combobox-${autoId}`;
  const listId = `${inputId}-list`;
  const selected = options.find((o) => o.value === value) ?? null;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLSpanElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The selected option's group name is drawn at the input's right end. Its natural width becomes
  // the input's right padding (capped at 35% in CSS), so the label ends before the group name. In
  // a field narrower than NARROW_FIELD the group name is left out and the label takes the width.
  const [groupWidth, setGroupWidth] = useState(0);
  const [narrow, setNarrow] = useState(false);
  // Places the open list inside the viewport: left when it would pass the right edge, above the
  // field when it does not fit below and there is more room above. `at` is the list's place in
  // the viewport when it is shown in the top layer (see the effect below).
  const [place, setPlace] = useState<Place>({ shift: 0, up: false, listMax: null, at: null });

  const matches = useMemo(() => filter(options, query), [options, query, filter]);
  const actionLabel = action?.label(query.trim()) ?? null;
  const sections = useMemo(
    () =>
      groupOptions(
        actionLabel
          ? [...matches, { value: ACTION_VALUE, key: ACTION_VALUE, label: actionLabel, group: "\u0000", leading: action?.icon ?? <IconAdd size={16} /> }]
          : matches,
      ),
    [matches, actionLabel, action?.icon],
  );
  const flat = useMemo(() => sections.flatMap((s) => s.items.map((i) => i.option)), [sections]);
  const activeOption = open ? flat[active] : undefined;
  const optionId = (index: number) => `${inputId}-opt-${index}`;

  // The open list is shown in the browser's top layer (the Popover API), so no ancestor can clip
  // it: a calendar panel or a long dialog that scrolls would otherwise cut the list off at its
  // edge. It stays in place in the DOM, so focus, "inside the panel" checks and dialog styles
  // still apply. A browser without the Popover API keeps the list positioned under its field.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel || typeof panel.showPopover !== "function") return;
    // Set here and not in the markup, so a browser without the API gets none of its styles.
    panel.popover = "manual";
    panel.dataset.top = "";
    try {
      panel.showPopover();
    } catch {
      delete panel.dataset.top;
      return;
    }
    return () => {
      delete panel.dataset.top;
      try {
        panel.hidePopover();
      } catch {
        // Already hidden, or removed from the page.
      }
    };
  }, [open]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const field = panel.parentElement!;
    const margin = 8;
    const gap = 8;
    const inTopLayer = panel.dataset.top !== undefined;
    /** Where the list goes in the viewport, for a list of `width` that opens `up` or down. */
    const position = (width: number, up: boolean): Place["at"] => {
      if (!inTopLayer) return null;
      const root = field.getBoundingClientRect();
      const left = Math.max(margin, Math.min(root.left, window.innerWidth - margin - width));
      return { left, y: up ? window.innerHeight - root.top + gap : root.bottom + gap, fieldWidth: root.width };
    };
    const root = field.getBoundingClientRect();
    // In the top layer the list is at least as wide as its field, which CSS learns from this pass.
    const width = Math.max(panel.offsetWidth, inTopLayer ? root.width : 0);
    const height = panel.offsetHeight;
    const overflow = root.left + width - (window.innerWidth - margin);
    const shift = overflow > 0 ? Math.max(-root.left + margin, -overflow) : 0;
    const below = window.innerHeight - root.bottom - margin;
    const above = root.top - margin;
    const up = height > below && above > below;
    // When the list does not fit the side it opens on, it scrolls inside that space.
    const space = up ? above : below;
    const chrome = height - (listRef.current?.offsetHeight ?? 0);
    const listMax = height > space ? Math.max(120, Math.floor(space - chrome)) : null;
    const at = position(width, up);
    setPlace((p) => (p.shift === shift && p.up === up && p.listMax === listMax && sameAt(p.at, at) ? p : { shift, up, listMax, at }));
    if (!inTopLayer) return;
    // The list follows its field when the page or a panel around the field scrolls or resizes.
    const follow = (e: Event) => {
      if (e.target instanceof Node && panel.contains(e.target)) return;
      setPlace((p) => {
        const next = position(Math.max(panel.offsetWidth, field.getBoundingClientRect().width), p.up);
        return sameAt(p.at, next) ? p : { ...p, at: next };
      });
    };
    window.addEventListener("resize", follow);
    window.addEventListener("scroll", follow, true);
    return () => {
      window.removeEventListener("resize", follow);
      window.removeEventListener("scroll", follow, true);
    };
  }, [open, sections.length]);

  const wantsGroup = Boolean(selected?.group) && !open && showGroup;
  const groupText = wantsGroup && !narrow ? (selected?.group ?? "") : "";
  useLayoutEffect(() => {
    const w = groupText ? Math.ceil(groupRef.current?.scrollWidth ?? 0) : 0;
    setGroupWidth((x) => (x === w ? x : w));
  }, [groupText]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!wantsGroup || !root) return;
    const measure = () => setNarrow(root.offsetWidth < NARROW_FIELD);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [wantsGroup]);

  function openList(nextQuery: string) {
    setQuery(nextQuery);
    setOpen(true);
    const nextFlat = filter(options, nextQuery);
    const selectedIndex = nextQuery ? -1 : nextFlat.findIndex((o) => o.value === value);
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
  }

  function close() {
    setOpen(false);
    setQuery("");
    // The next open measures the list at its natural height again.
    setPlace({ shift: 0, up: false, listMax: null, at: null });
  }

  function choose(option: ComboboxOption) {
    if (option.value === ACTION_VALUE) {
      const q = query.trim();
      close();
      action?.onSelect(q);
      return;
    }
    onChange(option.value);
    close();
  }

  function scrollTo(index: number) {
    const el = listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(optionId(index))}`);
    el?.scrollIntoView?.({ block: "nearest" });
  }

  function move(delta: number) {
    if (!open) {
      openList("");
      return;
    }
    if (flat.length === 0) return;
    const next = (active + delta + flat.length) % flat.length;
    setActive(next);
    scrollTo(next);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(-1);
        break;
      case "Home":
        if (open && flat.length) {
          e.preventDefault();
          setActive(0);
          scrollTo(0);
        }
        break;
      case "End":
        if (open && flat.length) {
          e.preventDefault();
          setActive(flat.length - 1);
          scrollTo(flat.length - 1);
        }
        break;
      case "Enter":
        if (open) {
          e.preventDefault();
          if (activeOption) choose(activeOption);
        }
        break;
      case "Escape":
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        break;
      case "Tab":
        if (open) close();
        break;
    }
  }

  function renderSection(section: Section) {
    const headingId = `${inputId}-group-${section.items[0].index}`;
    const items = section.items.map(({ option, index }) => (
      <div
        key={option.key ?? option.value}
        id={optionId(index)}
        role="option"
        aria-selected={index === active}
        aria-describedby={option.description ? `${optionId(index)}-desc` : undefined}
        data-current={option.value === value ? "" : undefined}
        data-action={option.value === ACTION_VALUE ? "" : undefined}
        className={styles.option}
        onMouseMove={() => index !== active && setActive(index)}
        onClick={() => choose(option)}
      >
        {option.leading ? <span className={styles.optionLeading}>{option.leading}</span> : null}
        <span className={styles.optionLabel}>{option.label}</span>
        {option.description ? (
          <span id={`${optionId(index)}-desc`} className="visually-hidden">
            {option.description}
          </span>
        ) : null}
        {option.meta ? <span className={styles.optionMeta}>{option.meta}</span> : null}
        {option.value === value ? (
          <IconCheck className={styles.check} />
        ) : null}
      </div>
    ));
    return section.group && section.group !== "\u0000" ? (
      <div key={headingId} role="group" aria-labelledby={headingId} className={styles.section} >
        <div id={headingId} className={styles.heading} role="presentation">
          {section.group}
        </div>
        {items}
      </div>
    ) : (
      <div key={headingId} role="group" className={styles.section} >
        {items}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={styles.root}
      data-leading={selected?.leading && !open ? "" : undefined}
      data-group={groupText ? "" : undefined}
      style={groupText ? ({ "--group-w": `${groupWidth}px` } as CSSProperties) : undefined}
    >
      {selected?.leading && !open ? <span className={styles.leading}>{selected.leading}</span> : null}
      <input
        id={inputId}
        className={`${controlClass} ${styles.input}`}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeOption ? optionId(active) : undefined}
        aria-describedby={aria["aria-describedby"]}
        aria-invalid={aria["aria-invalid"]}
        aria-label={aria["aria-label"]}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        placeholder={selected ? (open ? selected.label : undefined) : placeholder}
        value={open ? query : (selected?.label ?? "")}
        onChange={(e) => openList(e.target.value)}
        onKeyDown={onKeyDown}
        onClick={() => (open ? close() : openList(""))}
        onBlur={close}
      />
      {groupText ? (
        <span ref={groupRef} className={styles.group}>
          {groupText}
        </span>
      ) : null}
      <IconChevronsUpDown className={styles.chevron} />
      <div
        ref={panelRef}
        className={`${styles.panel} glass-menu`}
        data-layout={layout}
        data-up={place.up ? "" : undefined}
        style={
          {
            ...(place.shift ? { "--shift": `${place.shift}px` } : {}),
            ...(place.listMax ? { "--list-max": `${place.listMax}px` } : {}),
            ...(place.at ? { "--at-left": `${place.at.left}px`, "--at-y": `${place.at.y}px`, "--field-w": `${place.at.fieldWidth}px` } : {}),
          } as CSSProperties
        }
        hidden={!open}
        onMouseDown={(e) => e.preventDefault()}
      >
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={aria["aria-label"]}
        className={styles.list}
      >
        {open && matches.length === 0 ? <div className={styles.empty}>{emptyText}</div> : null}
        {open
          ? arrange(sections, layout, fullWidthGroup).map((block, blockIndex) =>
              block.column ? (
                <div key={`column-${blockIndex}`} className={styles.column}>
                  {block.sections.map(renderSection)}
                </div>
              ) : (
                block.sections.map(renderSection)
              ),
            )
          : null}
      </div>
      {details && open && activeOption?.description ? (
        <div className={styles.details} aria-hidden="true">
          <span className={styles.detailsName}>{activeOption.label}</span>
          {activeOption.description}
        </div>
      ) : null}
      </div>
    </div>
  );
}
