"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  IconCheck,
  IconChevronsUpDown,
  IconClients,
  IconProjects,
  IconReports,
  IconSettings,
  IconSignOut,
  IconTasks,
  IconTeam,
  IconTime,
} from "./icons";
import { brand } from "@/brand/config";
import { Avatar } from "./Avatar";
import { Logo } from "./Logo";
import styles from "./Shell.module.css";

export type ShellRole = "owner" | "admin" | "manager" | "member";
export type ShellWorkspace = { name: string; slug: string; logoUrl?: string | null };
export type ShellSection = "time" | "reports" | "projects" | "clients" | "tasks" | "team" | "settings";

export type ShellProps = {
  workspace: ShellWorkspace;
  workspaces: ShellWorkspace[];
  user: { name: string; email: string; avatarUrl?: string | null };
  role: ShellRole;
  /** Shown in the middle of the top bar. The running timer goes here. */
  timer?: ReactNode;
  /** The timer's item at the end of the phone bottom bar, drawn with the bar's item class. */
  timerBottom?: (itemClassName: string) => ReactNode;
  /** Controls placed before the account menu, such as the assistant button. */
  topEndExtra?: ReactNode;
  /** Personal settings in the account menu, above Sign out, drawn with the menu's item class. */
  accountItems?: (itemClassName: string) => ReactNode;
  /** A panel docked on the right of the content (the assistant), shown when asideOpen. */
  aside?: ReactNode;
  asideOpen?: boolean;
  /** Overrides the section matched from the URL. */
  current?: ShellSection;
  /** Runs in the browser just before the sign-out request, such as clearing stored conversations. */
  beforeSignOut?: () => void;
  /** Shown at the top of the content column on every screen, such as a scheduled deletion. */
  banner?: ReactNode;
  /** Server action or URL for Sign out. Defaults to a POST to /auth/sign-out. */
  signOutAction?: string | ((formData: FormData) => void | Promise<void>);
  children: ReactNode;
};

type NavItem = { section: ShellSection; label: string; icon: ReactNode; minRole: ShellRole };

const RANK: Record<ShellRole, number> = { member: 0, manager: 1, admin: 2, owner: 3 };

const NAV: NavItem[] = [
  { section: "time", label: "Time", icon: <IconTime className={styles.icon} />, minRole: "member" },
  { section: "reports", label: "Reports", icon: <IconReports className={styles.icon} />, minRole: "member" },
  { section: "projects", label: "Projects", icon: <IconProjects className={styles.icon} />, minRole: "member" },
  { section: "clients", label: "Clients", icon: <IconClients className={styles.icon} />, minRole: "manager" },
  { section: "tasks", label: "Tasks", icon: <IconTasks className={styles.icon} />, minRole: "manager" },
  { section: "team", label: "Team", icon: <IconTeam className={styles.icon} />, minRole: "manager" },
  { section: "settings", label: "Settings", icon: <IconSettings className={styles.icon} />, minRole: "manager" },
];

export function navItemsFor(role: ShellRole): ShellSection[] {
  return NAV.filter((i) => RANK[role] >= RANK[i.minRole]).map((i) => i.section);
}

