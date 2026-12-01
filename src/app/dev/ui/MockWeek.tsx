"use client";

import { useMemo, useState } from "react";
import type { Entry, Labels } from "@/server/time-types";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { IconAdd, IconCopy, IconNext, IconPrevious } from "@/ui/icons";
import { Tabs } from "@/ui/Tabs";
import { WeekCalendar } from "@/app/w/[slug]/time/WeekCalendar";
import styles from "@/app/w/[slug]/time/time.module.css";

/** A sample week drawn with the real Time screen components, for the kit page. */

const DAYS = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const CAPACITIES = [480, 480, 480, 480, 480, 0, 0];
const TODAY = DAYS[0];
const NOW_MINUTES = 14 * 60 + 20;

const PROJECTS: Record<string, { name: string; clientName: string; color: number }> = {
  internal: { name: "Internal", clientName: "Example Agency", color: 10 },
  web: { name: "Website redesign", clientName: "Acme Health", color: 7 },
  seo: { name: "SEO retainer", clientName: "Northwind", color: 5 },
  paid: { name: "Paid search", clientName: "Larkspur", color: 2 },
  content: { name: "Content", clientName: "Harbor Dental", color: 9 },
  report: { name: "Monthly reporting", clientName: "Fieldstone", color: 3 },
  brand: { name: "Brand refresh", clientName: "Copperline", color: 1 },
  local: { name: "Local listings", clientName: "Pinecrest", color: 4 },
  analytics: { name: "Analytics setup", clientName: "Bluewater", color: 6 },
  email: { name: "Email program", clientName: "Orchard Lane", color: 8 },
};

const TASKS: Record<string, string> = {
  meeting: "Team meeting",
  design: "Design",
  strategy: "Strategy",
  reporting: "Reporting",
  writing: "Writing",
  dev: "Development",
  audit: "Technical audit",
  setup: "Campaign setup",
  planning: "Planning",
  account: "Account management",
};

type Row = [day: number, start: number | null, minutes: number, project: string, task: string, note?: string];

const ROWS: Row[] = [
  [0, null, 30, "internal", "meeting"],
  [0, 9 * 60, 90, "web", "design", "Homepage layout options"],
  [0, 10 * 60 + 45, 75, "seo", "strategy"],
  [0, 13 * 60, 60, "paid", "reporting"],
  [1, null, 30, "internal", "meeting"],
  [1, null, 45, "content", "writing"],
  [1, 8 * 60 + 30, 180, "web", "dev", "Navigation build"],
  [1, 13 * 60 + 30, 120, "content", "writing"],
  [1, 15 * 60 + 45, 45, "report", "reporting"],
  [2, 9 * 60, 60, "seo", "audit"],
  [2, 10 * 60 + 15, 105, "paid", "setup", "Campaign setup"],
  [2, 14 * 60, 150, "web", "design"],
  [3, 9 * 60 + 30, 30, "internal", "planning"],
  [3, 10 * 60, 240, "brand", "strategy"],
  [3, 10 * 60 + 30, 60, "local", "account"],
  [3, 15 * 60, 15, "email", "writing"],
  [4, 9 * 60, 120, "analytics", "dev"],
  [4, 11 * 60 + 30, 45, "email", "writing"],
];

export function formatMinutes(total: number) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}

export function MockWeek() {
  const [selected, setSelected] = useState(TODAY);
  const [view, setView] = useState("week");
  const [entries, setEntries] = useState<Entry[]>(() =>
    ROWS.map(([day, start, minutes, projectId, taskId, note], i) => ({
      id: `e${i}`,
      memberId: "me",
      projectId,
      taskId,
      entryDate: DAYS[day],
      minutes,
      note: note ?? "",
      start,
      end: start === null ? null : start + minutes,
    })),
  );
  const labels: Labels = { projects: PROJECTS, tasks: TASKS };
  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const e of entries) t[e.entryDate] = (t[e.entryDate] ?? 0) + e.minutes;
    return t;
  }, [entries]);
  const weekTotal = entries.reduce((s, e) => s + e.minutes, 0);
  const capacity = CAPACITIES.reduce((s, c) => s + c, 0);

  return (
    <section className={styles.screen} aria-label="Sample week">
      <header className={styles.toolbar}>
        <div className={styles.heading}>
          <h1 className={styles.title}>November 30 to December 6</h1>
        </div>
        <p className={styles.figure}>
          <span className={styles.figureValue}>{formatMinutes(weekTotal)}</span>
          <span className={styles.figureMeter} aria-hidden="true">
            <span style={{ width: `${Math.round((weekTotal / capacity) * 100)}%` }} />
          </span>
          <span className={styles.figureLabel}>
            of <span className="tabular">{formatMinutes(capacity)}</span> logged this week
          </span>
        </p>
        <div className={styles.controls}>
          <div className={styles.step}>
            <IconButton size="sm" variant="secondary" label="Previous week" icon={<IconPrevious size={16} />} />
            <Button variant="secondary" size="sm">
              Today
            </Button>
            <IconButton size="sm" variant="secondary" label="Next week" icon={<IconNext size={16} />} />
          </div>
          <div className={styles.views}>
            <Tabs
              size="sm"
              aria-label="Calendar view"
              value={view}
              onChange={setView}
              items={[
                { value: "day", label: "Day" },
                { value: "week", label: "Week" },
              ]}
            />
          </div>
          <span className={styles.spacer} />
          <IconButton size="sm" variant="secondary" label="Copy entries from last week" icon={<IconCopy size={16} />} />
          <Button variant="highlight" size="sm" icon={<IconAdd size={16} />} shortcut="N" className={styles.newEntry}>
            New entry
          </Button>
        </div>
      </header>
      <WeekCalendar
        days={DAYS}
        today={TODAY}
        nowMinutes={NOW_MINUTES}
        selected={selected}
        entries={entries}
        labels={labels}
        capacities={CAPACITIES}
        totals={totals}
        onSelectDay={setSelected}
        onCreate={() => {}}
        onOpen={() => {}}
        onChange={(entry, patch) => setEntries((list) => list.map((e) => (e.id === entry.id ? { ...e, ...patch } : e)))}
      />
    </section>
  );
}
