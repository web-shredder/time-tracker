import { describe, expect, it } from "vitest";
import { resolveExpense, resolveInvoice, type ManageLookup } from "@/domain/assistant/manage-resolve";
import { billingAskTools } from "./agents/ask-billing";
import { manageTools } from "./agents/manage";
import type { AskData } from "./agents/ask";
import type { AssistantContext } from "./agents/shared";

const base: AssistantContext = {
  slug: "w", workspaceName: "W", timezone: "UTC", today: "2026-12-01", weekday: "Tuesday", weekStartsOn: 1, notesRequired: false,
  person: { memberId: "m", name: "Pat", role: "owner", weeklyCapacityMinutes: 2400 },
};
const data = {} as AskData;
const billing = { invoices: async () => ({ ok: true, value: [] }), estimates: async () => ({ ok: true, value: [] }), uninvoiced: async () => ({ ok: true, value: [] }), expenses: async () => ({ ok: true, value: { groups: [], totalCents: 0, count: 0 } }) } as never;

describe("assistant tools follow the modules", () => {
  it("gives no invoice, estimate or expense tool while the modules are off", () => {
    expect(Object.keys(billingAskTools(base, billing))).toEqual([]);
    expect(Object.keys(billingAskTools({ ...base, modules: { invoices: false, estimates: false, expenses: false } }, billing))).toEqual([]);
    const tools = Object.keys(manageTools(base, data));
    expect(tools).not.toContain("propose_invoice");
    expect(tools).not.toContain("propose_expense");
  });

  it("gives the read tools and proposals for the modules that are on, by role", () => {
    const on = { ...base, modules: { invoices: true, estimates: true, expenses: true } };
    expect(Object.keys(billingAskTools(on, billing)).sort()).toEqual(["estimates", "expenses", "invoices", "uninvoiced"]);
    expect(Object.keys(manageTools(on, data))).toEqual(expect.arrayContaining(["propose_invoice", "propose_expense"]));
    const member = { ...on, person: { ...on.person, role: "member" as const } };
    const memberTools = Object.keys(manageTools(member, data));
    expect(memberTools).toContain("propose_expense");
    expect(memberTools).not.toContain("propose_invoice");
    const manager = { ...on, person: { ...on.person, role: "manager" as const } };
    expect(Object.keys(manageTools(manager, data))).not.toContain("propose_invoice");
    // No tool sends a document.
    expect([...Object.keys(billingAskTools(on, billing)), ...Object.keys(manageTools(on, data))].some((t) => /send/.test(t))).toBe(false);
  });
});

const lookup: ManageLookup = {
  role: "owner",
  me: "m",
  clients: [{ id: "c1", name: "Acme", archived: false, activeProjects: 1, archivedWithClient: 0, parentId: null, logoUrl: null } as never],
  projects: [{ id: "p1", name: "Retainer", clientId: "c1", clientName: "Acme", type: "retainer", archived: false, peopleIds: [] } as never],
  people: [],
};

describe("expense and invoice proposals", () => {
  it("resolves an expense with an amount or units, and asks for a missing amount", () => {
    expect(resolveExpense({ project: "Acme / Retainer", category: "Meals", date: "2026-11-30", amount: "$42.50" }, lookup)).toMatchObject({ ok: true, value: { kind: "expense", cents: 4250, units: null } });
    expect(resolveExpense({ project: "Retainer", category: "Mileage", date: "2026-11-30", units: 12 }, lookup)).toMatchObject({ ok: true, value: { cents: null, units: 12 } });
    expect(resolveExpense({ project: "Retainer", category: "Meals", date: "2026-11-30" }, lookup)).toMatchObject({ ok: false });
  });

  it("drafts an invoice for owners and admins only", () => {
    expect(resolveInvoice({ client: "Acme", from: "2026-11-01", to: "2026-11-30" }, lookup)).toMatchObject({ ok: true, value: { kind: "invoice", from: "2026-11-01" } });
    expect(resolveInvoice({ client: "Acme", from: "2026-11-01", to: "2026-11-30" }, { ...lookup, role: "manager" })).toMatchObject({ ok: false, refused: expect.any(String) });
  });
});
