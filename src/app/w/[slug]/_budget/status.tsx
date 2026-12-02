"use client";

// A fixed-fee or hourly project's budget status, written the same way in the Projects report, on
// the project page and in the Projects list: an icon and a word, the icon in the status tone.

import type { ReactNode } from "react";
import { PROJECT_STATUS_WORDS as W, type ProjectStatus } from "@/domain/reports/projects";
import { IconEnding, IconNoHours, IconNotStarted, IconOnTrack, IconOver, IconProjectedOver } from "@/ui/icons";
import styles from "../reports/reports.module.css";

export const PROJECT_STATUS: Record<ProjectStatus, { word: string; icon: ReactNode; tone: string }> = {
  over: { word: W.over, icon: <IconOver size={16} />, tone: styles.toneOver },
  projected_over: { word: W.projected_over, icon: <IconProjectedOver size={16} />, tone: styles.toneProjected },
  past_end: { word: W.past_end, icon: <IconEnding size={16} />, tone: styles.toneProjected },
  no_budget: { word: W.no_budget, icon: <IconNoHours size={16} />, tone: styles.toneUnder },
  on_track: { word: W.on_track, icon: <IconOnTrack size={16} />, tone: styles.toneOk },
  not_started: { word: W.not_started, icon: <IconNotStarted size={16} />, tone: styles.toneUnder },
};

export function ProjectStatusLabel({ status }: { status: ProjectStatus }) {
  const s = PROJECT_STATUS[status];
  return (
    <span className={`${styles.status} ${s.tone}`}>
      {s.icon}
      <span>{s.word}</span>
    </span>
  );
}

/** "Total fee" for a fixed-fee project, "Cap" for an hourly one. */
export function feeWord(type: string): "Total fee" | "Cap" {
  return type === "hourly" ? "Cap" : "Total fee";
}

/** Where fee per hour worked takes its fee from, as the label beside the figure. */
export function feeSourceWord(source: string): string {
  switch (source) {
    case "total_fee":
      return "Total fee";
    case "billed":
      return "Billed";
    case "rate":
      return "At rate";
    case "mixed":
      return "Billed and at rate";
    default:
      return "";
  }
}
