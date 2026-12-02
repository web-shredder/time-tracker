"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import styles from "./api.module.css";
import type { NavGroup, SearchEntry } from "./_nav";

// The parts of the API docs that answer the reader: copying, code tabs, heading links, the search
// box, the phone navigation sheet and the "On this page" list. Everything else renders on the server.

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and pages without clipboard permission.
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function useCopied(): [boolean | "failed", (text: string) => void] {
  const [state, setState] = useState<boolean | "failed">(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = (text: string) => {
    void writeClipboard(text).then((ok) => {
      setState(ok ? true : "failed");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState(false), 1600);
    });
  };
  return [state, copy];
}

/** A Copy button with a confirmed state, announced to screen readers. */
export function CopyButton({ text, label = "Copy", what, className }: { text: string; label?: string; what: string; className?: string }) {
  const [copied, copy] = useCopied();
  return (
    <button
      type="button"
      className={[styles.copy, className ?? ""].join(" ")}
      data-copied={copied === true ? "" : undefined}
      onClick={() => copy(text)}
      aria-label={copied === true ? `Copied ${what}` : `${label} ${what}`}
    >
      <span aria-hidden="true">{copied === true ? "Copied" : copied === "failed" ? "Press Ctrl+C" : label}</span>
      <span className={styles.srOnly} role="status">
        {copied === true ? "Copied" : ""}
      </span>
    </button>
  );
}

const LANG_KEY = "api-docs-lang";
const LANG_EVENT = "api-docs-lang";

/** Request samples in tabs. The chosen language is the same for each block on the page and is remembered. */
export function CodeTabs({ tabs, title }: { tabs: { id: string; label: string; code: string; body: ReactNode }[]; title: string }) {
  const [active, setActive] = useState(tabs[0].id);
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LANG_KEY);
    } catch {
      saved = null;
    }
    // Reading a saved choice after the first paint keeps the server and client markup the same.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved && tabs.some((t) => t.id === saved)) setActive(saved);
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (tabs.some((t) => t.id === id)) setActive(id);
    };
    window.addEventListener(LANG_EVENT, on);
    return () => window.removeEventListener(LANG_EVENT, on);
  }, [tabs]);

  const choose = (id: string) => {
    setActive(id);
    try {
      localStorage.setItem(LANG_KEY, id);
    } catch {
      // The choice is a convenience; without storage it lasts for this page.
    }
    window.dispatchEvent(new CustomEvent(LANG_EVENT, { detail: id }));
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + tabs.length) % tabs.length;
    choose(tabs[next].id);
    refs.current[next]?.focus();
  };

  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <div className={styles.codeBlock}>
      <div className={styles.codeHead}>
        <div role="tablist" aria-label={`${title}: language`} className={styles.tabs}>
          {tabs.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={t.id === current.id}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={t.id === current.id ? 0 : -1}
              className={styles.tab}
              onClick={() => choose(t.id)}
              onKeyDown={(e) => onKey(e, i)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <CopyButton text={current.code} what={`${current.label} example`} />
      </div>
      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" id={`${base}-panel-${t.id}`} aria-labelledby={`${base}-tab-${t.id}`} hidden={t.id !== current.id}>
          {t.body}
        </div>
      ))}
    </div>
  );
}

/** The link beside a heading: follows the anchor and copies the section's address. */
export function AnchorLink({ id, title }: { id: string; title: string }) {
  const [copied, copy] = useCopied();
  return (
    <a
      href={`#${id}`}
      className={styles.anchor}
      data-copied={copied === true ? "" : undefined}
      aria-label={`Link to ${title}`}
      onClick={() => {
        const url = new URL(window.location.href);
        url.hash = id;
        copy(url.toString());
      }}
    >
      <span aria-hidden="true">{copied === true ? "Link copied" : "#"}</span>
    </a>
  );
}

function MethodBadge({ method }: { method: string }) {
  return (
    <span className={styles.method} data-method={method}>
      {method}
    </span>
  );
}

