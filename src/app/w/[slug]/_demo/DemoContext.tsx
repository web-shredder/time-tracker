"use client";

import { createContext, useContext, type ReactNode } from "react";

/** What a disabled control in the public demo says on hover. */
export const DEMO_REASON = "The demo is read-only.";

const DemoContext = createContext(false);

/** True inside the public demo (docs/setup/DEMO.md): screens disable their write controls. */
export function useDemo(): boolean {
  return useContext(DemoContext);
}

export function DemoProvider({ demo, children }: { demo: boolean; children: ReactNode }) {
  return <DemoContext.Provider value={demo}>{children}</DemoContext.Provider>;
}

/**
 * Wraps a screen's form or settings so every input and button in it is disabled in the demo (a
 * disabled fieldset), with the reason on hover. Outside the demo it renders its children as they are.
 */
export function DemoReadOnly({ children }: { children: ReactNode }) {
  const demo = useDemo();
  if (!demo) return <>{children}</>;
  return (
    <fieldset disabled title={DEMO_REASON} style={{ display: "contents", border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      {children}
    </fieldset>
  );
}
