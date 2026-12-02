"use client";

import Link from "next/link";
import { useOptimistic, useState, useTransition } from "react";
import { dismissNotice, markAllNoticesRead, markNoticesRead } from "@/server/notices/actions";
import type { Inbox, InboxNotice } from "@/server/notices/inbox";
import { IconButton } from "@/ui/IconButton";
import { IconCheck, IconClose, IconMarkAllRead, IconNotices } from "@/ui/icons";
import { Logo } from "@/ui/Logo";
import { Popover } from "@/ui/Popover";
import { useToast } from "@/ui/Toast";
import styles from "./Notices.module.css";

type Change = { type: "read"; id: string } | { type: "dismiss"; id: string } | { type: "allRead" };

function apply(list: InboxNotice[], change: Change): InboxNotice[] {
  if (change.type === "allRead") return list.map((n) => ({ ...n, read: true }));
  if (change.type === "dismiss") return list.filter((n) => n.id !== change.id);
  return list.map((n) => (n.id === change.id ? { ...n, read: true } : n));
}

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return minutes <= 1 ? "Just now" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "Yesterday" : `${days} days ago`;
}

/** The bell in the top bar: the person's notices, newest first, each linking to its contract. */
export function NoticesButton({ slug, inbox }: { slug: string; inbox: Inbox }) {
  const [open, setOpen] = useState(false);
  const [notices, change] = useOptimistic(inbox.notices, apply);
  const [, start] = useTransition();
  const toast = useToast();
  const unread = notices.filter((n) => !n.read).length;
  // The server count covers notices beyond the ones listed; the list wins once it changes.
  const shownUnread = notices === inbox.notices ? Math.max(unread, inbox.unread) : unread;

  if (!inbox.receivesNotices) return null;

  function act(c: Change, action: () => Promise<{ ok: boolean; error?: string }>) {
    start(async () => {
      change(c);
      const r = await action();
      if (!r.ok) toast.show({ message: r.error ?? "Could not save the change. Try again.", tone: "error" });
    });
  }

  const label = shownUnread > 0 ? `Notices, ${shownUnread} unread` : "Notices";

  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      label="Notices"
      align="end"
      className={styles.panel}
      anchor={
        <span className={styles.bell}>
          <IconButton
            label={label}
            icon={<IconNotices />}
            tooltipSide="bottom"
            aria-expanded={open}
            aria-haspopup="dialog"
            data-active={open ? "" : undefined}
            onClick={() => setOpen((o) => !o)}
          />
          {shownUnread > 0 ? (
            <span className={styles.badge} aria-hidden="true">
              {shownUnread > 99 ? "99+" : shownUnread}
            </span>
          ) : null}
        </span>
      }
    >
      <div className={styles.head}>
        <h2 className={styles.title}>Notices</h2>
        {unread > 0 ? (
          <IconButton
            size="sm"
            label="Mark all read"
            icon={<IconMarkAllRead size={16} />}
            onClick={() => act({ type: "allRead" }, () => markAllNoticesRead(slug))}
          />
        ) : null}
      </div>
      {notices.length === 0 ? (
        <p className={styles.empty}>No notices. Contract deadlines appear here.</p>
      ) : (
        <ul className={styles.list}>
          {notices.map((n) => (
            <li key={n.id} className={styles.item} data-unread={n.read ? undefined : ""}>
              <span className={styles.mark}>
                <Logo name={n.clientName || n.projectName} src={n.clientLogoUrl} colorKey={n.clientId} size={20} />
              </span>
              <Link
                className={styles.text}
                href={
                  n.invoiceId
                    ? `/w/${slug}/invoices/${n.invoiceId}`
                    : `/w/${slug}/projects/${n.projectId}${n.kind.startsWith("project_") ? "" : "?tab=contract"}`
                }
                onClick={() => {
                  setOpen(false);
                  if (!n.read) act({ type: "read", id: n.id }, () => markNoticesRead(slug, [n.id]));
                }}
              >
                {n.projectName ? (
                  <span className={styles.who}>
                    {n.clientName}, {n.projectName}
                  </span>
                ) : null}
                <span className={styles.noticeTitle}>{n.title}</span>
                {n.body ? <span className={styles.body}>{n.body}</span> : null}
                <span className={styles.when}>{ago(n.createdAt)}</span>
              </Link>
              <span className={styles.itemActions}>
                {!n.read ? (
                  <IconButton
                    size="sm"
                    label="Mark read"
                    icon={<IconCheck size={16} />}
                    onClick={() => act({ type: "read", id: n.id }, () => markNoticesRead(slug, [n.id]))}
                  />
                ) : null}
                <IconButton
                  size="sm"
                  label="Dismiss notice"
                  icon={<IconClose size={16} />}
                  onClick={() => act({ type: "dismiss", id: n.id }, () => dismissNotice(slug, n.id))}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
