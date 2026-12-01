"use client";

// The command menu: Cmd or Ctrl plus K, or the search button in the top bar. With an empty query
// it lists the actions the person's role allows and recent places; typing finds clients,
// projects, people, tasks, teams, project groups and reports, and offers "Create project" and "Create client" with the
// typed name. Projects the person logs to are matched in the browser at once; the rest come from
// one server search a moment later.

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Role } from "@/lib/session";
import { matchScore, rankResults } from "@/domain/search";
import { commandIndex, searchWorkspace, type SearchHit } from "@/server/search";
import type { PickerProject } from "@/server/time-types";
import { Avatar } from "@/ui/Avatar";
import { IconButton } from "@/ui/IconButton";
import {
  IconAdd,
  IconAssistant,
  IconClients,
  IconInvite,
  IconPlay,
  IconProjects,
  IconReports,
  IconSearch,
  IconTasks,
  IconTime,
} from "@/ui/icons";
import { ColorSquare } from "@/ui/GroupTag";
import { Logo } from "@/ui/Logo";
import { useCreate } from "../_create/CreateProvider";
import { useAssistant } from "../assistant/AssistantProvider";
import { useTimer } from "../timer/Timer";
import styles from "./CommandMenu.module.css";

type Item = {
  key: string;
  kind: "action" | SearchHit["kind"];
  id: string;
  label: string;
  detail?: string;
  archived?: boolean;
  icon: ReactNode;
  run: () => void;
  /** Kept in recent places when chosen. */
  place?: SearchHit;
};

const RECENT_KEY = "command-recent";
const MAX_RECENT = 5;