export function Shell({
  workspace,
  workspaces,
  user,
  role,
  timer,
  timerBottom,
  topEndExtra,
  accountItems,
  aside,
  asideOpen = false,
  current,
  signOutAction = "/auth/sign-out",
  beforeSignOut,
  banner,
  children,
}: ShellProps) {
  const pathname = usePathname();
  const base = `/w/${workspace.slug}`;
  const items = NAV.filter((i) => RANK[role] >= RANK[i.minRole]);
  const active =
    current ?? items.find((i) => pathname === `${base}/${i.section}` || pathname?.startsWith(`${base}/${i.section}/`))?.section;

  return (
    <div className={styles.app} data-aside={aside && asideOpen ? "" : undefined}>
      <div className={styles.ground} aria-hidden="true">
        <span className={styles.shapeA} />
        <span className={styles.shapeB} />
      </div>

      <header className={styles.topBar}>
        <div className={styles.topStart}>
          <Link href={`${base}/time`} className={styles.brand} aria-label={`${brand.name}, Time`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={brand.markUrl} alt="" width={20} height={20} />
            <span className={styles.brandName}>{brand.name}</span>
          </Link>
          <span className={styles.divider} aria-hidden="true" />
          <Menu
            align="start"
            label="Switch workspace"
            triggerClass={styles.switcher}
            trigger={
              <>
                <Logo name={workspace.name} colorKey={workspace.slug} src={workspace.logoUrl} size={20} />
                <span className={styles.workspaceName}>{workspace.name}</span>
                <IconChevronsUpDown className={styles.chevron} />
              </>
            }
          >
            <div className={styles.menuHeading}>Workspaces</div>
            {workspaces.map((w) => (
              <Link
                key={w.slug}
                href={`/w/${w.slug}/time`}
                role="menuitemradio"
                aria-checked={w.slug === workspace.slug}
                className={styles.menuItem}
              >
                <Logo name={w.name} colorKey={w.slug} src={w.logoUrl} size={20} />
                <span className={styles.menuLabel}>{w.name}</span>
                {w.slug === workspace.slug ? <IconCheck className={styles.check} /> : null}
              </Link>
            ))}
          </Menu>
        </div>

        {timer ? <div className={styles.timer}>{timer}</div> : null}

        <div className={styles.topEnd}>
          {topEndExtra}
          <Menu
            align="end"
            label="Account"
            triggerClass={styles.accountButton}
            trigger={<Avatar name={user.name} src={user.avatarUrl} size={24} className={styles.avatar} />}
          >
            <div className={styles.menuIdentity}>
              <Avatar name={user.name} src={user.avatarUrl} size={32} />
              <span className={styles.menuWho}>
                <span className={styles.menuName}>{user.name}</span>
                <span className={styles.menuEmail}>{user.email}</span>
              </span>
            </div>
            {accountItems ? accountItems(styles.menuItem) : null}
            <form action={signOutAction} method={typeof signOutAction === "string" ? "post" : undefined} onSubmit={() => beforeSignOut?.()}>
              <button type="submit" role="menuitem" className={styles.menuItem}>
                <IconSignOut size={16} className={styles.menuIcon} />
                <span className={styles.menuLabel}>Sign out</span>
              </button>
            </form>
          </Menu>
        </div>
      </header>

      <nav className={styles.nav} aria-label="Main">
        <ul className={styles.navList}>
          {items.map((item) => (
            <li key={item.section}>
              <Link
                href={`${base}/${item.section}`}
                className={styles.navLink}
                aria-current={active === item.section ? "page" : undefined}
              >
                {item.icon}
                <span>{item.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <main className={styles.main}>
        <div className={styles.content}>
          {banner}
          {children}
        </div>
      </main>

      {aside && asideOpen ? <div className={styles.aside}>{aside}</div> : null}

      <nav className={styles.bottomBar} aria-label="Main">
        {items.map((item) => (
          <Link
            key={item.section}
            href={`${base}/${item.section}`}
            className={styles.bottomLink}
            aria-current={active === item.section ? "page" : undefined}
          >
            {item.icon}
            <span>{item.label}</span>
          </Link>
        ))}
        {timerBottom ? timerBottom(styles.bottomLink) : null}
      </nav>
    </div>
  );
}

function Menu({
  label,
  trigger,
  triggerClass,
  align,
  children,
}: {
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  align: "start" | "end";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    items()[0]?.focus();
    function onPointer(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const list = items();
      const index = list.indexOf(document.activeElement as HTMLElement);
      const next = (index + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={styles.menuRoot} ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={triggerClass}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger}
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className={`${styles.menu} ${align === "end" ? styles.menuEnd : ""} glass-menu`}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('[role^="menuitem"]')) setOpen(false);
          }}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