type NavProps = {
  groups: NavGroup[];
  /** The current page's address. */
  current: string;
  /** The current page's endpoints, listed under it. */
  endpoints: { id: string; method: string; title: string }[];
  index: SearchEntry[];
  /** The sidebar's box answers to "/"; the sheet's box is focused when the sheet opens. */
  inSheet?: boolean;
};

/** The docs navigation with its search box. */
export function DocsNav({ groups, current, endpoints, index, inSheet = false }: NavProps) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const searchId = useId();

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const words = q.split(/\s+/);
    return index
      .filter((e) => {
        const hay = `${e.title} ${e.page} ${e.kind === "guide" ? "guide" : ""} ${e.method ?? ""} ${e.path ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      // Pages and guides first, then endpoints, then sections of guides; each kind keeps its order.
      .map((e, i) => ({ e, i, rank: e.kind === "page" || e.kind === "guide" ? 0 : e.kind === "endpoint" ? 1 : 2 }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((x) => x.e)
      .slice(0, 30);
  }, [query, index]);

  useEffect(() => {
    // The sidebar scrolls on its own: bring the current page into view in it, without moving the page.
    const box = input.current?.closest("aside, dialog");
    const here = box?.querySelector<HTMLElement>('[aria-current="page"]');
    // Leave room under it for the page's endpoints.
    if (box && here && here.offsetTop + 240 > box.clientHeight) box.scrollTop = here.offsetTop - 120;
  }, [current]);

  useEffect(() => {
    if (inSheet) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable='true']") || t.isContentEditable)) return;
      const box = input.current;
      if (!box) return;
      e.preventDefault();
      // On a phone the sidebar is hidden: open the sheet, whose box takes the focus.
      if (box.offsetParent === null) document.dispatchEvent(new CustomEvent("api-docs-open-nav"));
      else box.focus();
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [inSheet]);

  return (
    <nav aria-label="Docs" className={styles.navInner}>
      <div className={styles.search} role="search">
        <label htmlFor={searchId} className={styles.srOnly}>
          Search the docs
        </label>
        <input
          ref={input}
          id={searchId}
          type="search"
          data-docs-search=""
          autoFocus={inSheet}
          placeholder="Search docs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
            if (e.key === "Enter" && results?.[0]) window.location.assign(results[0].href);
          }}
          autoComplete="off"
          spellCheck={false}
        />
        {!inSheet ? (
          <kbd className={styles.kbd} aria-hidden="true">
            /
          </kbd>
        ) : null}
      </div>
      {results ? (
        <div className={styles.results}>
          <p className={styles.resultCount} role="status">
            {results.length === 0 ? "Nothing in the docs matches." : results.length === 1 ? "1 result" : `${results.length} results`}
          </p>
          <ul>
            {results.map((r) => (
              <li key={r.href}>
                <Link href={r.href} className={styles.result} onClick={() => setQuery("")}>
                  {r.kind === "endpoint" ? (
                    <>
                      <span className={styles.resultTitle}>
                        <MethodBadge method={r.method!} />
                        {r.title}
                      </span>
                      <span className={styles.resultPath}>
                        {r.path!.split(/(?<=\/)/).map((seg, i) => (
                          <span key={i}>
                            {i > 0 ? <wbr /> : null}
                            {seg}
                          </span>
                        ))}
                      </span>
                    </>
                  ) : r.kind === "section" ? (
                    <>
                      <span className={styles.resultTitle}>{r.title}</span>
                      <span className={styles.resultMeta}>{r.page}</span>
                    </>
                  ) : (
                    <>
                      <span className={styles.resultTitle}>{r.title}</span>
                      <span className={styles.resultMeta}>{r.kind === "guide" ? "Guide" : "Page"}</span>
                    </>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.label} className={styles.navGroup}>
            <p className={styles.navLabel}>{g.label}</p>
            <ul>
              {g.items.map((item) => {
                const here = item.href === current;
                return (
                  <li key={item.href}>
                    <Link href={item.href} className={styles.navLink} aria-current={here ? "page" : undefined}>
                      {item.title}
                    </Link>
                    {here && endpoints.length ? (
                      <ul className={styles.navSub}>
                        {endpoints.map((ep) => (
                          <li key={ep.id}>
                            <a href={`#${ep.id}`} className={styles.navSubLink}>
                              <MethodBadge method={ep.method} />
                              <span>{ep.title}</span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </nav>
  );
}

