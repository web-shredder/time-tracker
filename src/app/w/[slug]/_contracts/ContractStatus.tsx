import type { ReactNode } from "react";
import { STATUS_WORDS, type ContractStatus as Status } from "@/domain/contracts";
import { IconEnded, IconEnding, IconNoticeSoon, IconOnTrack, IconOver, IconRenew } from "@/ui/icons";
import styles from "./contracts.module.css";

const ICONS: Record<Status, ReactNode> = {
  active: <IconOnTrack size={16} />,
  notice_due_soon: <IconNoticeSoon size={16} />,
  notice_overdue: <IconOver size={16} />,
  ending_soon: <IconEnding size={16} />,
  expired: <IconEnded size={16} />,
  auto_renews: <IconRenew size={16} />,
};

/** A contract's status as an icon and a short word, colored by urgency. */
export function ContractStatus({ status, iconOnly = false, compact = false }: { status: Status; iconOnly?: boolean; compact?: boolean }) {
  return (
    <span
      className={`${styles.status} ${compact ? styles.compact : ""}`}
      data-status={status}
      title={iconOnly ? STATUS_WORDS[status] : undefined}
    >
      {ICONS[status]}
      {iconOnly ? <span className="visually-hidden">{STATUS_WORDS[status]}</span> : <span>{STATUS_WORDS[status]}</span>}
    </span>
  );
}
