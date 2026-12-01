"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cleanWidths, type TablePrefs as Prefs, type TableWidths } from "@/domain/table-widths";
import { saveTableWidths } from "@/server/table-prefs";

/**
 * The column widths a person set, for every table in the workspace. The server reads them from
 * member_table_prefs and renders them into the first HTML, so saved widths apply before the
 * first paint on any device. A change applies at once, is written to localStorage as a cache
 * (with its time), and is saved to the database 600 ms after the last change to that table.
 * On load, a cached change newer than the database row (a save that had not finished when the
 * page closed) wins and is saved again.
 */

export type InitialPrefs = Record<string, { widths: TableWidths; updatedAt: string }>;

type Store = {
  get: (tableKey: string) => TableWidths | null;
  set: (tableKey: string, widths: TableWidths | null) => void;
};

const PrefsContext = createContext<Store | null>(null);

type Cached = Record<string, { w: TableWidths | null; t: number }>;

function readCache(storageKey: string): Cached {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Cached) : {};
  } catch {
    return {};
  }
}

function writeCache(storageKey: string, cached: Cached) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(cached));
  } catch {
    // Storage can be full or blocked; the database save still runs.
  }
}

export function TablePrefsProvider({
  slug,
  memberId,
  initial,
  children,
}: {
  slug: string;
  memberId: string;
  initial: InitialPrefs;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState<Prefs>(() => Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, v.widths])));
  const storageKey = `tt.columns.${memberId}`;
  const timers = useRef(new Map<string, number>());

  const save = useCallback(
    (tableKey: string, widths: TableWidths | null) => {
      const timer = timers.current.get(tableKey);
      if (timer) window.clearTimeout(timer);
      timers.current.set(
        tableKey,
        window.setTimeout(() => {
          timers.current.delete(tableKey);
          void saveTableWidths(slug, tableKey, widths).then((res) => {
            if (!res.ok) return;
            // Saved: the cache entry is no longer newer than the database.
            const cached = readCache(storageKey);
            delete cached[tableKey];
            writeCache(storageKey, cached);
          });
        }, 600),
      );
    },
    [slug, storageKey],
  );

  // A change cached in this browser and not yet in the database wins over the server's copy.
  useEffect(() => {
    const cached = readCache(storageKey);
    const newer: Prefs = {};
    const cleared: string[] = [];
    for (const [tableKey, entry] of Object.entries(cached)) {
      const server = initial[tableKey];
      if (server && Date.parse(server.updatedAt) >= entry.t) continue;
      if (entry.w === null) cleared.push(tableKey);
      else {
        const clean = cleanWidths(entry.w);
        if (clean) newer[tableKey] = clean;
      }
    }
    if (Object.keys(newer).length === 0 && cleared.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reconciles browser storage once after mount
    setPrefs((p) => {
      const next = { ...p, ...newer };
      for (const k of cleared) delete next[k];
      return next;
    });
    for (const [k, w] of Object.entries(newer)) save(k, w);
    for (const k of cleared) save(k, null);
    // Runs once, after the first paint, against the server's copy from that render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const store = useMemo<Store>(
    () => ({
      get: (tableKey) => prefs[tableKey] ?? null,
      set: (tableKey, widths) => {
        setPrefs((p) => {
          const next = { ...p };
          if (widths) next[tableKey] = widths;
          else delete next[tableKey];
          return next;
        });
        const cached = readCache(storageKey);
        cached[tableKey] = { w: widths, t: Date.now() };
        writeCache(storageKey, cached);
        save(tableKey, widths);
      },
    }),
    [prefs, save, storageKey],
  );

  return <PrefsContext.Provider value={store}>{children}</PrefsContext.Provider>;
}

/** The saved widths of one table and a setter. Outside a provider (the UI gallery) widths stay in memory. */
export function useTableWidths(tableKey: string): [TableWidths | null, (w: TableWidths | null) => void] {
  const store = useContext(PrefsContext);
  const [local, setLocal] = useState<TableWidths | null>(null);
  if (!store) return [local, setLocal];
  return [store.get(tableKey), (w) => store.set(tableKey, w)];
}