/** The phone menu button and the navigation sheet it opens. */
export function NavSheet(props: Omit<NavProps, "inSheet">) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const on = () => setOpen(true);
    document.addEventListener("api-docs-open-nav", on);
    return () => document.removeEventListener("api-docs-open-nav", on);
  }, []);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // The search box takes the focus, not the Close button the dialog would pick.
      d.querySelector<HTMLInputElement>("input[data-docs-search]")?.focus();
    }
    if (!open && d.open) d.close();
    document.documentElement.style.overflow = open ? "hidden" : "";
  }, [open]);

  return (
    <>
      <button type="button" className={styles.menuButton} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        Menu
      </button>
      <dialog
        ref={dialog}
        className={`${styles.sheet} glass-menu`}
        aria-label="Docs navigation"
        onClose={() => setOpen(false)}
        onClick={(e) => {
          // A click on the backdrop, or on a link, closes the sheet.
          if (e.target === dialog.current || (e.target as HTMLElement).closest("a")) setOpen(false);
        }}
      >
        <div className={styles.sheetHead}>
          <span className={styles.sheetTitle}>Docs</span>
          <button type="button" className={styles.closeButton} onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
        {open ? <DocsNav {...props} inSheet /> : null}
      </dialog>
    </>
  );
}

/** "On this page", with the section in view marked. */
export function OnThisPage({ items, title }: { items: { id: string; title: string }[]; title: string }) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => e !== null);
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = items.find((i) => seen.get(i.id));
        if (first) setActive(first.id);
      },
      { rootMargin: "-72px 0px -55% 0px" },
    );
    for (const el of els) io.observe(el);
    return () => io.disconnect();
  }, [items]);
  return (
    <nav aria-label={title} className={styles.toc}>
      <p className={styles.tocTitle}>{title}</p>
      <ul>
        {items.map((i) => (
          <li key={i.id}>
            <a href={`#${i.id}`} aria-current={active === i.id ? "location" : undefined}>
              {i.title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Copy the page as Markdown, or open its Markdown address. */
export function MarkdownActions({ href }: { href: string }) {
  const [state, setState] = useState<"idle" | "busy" | "copied" | "failed">("idle");
  const label = { idle: "Copy page as Markdown", busy: "Copying", copied: "Copied", failed: "Could not copy" }[state];
  return (
    <div className={styles.mdActions}>
      <button
        type="button"
        className={styles.mdButton}
        disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          let ok = false;
          try {
            const res = await fetch(href, { headers: { Accept: "text/markdown" } });
            ok = res.ok && (await writeClipboard(await res.text()));
          } catch {
            ok = false;
          }
          setState(ok ? "copied" : "failed");
          setTimeout(() => setState("idle"), 1600);
        }}
      >
        {label}
        <span className={styles.srOnly} role="status">
          {state === "copied" ? "Page copied as Markdown" : state === "failed" ? "Could not copy the page" : ""}
        </span>
      </button>
      <a href={href} className={styles.mdButton}>
        View as Markdown
      </a>
    </div>
  );
}

/** A guide screenshot: shown at the column's width at most, opened at full size in a dialog on click. */
export function ZoomShot({ src, width, height, alt, label }: { src: string; width: number; height: number; alt: string; label: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={styles.shotButton} onClick={() => dialog.current?.showModal()} aria-label={label}>
        {/* eslint-disable-next-line @next/next/no-img-element -- fixed-size screenshots, served as they are */}
        <img className={styles.shot} src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async" />
      </button>
      <dialog
        ref={dialog}
        className={styles.zoom}
        aria-label={alt || label}
        onClick={() => dialog.current?.close()}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- the same file at its pixel size */}
        <img src={src} alt="" width={width * 2} height={height * 2} loading="lazy" decoding="async" />
        <span className={styles.zoomHint}>Click or press Escape to close</span>
      </dialog>
    </>
  );
}
