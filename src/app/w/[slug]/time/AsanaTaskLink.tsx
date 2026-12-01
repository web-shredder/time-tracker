"use client";

import { AsanaMark } from "@/ui/AsanaMark";
import { Tooltip } from "@/ui/Tooltip";
import styles from "./asana-picker.module.css";

/** A small Asana mark linking to an entry's task, opened in a new tab. */
export function AsanaTaskLink({ task, size = 12, placement }: { task: { gid: string; name: string }; size?: number; placement?: "dayRow" }) {
  // Pointer and key events stop here, so the link never starts a drag or opens the entry around it.
  const label = `Open Asana task ${task.name}`;
  return (
    <Tooltip label={label} wrap>
      <a
        href={`https://app.asana.com/0/0/${encodeURIComponent(task.gid)}`}
        target="_blank"
        rel="noopener noreferrer"
        className={`${styles.link} ${placement === "dayRow" ? styles.dayRowLink : ""}`}
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <AsanaMark size={size} />
      </a>
    </Tooltip>
  );
}
