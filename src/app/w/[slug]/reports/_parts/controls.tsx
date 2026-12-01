"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useTransition, type ReactNode } from "react";
import { addMonths, monthOf } from "@/domain/reports/dates";
import { IconButton } from "@/ui/IconButton";
import { IconNext, IconPrevious } from "@/ui/icons";
import { Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { monthName, presetOf, presetRange, RANGE_PRESETS, type RangePreset } from "./format";
import styles from "../reports.module.css";

type Patch = Record<string, string | string[] | null>;

type QueryNav = { go: (patch: Patch, opts?: { replace?: boolean; keep?: boolean }) => void; pending: boolean };

const NavContext = createContext<QueryNav | null>(null);

/**
 * Report state lives in the URL, so a link reproduces the view. go() writes a patch into the
 * search parameters (null removes a key) and navigates; pending is true until the server has
 * rendered the new view. Unless keep is set, the entry list's page resets to the first.
 */
export function ReportQuery({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [pending, start] = useTransition();
  const go = useCallback(
    (patch: Patch, opts: { replace?: boolean; keep?: boolean } = {}) => {
      const next = new URLSearchParams(search.toString());
      if (!opts.keep) next.delete("page");
      for (const [key, value] of Object.entries(patch)) {
        next.delete(key);
        if (value === null) continue;
        for (const v of Array.isArray(value) ? value : [value]) if (v !== "") next.append(key, v);
      }
      const url = `${pathname}?${next.toString()}`;
      start(() => {
        if (opts.replace) router.replace(url, { scroll: false });
        else router.push(url, { scroll: false });
      });
    },
    [router, pathname, search],
  );
  return (
    <NavContext.Provider value={{ go, pending }}>
      <div className={styles.query} aria-busy={pending || undefined}>
        {children}
      </div>
    </NavContext.Provider>
  );
}

export function useQueryNav(): QueryNav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("useQueryNav must be used inside ReportQuery");
  return nav;
}

/** One month with previous and next: the Retainers report's period. */
export function MonthStepper({ month, today, name = "month" }: { month: string; today: string; name?: string }) {
  const { go } = useQueryNav();
  const current = monthOf(today);
  const to = (m: string) => go({ [name]: m === current ? null : m.slice(0, 7) });
  return (
    <div className={styles.stepper}>
      <IconButton size="sm" variant="secondary" label="Previous month" icon={<IconPrevious size={16} />} onClick={() => to(addMonths(month, -1))} />
      <span className={styles.stepperLabel} aria-live="polite">
        {monthName(month)}
      </span>
      <IconButton size="sm" variant="secondary" label="Next month" icon={<IconNext size={16} />} onClick={() => to(addMonths(month, 1))} />
      {month !== current ? (
        <button type="button" className={styles.textButton} onClick={() => to(current)}>
          This month
        </button>
      ) : null}
    </div>
  );
}

/** A date range with presets: the Time and Capacity reports' period. */
export function RangeControl({
  from,
  to,
  today,
  weekStartsOn,
  presets = RANGE_PRESETS.map((p) => p.value),
}: {
  from: string;
  to: string;
  today: string;
  weekStartsOn: 0 | 1;
  presets?: RangePreset[];
}) {
  const { go } = useQueryNav();
  const preset = presetOf(from, to, today, weekStartsOn);
  return (
    <div className={styles.range}>
      <Select
        size="sm"
        aria-label="Date range"
        className={styles.rangeSelect}
        value={preset}
        options={RANGE_PRESETS.filter((p) => presets.includes(p.value))}
        onChange={(e) => {
          const value = e.target.value as RangePreset;
          if (value === "custom") go({ from, to, preset: "custom" });
          else go({ ...presetRange(value, today, weekStartsOn), preset: null });
        }}
      />
      {preset === "custom" ? (
        <span className={styles.dates}>
          <Input
            type="date"
            aria-label="First day"
            className={styles.dateInput}
            value={from}
            max={to}
            onChange={(e) => e.target.value && go({ from: e.target.value })}
          />
          <span className={styles.faint}>to</span>
          <Input
            type="date"
            aria-label="Last day"
            className={styles.dateInput}
            value={to}
            min={from}
            onChange={(e) => e.target.value && go({ to: e.target.value })}
          />
        </span>
      ) : null}
    </div>
  );
}

/** A range of months: the Efficiency report's period. */
export function MonthRangeControl({ fromMonth, toMonth, today }: { fromMonth: string; toMonth: string; today: string }) {
  const { go } = useQueryNav();
  const current = monthOf(today);
  const presets = [
    { value: "3", label: "Last 3 months" },
    { value: "6", label: "Last 6 months" },
    { value: "12", label: "Last 12 months" },
    { value: "year", label: "This year" },
  ];
  const presetFor = (value: string) =>
    value === "year" ? { from: `${today.slice(0, 4)}-01-01`, to: current } : { from: addMonths(current, -(Number(value) - 1)), to: current };
  const selected = presets.find((p) => {
    const r = presetFor(p.value);
    return r.from === fromMonth && r.to === toMonth;
  })?.value;
  return (
    <div className={styles.range}>
      <Select
        size="sm"
        aria-label="Months"
        className={styles.rangeSelect}
        value={selected ?? "custom"}
        options={[...presets, { value: "custom", label: "Custom" }]}
        onChange={(e) => {
          if (e.target.value === "custom") {
            go({ from: fromMonth.slice(0, 7), to: toMonth.slice(0, 7), months: "custom" });
            return;
          }
          const r = presetFor(e.target.value);
          go({ from: r.from.slice(0, 7), to: r.to.slice(0, 7), months: null });
        }}
      />
      {!selected ? (
        <span className={styles.dates}>
          <Input
            type="month"
            aria-label="First month"
            className={styles.dateInput}
            value={fromMonth.slice(0, 7)}
            max={toMonth.slice(0, 7)}
            onChange={(e) => e.target.value && go({ from: e.target.value })}
          />
          <span className={styles.faint}>to</span>
          <Input
            type="month"
            aria-label="Last month"
            className={styles.dateInput}
            value={toMonth.slice(0, 7)}
            min={fromMonth.slice(0, 7)}
            onChange={(e) => e.target.value && go({ to: e.target.value })}
          />
        </span>
      ) : null}
    </div>
  );
}

type GroupOption = { id: string; name: string; archived?: boolean };

/**
 * Filters by team (URL key "team"), project group ("pgroup") and task group ("taskgroup"), one
 * each. A filter shows only when the workspace has groups of that kind. Each narrows the report:
 * the server turns a group into its people, projects or tasks and keeps the person's own access.
 */
export function GroupFilters({
  teams,
  projectGroups,
  taskGroups,
  value,
}: {
  teams?: GroupOption[];
  projectGroups?: GroupOption[];
  taskGroups?: GroupOption[];
  value: { team?: string; pgroup?: string; taskgroup?: string };
}) {
  const { go } = useQueryNav();
  const select = (key: "team" | "pgroup" | "taskgroup", label: string, all: string, list: GroupOption[] | undefined) => {
    if (!list || list.length === 0) return null;
    const current = value[key] ?? "";
    const shown = list.filter((g) => !g.archived || g.id === current);
    return (
      <Select
        size="sm"
        aria-label={label}
        className={key === "pgroup" ? styles.filter : styles.filterNarrow}
        value={current}
        options={[{ value: "", label: all }, ...shown.map((g) => ({ value: g.id, label: g.archived ? `${g.name} (archived)` : g.name }))]}
        onChange={(e) => go({ [key]: e.target.value || null })}
      />
    );
  };
  return (
    <>
      {select("team", "Team", "All teams", teams)}
      {select("pgroup", "Project group", "All project groups", projectGroups)}
      {select("taskgroup", "Task group", "All task groups", taskGroups)}
    </>
  );
}
