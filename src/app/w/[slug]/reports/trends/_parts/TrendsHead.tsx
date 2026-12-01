"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { RANGE_KEYS, RANGE_LABELS, type RangeKey } from "@/domain/trends/range";
import type { Role } from "@/lib/session";
import { Select } from "@/ui/Select";
import { Tabs } from "@/ui/Tabs";
import { useQueryNav } from "../../_parts/controls";
import styles from "../../reports.module.css";
import own from "../trends.module.css";

const SCREENS = [
  { key: "agency", label: "Agency", manager: true },
  { key: "clients", label: "Clients", manager: true },
  { key: "team", label: "Team", manager: false },
] as const;

export type TrendScreen = (typeof SCREENS)[number]["key"];

/**
 * The head of a Trends screen: the title and its period, the three screens as a segmented row
 * of links (a member sees Team only), and the range. The range and, on Team, the bucket are
 * kept in the URL; the screen links keep the range.
 */
export function TrendsHead({
  slug,
  screen,
  role,
  title,
  meta,
  range,
  bucket,
  extra,
}: {
  slug: string;
  screen: TrendScreen;
  role: Role;
  title: string;
  meta: ReactNode;
  range: RangeKey;
  bucket?: "month" | "week";
  /** Controls placed before the period, such as a group filter. */
  extra?: ReactNode;
}) {
  const { go } = useQueryNav();
  const screens = SCREENS.filter((s) => !s.manager || role !== "member");
  const query = range === "12" ? "" : `?range=${range}`;
  return (
    <header className={styles.head}>
      <div className={styles.titleBlock}>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.meta}>{meta}</p>
      </div>
      <div className={styles.controls}>
        {screens.length > 1 ? (
          <nav className={own.trendNav} aria-label="Trends">
            {screens.map((s) => (
              <Link
                key={s.key}
                href={`/w/${slug}/reports/trends/${s.key}${query}`}
                className={own.trendNavLink}
                aria-current={s.key === screen ? "page" : undefined}
              >
                {s.label}
              </Link>
            ))}
          </nav>
        ) : null}
        {extra}
        {bucket ? (
          <Tabs
            size="sm"
            aria-label="Period"
            value={bucket}
            onChange={(v) => go({ bucket: v === "week" ? "week" : null })}
            items={[
              { value: "month", label: "Months" },
              { value: "week", label: "13 weeks" },
            ]}
          />
        ) : null}
        {bucket !== "week" ? (
          <Select
            size="sm"
            aria-label="Range"
            className={own.rangeSelect}
            value={range}
            options={RANGE_KEYS.map((k) => ({ value: k, label: RANGE_LABELS[k] }))}
            onChange={(e) => go({ range: e.target.value === "12" ? null : e.target.value })}
          />
        ) : null}
      </div>
    </header>
  );
}