function readRecent(slug: string): SearchHit[] {
  try {
    const raw = window.localStorage.getItem(`${RECENT_KEY}:${slug}`);
    const list = raw ? (JSON.parse(raw) as SearchHit[]) : [];
    return Array.isArray(list) ? list.filter((h) => h && typeof h.href === "string" && h.href.startsWith(`/w/${slug}/`)).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function writeRecent(slug: string, hit: SearchHit) {
  try {
    const list = [hit, ...readRecent(slug).filter((h) => !(h.kind === hit.kind && h.id === hit.id))].slice(0, MAX_RECENT);
    window.localStorage.setItem(`${RECENT_KEY}:${slug}`, JSON.stringify(list));
  } catch {
    // Recent places are a convenience; without storage the menu still works.
  }
}

const KIND_ICON: Record<SearchHit["kind"], ReactNode> = {
  client: <IconClients size={16} />,
  project: <IconProjects size={16} />,
  person: <IconInvite size={16} />,
  task: <IconTasks size={16} />,
  team: <IconInvite size={16} />,
  group: <IconProjects size={16} />,
  report: <IconReports size={16} />,
};

const GROUP_TITLE: Record<Item["kind"], string> = {
  action: "Actions",
  project: "Projects",
  client: "Clients",
  person: "People",
  task: "Tasks",
  team: "Teams",
  group: "Project groups",
  report: "Reports",
};

function hitIcon(hit: SearchHit): ReactNode {
  if (hit.kind === "project" || hit.kind === "client") return <Logo name={hit.kind === "project" ? hit.detail || hit.label : hit.label} src={hit.logoUrl} size={16} />;
  if (hit.kind === "person") return <Avatar name={hit.label} src={hit.avatarUrl} size={20} />;
  if ((hit.kind === "team" || hit.kind === "group") && hit.color) return <ColorSquare color={hit.color} size={12} />;
  return KIND_ICON[hit.kind];
}

type CommandApi = { open: () => void; close: () => void; toggle: () => void; isOpen: boolean };
const CommandContext = createContext<CommandApi | null>(null);

export function useCommandMenu(): CommandApi | null {
  return useContext(CommandContext);
}

const noSubscribe = () => () => {};

/** The top bar's search button, with the shortcut in its tooltip. */
export function CommandButton() {
  const api = useCommandMenu();
  const shortcut = useSyncExternalStore(
    noSubscribe,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"),
    () => "Ctrl K",
  );
  if (!api) return null;
  return (
    <IconButton
      label="Search and commands"
      icon={<IconSearch />}
      shortcut={shortcut}
      tooltipSide="bottom"
      aria-haspopup="dialog"
      aria-expanded={api.isOpen}
      onClick={api.toggle}
    />
  );
}

export function CommandMenuProvider({
  slug,
  role,
  projects,
  children,
}: {
  slug: string;
  role: Role;
  /** The projects the person logs to, from the picker the layout already loaded. */
  projects: PickerProject[];
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const [index, setIndex] = useState<SearchHit[] | null>(null);
  const create = useCreate();
  const loadIndex = useCallback(() => {
    void commandIndex(slug).then((r) => r.ok && setIndex(r.hits)).catch(() => undefined);
  }, [slug]);
  // The index loads when the browser is idle after the page, so the first open is instant.
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(loadIndex);
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(loadIndex, 1500);
    return () => window.clearTimeout(t);
  }, [loadIndex]);
  const open = useCallback(() => {
    setOpen(true);
    create?.preload();
  }, [create]);
  const close = useCallback(() => {
    setOpen(false);
    // A record created while the menu was closed is found next time.
    loadIndex();
  }, [loadIndex]);
  const toggle = useCallback(() => (isOpen ? close() : open()), [isOpen, open, close]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggle();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  const api = useMemo(() => ({ open, close, toggle, isOpen }), [open, close, toggle, isOpen]);
  return (
    <CommandContext.Provider value={api}>
      {children}
      {isOpen ? <CommandMenu slug={slug} role={role} projects={projects} index={index} onClose={close} /> : null}
    </CommandContext.Provider>
  );
}

function CommandMenu({
  slug,
  role,
  projects,
  index,
  onClose,
}: {
  slug: string;
  role: Role;
  projects: PickerProject[];
  /** Everything the person can find, loaded once; null until it arrives. */
  index: SearchHit[] | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const create = useCreate();
  const assistant = useAssistant();
  const timer = useTimer();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [server, setServer] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const [recent] = useState<SearchHit[]>(() => readRecent(slug));
  const manager = role !== "member";
  const admin = role === "owner" || role === "admin";
  const base = `/w/${slug}`;

  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
  }, []);

  // One server search per pause in typing.
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    const t = window.setTimeout(() => {
      void searchWorkspace(slug, q).then((r) => {
        if (r.ok) setServer({ query: q, hits: r.hits });
      });
    }, 120);
    return () => window.clearTimeout(t);
  }, [query, slug]);

  const go = useCallback(
    (href: string, place?: SearchHit) => {
      if (place) writeRecent(slug, place);
      onClose();
      router.push(href);
    },
    [onClose, router, slug],
  );

  const timeOff = projects.find((p) => p.type === "time_off");
  const actions: Item[] = useMemo(() => {
    const list: Item[] = [
      { key: "a:entry", kind: "action", id: "entry", label: "New entry", icon: <IconTime size={16} />, run: () => go(`${base}/time?new=1`) },
    ];
    if (manager) {
      list.push(
        { key: "a:project", kind: "action", id: "project", label: "New project", icon: <IconAdd size={16} />, run: () => (onClose(), create?.openProject()) },
        { key: "a:client", kind: "action", id: "client", label: "New client", icon: <IconClients size={16} />, run: () => (onClose(), create?.openClient()) },
      );
    }
    if (admin) list.push({ key: "a:invite", kind: "action", id: "invite", label: "Invite person", icon: <IconInvite size={16} />, run: () => go(`${base}/team?invite=1`) });
    list.push(
      {
        key: "a:timeoff",
        kind: "action",
        id: "timeoff",
        label: "Log time off",
        icon: <IconTime size={16} />,
        run: () => (timeOff ? go(`${base}/time?new=1&project=${timeOff.id}`) : (onClose(), assistant?.setOpen(true), assistant?.setDraft("Put in time off "))),
      },
      {
        key: "a:timer",
        kind: "action",
        id: "timer",
        label: timer?.timer ? "Stop timer" : "Start timer",
        icon: <IconPlay size={16} />,
        run: () => {
          onClose();
          if (!timer) return;
          if (timer.timer) timer.stop();
          else if (timer.quick?.projectId) timer.startQuick();
          else if (timer.draft.projectId && timer.draft.taskId) timer.start();
          else
            window.setTimeout(() => {
              // Nothing chosen yet: the top bar's timer takes focus on its project field, or opens on a narrow screen.
              const field = document.querySelector<HTMLInputElement>('form[aria-label="Timer"] input[aria-label="Project"]');
              if (field && field.offsetParent !== null) field.focus();
              else document.querySelector<HTMLElement>('[aria-label="Start a timer"]')?.click();
            }, 0);
        },
      },
      { key: "a:assistant", kind: "action", id: "assistant", label: "Open assistant", icon: <IconAssistant size={16} />, run: () => (onClose(), assistant?.setOpen(true)) },
    );
    return list;
  }, [manager, admin, base, go, onClose, create, timeOff, timer, assistant]);

  const toItem = useCallback(
    (hit: SearchHit): Item => ({
      key: `${hit.kind}:${hit.id}`,
      kind: hit.kind,
      id: hit.id,
      label: hit.label,
      detail: hit.kind === "report" || hit.kind === "client" ? undefined : hit.detail,
      archived: hit.archived,
      icon: hitIcon(hit),
      run: () => go(hit.href, hit),
      place: hit,
    }),
    [go],
  );

  const q = query.trim();
  const items: Item[] = useMemo(() => {
    if (!q) {
      // Recent places: chosen here before, then projects the person logged to in the last 30 days.
      const places = [...recent];
      for (const p of projects) {
        if (places.length >= MAX_RECENT) break;
        if (!p.recentTaskIds?.length || places.some((x) => x.kind === "project" && x.id === p.id)) continue;
        places.push({ kind: "project", id: p.id, label: p.name, detail: p.clientName, href: `${base}/projects/${p.id}`, logoUrl: p.clientLogoUrl ?? null });
      }
      return [...actions, ...places.map((h) => ({ ...toItem(h), key: `recent:${h.kind}:${h.id}` }))];
    }
    const local: SearchHit[] = projects.map((p) => ({
      kind: "project",
      id: p.id,
      label: p.name,
      detail: p.clientName,
      href: `${base}/projects/${p.id}`,
      logoUrl: p.clientLogoUrl ?? null,
    }));
    const seen = new Set<string>();
    const merged: SearchHit[] = [];
    for (const h of [...local, ...(index ?? []), ...(server && server.query === q ? server.hits : [])]) {
      const k = `${h.kind}:${h.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(h);
    }
    const ranked = rankResults(q, merged, recent.map((r) => r.id)).slice(0, 24);
    const matchedActions = actions.filter((a) => matchScore(q, a.label) > 0);
    const creates: Item[] = manager
      ? [
          { key: "c:project", kind: "action", id: "create-project", label: `Create project "${q}"`, icon: <IconAdd size={16} />, run: () => (onClose(), create?.openProject({ name: q })) },
          { key: "c:client", kind: "action", id: "create-client", label: `Create client "${q}"`, icon: <IconAdd size={16} />, run: () => (onClose(), create?.openClient({ name: q })) },
        ]
      : [];
    // Group by kind in the order of each kind's best result.
    const order: string[] = [];
    for (const h of ranked) if (!order.includes(h.kind)) order.push(h.kind);
    const grouped = order.flatMap((k) => ranked.filter((h) => h.kind === k).slice(0, k === "project" ? 8 : 5)).map(toItem);
    return [...matchedActions, ...grouped, ...creates];
  }, [q, recent, projects, index, actions, toItem, server, manager, base, onClose, create]);

  const activeIndex = Math.min(active, Math.max(0, items.length - 1));

  function move(delta: number) {
    if (items.length === 0) return;
    const next = (activeIndex + delta + items.length) % items.length;
    setActive(next);
    listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // Sections in list order: a heading where the kind changes; recent places and creates get their own.
  const sections: { title: string; items: { item: Item; index: number }[] }[] = [];
  items.forEach((item, index) => {
    const title = item.key.startsWith("recent:") ? "Recent" : item.key.startsWith("c:") ? "Create" : GROUP_TITLE[item.kind];
    const last = sections.at(-1);
    if (last && last.title === title) last.items.push({ item, index });
    else sections.push({ title, items: [{ item, index }] });
  });

  const searching = q !== "" && (!server || server.query !== q);

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.menu} glass-menu`}
      aria-label="Search and commands"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className={styles.inputRow}>
        <IconSearch size={16} className={styles.inputIcon} />
        <input
          className={styles.input}
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="command-list"
          aria-activedescendant={items[activeIndex] ? `command-${activeIndex}` : undefined}
          aria-label="Search clients, projects, people, tasks and reports, or run a command"
          placeholder={manager ? "Search clients, projects, people and reports" : "Search projects and reports"}
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const item = items[activeIndex];
              // Before any result has arrived, Enter does not create a record by accident.
              if (item?.key.startsWith("c:") && !index && searching) return;
              item?.run();
            }
          }}
        />
        <kbd className={styles.esc} aria-hidden="true">
          Esc
        </kbd>
      </div>
      <div ref={listRef} id="command-list" role="listbox" aria-label="Results" className={styles.list}>
        {sections.map((s) => (
          <div key={`${s.title}-${s.items[0].index}`} role="group" aria-label={s.title} className={styles.section}>
            <div className={styles.heading} aria-hidden="true">
              {s.title}
            </div>
            {s.items.map(({ item, index }) => (
              <div
                key={item.key}
                id={`command-${index}`}
                data-index={index}
                role="option"
                aria-selected={index === activeIndex}
                className={styles.option}
                data-archived={item.archived ? "" : undefined}
                onMouseMove={() => index !== activeIndex && setActive(index)}
                onClick={() => item.run()}
              >
                <span className={styles.optionIcon}>{item.icon}</span>
                <span className={styles.optionLabel}>{item.label}</span>
                {item.detail ? <span className={styles.optionDetail}>{item.detail}</span> : null}
                {item.archived ? <span className={styles.optionDetail}>Archived</span> : null}
              </div>
            ))}
          </div>
        ))}
        {q && items.length === 0 ? <p className={styles.empty}>{searching ? "Searching" : `Nothing matches "${q}".`}</p> : null}
      </div>
    </dialog>
  );
}
