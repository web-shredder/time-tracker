// The optional modules of a workspace. Each is off until an owner or admin turns it on in
// Settings (workspaces.invoices_enabled, estimates_enabled, expenses_enabled, migration 0053).
// With a module off, its navigation, screens, routes, jobs and write paths are gone; nothing
// else in the app changes.

export type ModuleKey = "invoices" | "estimates" | "expenses";

export type Modules = Record<ModuleKey, boolean>;

export const NO_MODULES: Modules = { invoices: false, estimates: false, expenses: false };

export const MODULES: { key: ModuleKey; label: string; text: string; offText?: string }[] = [
  {
    key: "invoices",
    label: "Invoices",
    text: "Make invoices from tracked time, retainers and fixed fees, send them, and record payments. A sent invoice's amount becomes the project's revenue for its month.",
    offText: "Turning Invoices off hides invoices and keeps them. Revenue goes back to typed billed amounts and standing fees until you turn it on again.",
  },
  {
    key: "estimates",
    label: "Estimates",
    text: "Send estimates that a client accepts or declines online, then turn them into invoices or projects.",
  },
  {
    key: "expenses",
    label: "Expenses",
    text: "Let people log expenses with receipts on their projects, and bill them on invoices.",
  },
];

export function modulesFrom(row: { invoices_enabled?: unknown; estimates_enabled?: unknown; expenses_enabled?: unknown } | null | undefined): Modules {
  return {
    invoices: row?.invoices_enabled === true,
    estimates: row?.estimates_enabled === true,
    expenses: row?.expenses_enabled === true,
  };
}

/** The next free document number: the prefix and counter, skipping used numbers (the twin of app.next_document_number). */
export function nextDocumentNumber(prefix: string, next: number, used: Iterable<string>): { number: string; next: number } {
  const taken = new Set([...used].map((u) => u.toLowerCase()));
  let n = Math.max(1, Math.floor(next));
  while (taken.has(`${prefix}${n}`.toLowerCase())) n += 1;
  return { number: `${prefix}${n}`, next: n + 1 };
}
