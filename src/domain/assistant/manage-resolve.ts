// Turns a Manage proposal (names as the model wrote them) into exact records the panel shows and
// writes. A name that matches no record, or more than one, becomes one question back to the
// model; a missing required field is asked for together with the others, in one question. A
// request the person's role cannot make is refused here, before anything is shown.

import { parseHours, parseMoney, parseOptionalMoney } from "@/domain/money";
import { typeChangeError } from "@/domain/projects/type-change";
import type {
  ProposeClientInput,
  ProposeClientParentInput,
  ProposeClientStatusInput,
  ProposeProjectGroupInput,
  ProposeProjectTeamInput,
  ProposeTeamInput,
  ProposeContractInput,
  ProposeInviteInput,
  ProposeProjectChangeInput,
  ProposeProjectInput,
  ProposeBillingInput,
  ProposeExpenseInput,
  ProposeInvoiceInput,
} from "./manage-schemas";

export type Role = "owner" | "admin" | "manager" | "member";

export type LookupClient = {
  id: string;
  name: string;
  archived: boolean;
  logoUrl: string | null;
  /** Active projects, archived when the client is made inactive. */
  activeProjects: number;
  /** Projects archived together with the client, restored when it is made active. */
  archivedWithClient: number;
  /** The parent client's id, for a child client. */
  parentId?: string | null;
};
export type LookupProject = {
  id: string;
  name: string;
  clientId: string;
  clientName: string;
  type: string;
  archived: boolean;
  peopleIds: string[];
  /** People who manage the project (is_manager). */
  managerIds?: string[];
  /** Teams assigned to the project. */
  teamIds?: string[];
};
export type LookupTeam = { id: string; name: string; archived: boolean; memberIds: string[] };
export type LookupProjectGroup = { id: string; name: string; archived: boolean; projectIds: string[] };
export type LookupPerson = { id: string; name: string; email: string; role: Role; avatarUrl: string | null };

export type ManageLookup = {
  role: Role;
  me: string;
  clients: LookupClient[];
  projects: LookupProject[];
  people: LookupPerson[];
  teams?: LookupTeam[];
  projectGroups?: LookupProjectGroup[];
};

export type ClientRef = { id: string; name: string; logoUrl: string | null } | { newName: string; website: string | null };
export type PersonPick = { id: string; name: string; avatarUrl: string | null; manager: boolean };
export type TermsPick = { monthlyMinutes: number; monthlyFeeCents: number | null; startMonth: string; rolloverMonths: number };
export type ContractPick = { startsOn?: string; endsOn: string | null; renewal: "auto" | "manual" | "none"; renewalTermMonths: number | null; noticeDays: number };

export type BudgetChange = { feeCents?: number; budgetMinutes?: number; startsOn?: string; endsOn?: string };

export type ManageProposal =
  | { kind: "client"; name: string; website: string | null }
  | {
      kind: "project";
      client: ClientRef;
      name: string;
      type: ProposeProjectInput["type"];
      terms: TermsPick | null;
      /** The total fee (fixed fee) or cap (hourly), and the hours budget. */
      feeCents: number | null;
      budgetMinutes: number | null;
      startsOn: string | null;
      endsOn: string | null;
      rateCents: number | null;
      people: PersonPick[];
      openToAll: boolean;
      contract: ContractPick | null;
    }
  | {
      kind: "change";
      project: LookupProject;
      rename: string | null;
      terms: TermsPick | null;
      add: PersonPick[];
      remove: { id: string; name: string }[];
      rateCents: number | null;
      archive: boolean | null;
      /** A new type (retainer, fixed fee or hourly), or null to keep it. */
      type: string | null;
      /** Fixed fee and hourly: the budget fields to change; each left out stays as it is. */
      budget: BudgetChange | null;
    }
  | { kind: "billing"; project: LookupProject; month: string; cents: number; note: string }
  | { kind: "expense"; project: LookupProject; category: string; date: string; cents: number | null; units: number | null; notes: string }
  | { kind: "invoice"; client: LookupClient; from: string; to: string }
  | { kind: "clientStatus"; client: LookupClient; active: boolean; projects: number }
  | { kind: "invite"; email: string; name: string; role: Role }
  | { kind: "contract"; project: LookupProject; contract: ContractPick & { startsOn: string } }
  | { kind: "team"; name: string; people: PersonPick[] }
  | {
      kind: "projectTeam";
      project: LookupProject;
      team: { id: string; name: string };
      remove: boolean;
      /** People who join the project through the team (added) or may leave it (removed). */
      people: { id: string; name: string; avatarUrl: string | null }[];
    }
  | {
      kind: "projectGroup";
      /** An existing group the projects are added to, or null for a new group. */
      group: { id: string; name: string } | null;
      name: string;
      projects: LookupProject[];
    }
  | {
      kind: "clientParent";
      client: LookupClient;
      parent: LookupClient | null;
      /** The client's parent before the change. */
      before: LookupClient | null;
    };

export type Clarify = { question: string; options?: string[] };
export type ManageResolved = { ok: true; value: ManageProposal } | { ok: false; clarify: Clarify } | { ok: false; refused: string };

export const TYPE_WORDS: Record<string, string> = {
  retainer: "Retainer",
  fixed_fee: "Fixed fee",
  hourly: "Hourly",
  internal: "Internal",
  time_off: "Time off",
};

const MEMBER_REFUSAL =
  "Your role is Member, which cannot create or change clients, projects or people. An owner, admin or manager can do this.";

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ask(question: string, options?: string[]): ManageResolved {
  return { ok: false, clarify: options?.length ? { question, options } : { question } };
}

function refuse(message: string): ManageResolved {
  return { ok: false, refused: message };
}

type Found<T> = { ok: true; value: T } | { ok: false; result: ManageResolved };

/** One record by id or name: an exact name first, then a single record whose name contains the words. */
function findOne<T extends { id: string }>(
  list: T[],
  ref: string,
  nameOf: (x: T) => string[],
  what: string,
  label: (x: T) => string,
): Found<T> {
  if (UUID.test(ref)) {
    const hit = list.find((x) => x.id === ref);
    if (hit) return { ok: true, value: hit };
  }
  const r = norm(ref);
  const exact = list.filter((x) => nameOf(x).some((n) => norm(n) === r));
  if (exact.length === 1) return { ok: true, value: exact[0] };
  const pool = exact.length > 1 ? exact : list.filter((x) => r.split(" ").every((w) => nameOf(x).some((n) => norm(n).includes(w))));
  if (pool.length === 1) return { ok: true, value: pool[0] };
  if (pool.length === 0) return { ok: false, result: ask(`No ${what} matches "${ref}". Which ${what} did you mean?`) };
  return { ok: false, result: ask(`More than one ${what} matches "${ref}". Which one?`, pool.slice(0, 6).map(label)) };
}

const findClient = (l: ManageLookup, ref: string) => findOne(l.clients, ref, (c) => [c.name], "client", (c) => c.name);
const findProject = (l: ManageLookup, ref: string) =>
  findOne(l.projects, ref, (p) => [`${p.clientName} / ${p.name}`, `${p.clientName} ${p.name}`, p.name], "project", (p) => `${p.clientName} / ${p.name}`);
const findPerson = (l: ManageLookup, ref: string) => findOne(l.people, ref, (p) => [p.name, p.email], "person", (p) => p.name);
const findTeam = (l: ManageLookup, ref: string) =>
  findOne(l.teams ?? [], ref.replace(/\s+team$/i, ""), (t) => [t.name], "team", (t) => t.name);

const ADMIN_GROUPS = "Only an owner or admin can create and change teams, project groups and parent clients.";
const isAdmin = (l: ManageLookup) => l.role === "owner" || l.role === "admin";
const manages = (l: ManageLookup, p: LookupProject) => isAdmin(l) || (p.managerIds ?? []).includes(l.me);

function cents(text: string | undefined, what: string): { ok: true; value: number | null } | { ok: false; error: string } {
  if (text === undefined) return { ok: true, value: null };
  const r = parseOptionalMoney(text);
  return r.ok ? r : { ok: false, error: `${what}: ${r.error}.` };
}

function readTerms(t: NonNullable<ProposeProjectInput["terms"]>): { ok: true; value: TermsPick } | { ok: false; error: string } {
  const h = parseHours(t.monthlyHours, 2000);
  if (!h.ok) return { ok: false, error: `Monthly hours: ${h.error}.` };
  const fee = cents(t.monthlyFee, "Monthly fee");
  if (!fee.ok) return fee;
  return { ok: true, value: { monthlyMinutes: h.value, monthlyFeeCents: fee.value, startMonth: t.startMonth, rolloverMonths: t.rolloverMonths ?? 0 } };
}

function readPeople(l: ManageLookup, list: { person: string; manager?: boolean }[] | undefined): Found<PersonPick[]> {
  const out: PersonPick[] = [];
  for (const p of list ?? []) {
    const f = findPerson(l, p.person);
    if (!f.ok) return f;
    if (p.manager && l.role !== "owner" && l.role !== "admin") {
      return { ok: false, result: refuse("Only an owner or admin can choose who manages a project.") };
    }
    if (!out.some((x) => x.id === f.value.id)) out.push({ id: f.value.id, name: f.value.name, avatarUrl: f.value.avatarUrl, manager: p.manager === true });
  }
  return { ok: true, value: out };
}

function readContract(c: ProposeProjectInput["contract"]): ContractPick | null {
  if (!c) return null;
  return { endsOn: c.endsOn ?? null, renewal: c.renewal, renewalTermMonths: c.renewalTermMonths ?? null, noticeDays: c.noticeDays };
}

export function resolveClient(input: ProposeClientInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  const existing = l.clients.find((c) => norm(c.name) === norm(input.name));
  if (existing) return refuse(`A client named ${existing.name} already exists${existing.archived ? " and is inactive" : ""}.`);
  return { ok: true, value: { kind: "client", name: input.name.trim().replace(/\s+/g, " "), website: input.website?.trim() || null } };
}

export function resolveProject(input: ProposeProjectInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);

  let client: ClientRef;
  if (input.newClient) {
    const same = l.clients.find((c) => norm(c.name) === norm(input.newClient!.name));
    if (same && same.archived) return refuse(`${same.name} is inactive. Make it active first, then add the project.`);
    client = same
      ? { id: same.id, name: same.name, logoUrl: same.logoUrl }
      : { newName: input.newClient.name.trim().replace(/\s+/g, " "), website: input.newClient.website?.trim() || null };
  } else if (input.client) {
    const f = findClient(l, input.client);
    if (!f.ok) return f.result;
    if (f.value.archived) return refuse(`${f.value.name} is inactive. Make it active first, then add the project.`);
    client = { id: f.value.id, name: f.value.name, logoUrl: f.value.logoUrl };
  } else {
    return ask("Which client is the project for?");
  }

  let terms: TermsPick | null = null;
  if (input.type === "retainer") {
    const missing = [
      !input.terms?.monthlyHours ? "the monthly hours" : null,
      input.terms?.monthlyFee === undefined ? "the monthly fee" : null,
      !input.terms?.startMonth ? "the start month" : null,
    ].filter((x): x is string => x !== null);
    if (missing.length) {
      const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
      return ask(`What ${missing.length === 1 ? "is" : "are"} ${list} for the retainer?`);
    }
    const t = readTerms(input.terms!);
    if (!t.ok) return ask(`${t.error} What should it be?`);
    terms = t.value;
  } else if (input.terms) {
    return refuse("Only a retainer has monthly hours and a monthly fee.");
  }

  let feeCents: number | null = null;
  let budgetMinutes: number | null = null;
  if (input.type === "fixed_fee" || input.type === "hourly") {
    const word = input.type === "hourly" ? "Cap" : "Total fee";
    const fee = cents(input.fee, word);
    if (!fee.ok) return ask(`${fee.error} What is the ${word.toLowerCase()}?`);
    feeCents = fee.value;
    if (input.budgetHours !== undefined) {
      const h = parseHours(input.budgetHours);
      if (!h.ok) return ask(`Hours budget: ${h.error}. What is the hours budget?`);
      budgetMinutes = h.value;
    }
  } else if (input.fee !== undefined || input.budgetHours !== undefined) {
    return refuse("Only a fixed-fee or hourly project has a total fee, cap or hours budget.");
  }

  const billable = input.type === "retainer" || input.type === "fixed_fee" || input.type === "hourly";
  const rate = cents(input.projectRate, "Project rate");
  if (!rate.ok) return ask(`${rate.error} What is the project rate?`);
  if (rate.value !== null && !billable) return refuse("Internal and time off projects have no rate.");

  const people = readPeople(l, input.people);
  if (!people.ok) return people.result;
  // The person asking is on the project unless the model listed people without them.
  if (!input.people) {
    const me = l.people.find((p) => p.id === l.me);
    if (me) people.value.push({ id: me.id, name: me.name, avatarUrl: me.avatarUrl, manager: false });
  }

  return {
    ok: true,
    value: {
      kind: "project",
      client,
      name: input.name?.trim() || TYPE_WORDS[input.type],
      type: input.type,
      terms,
      feeCents,
      budgetMinutes,
      startsOn: billable && input.type !== "retainer" ? (input.startsOn ?? null) : null,
      endsOn: billable && input.type !== "retainer" ? (input.endsOn ?? null) : null,
      rateCents: rate.value,
      people: people.value,
      openToAll: input.openToAll === true,
      contract: billable ? readContract(input.contract) : null,
    },
  };
}

export function resolveProjectChange(input: ProposeProjectChangeInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  const f = findProject(l, input.project);
  if (!f.ok) return f.result;
  const project = f.value;
  const type = input.type && input.type !== project.type ? input.type : null;
  if (type) {
    const refused = typeChangeError(l.role, project.type, type);
    if (refused) return refuse(refused);
  }
  let terms: TermsPick | null = null;
  if (input.terms) {
    if ((type ?? project.type) !== "retainer") return refuse(`${project.clientName} / ${project.name} is not a retainer, so it has no monthly terms.`);
    if (input.terms.monthlyFee === undefined) return ask("What is the monthly fee from that month?");
    const t = readTerms(input.terms);
    if (!t.ok) return ask(`${t.error} What should it be?`);
    terms = t.value;
  }
  const add = readPeople(l, input.addPeople);
  if (!add.ok) return add.result;
  const remove: { id: string; name: string }[] = [];
  for (const ref of input.removePeople ?? []) {
    const p = findPerson(l, ref);
    if (!p.ok) return p.result;
    if (!project.peopleIds.includes(p.value.id)) return refuse(`${p.value.name} is not on ${project.clientName} / ${project.name}.`);
    remove.push({ id: p.value.id, name: p.value.name });
  }
  const rate = cents(input.projectRate, "Project rate");
  if (!rate.ok) return ask(`${rate.error} What is the project rate?`);
  let budget: BudgetChange | null = null;
  if (input.fee !== undefined || input.budgetHours !== undefined || input.startsOn !== undefined || input.endsOn !== undefined) {
    const t = type ?? project.type;
    if (t !== "fixed_fee" && t !== "hourly") return refuse(`${project.clientName} / ${project.name} is not a fixed-fee or hourly project, so it has no budget or dates.`);
    budget = {};
    if (input.fee !== undefined) {
      const word = t === "hourly" ? "Cap" : "Total fee";
      const fee = cents(input.fee, word);
      if (!fee.ok || fee.value === null) return ask(`${fee.ok ? `${word}: enter an amount.` : fee.error} What is the ${word.toLowerCase()}?`);
      budget.feeCents = fee.value;
    }
    if (input.budgetHours !== undefined) {
      const h = parseHours(input.budgetHours);
      if (!h.ok) return ask(`Hours budget: ${h.error}. What is the hours budget?`);
      budget.budgetMinutes = h.value;
    }
    if (input.startsOn !== undefined) budget.startsOn = input.startsOn;
    if (input.endsOn !== undefined) budget.endsOn = input.endsOn;
    if (budget.startsOn && budget.endsOn && budget.endsOn < budget.startsOn) return ask("The end date is before the start date. What are the dates?");
  }
  const rename = input.rename?.trim() || null;
  const archive = input.archive ?? null;
  if (!rename && !terms && !type && !budget && add.value.length === 0 && remove.length === 0 && rate.value === null && archive === null) {
    if (input.type) return refuse(`${project.clientName} / ${project.name} is already ${TYPE_WORDS[input.type].toLowerCase()}.`);
    return ask(`What should change on ${project.clientName} / ${project.name}?`);
  }
  if (archive !== null && archive === project.archived) {
    return refuse(`${project.clientName} / ${project.name} is already ${project.archived ? "archived" : "active"}.`);
  }
  return {
    ok: true,
    value: { kind: "change", project, rename, terms, add: add.value.filter((p) => !project.peopleIds.includes(p.id)), remove, rateCents: rate.value, archive, type, budget },
  };
}

/** A billed amount for one project and month: owner and admin, on a retainer, fixed-fee or hourly project. */
export function resolveBilling(input: ProposeBillingInput, l: ManageLookup): ManageResolved {
  if (l.role !== "owner" && l.role !== "admin") return refuse("Only an owner or admin can record a billed amount.");
  const f = findProject(l, input.project);
  if (!f.ok) return f.result;
  if (!["retainer", "fixed_fee", "hourly"].includes(f.value.type)) return refuse("Only a retainer, fixed-fee or hourly project has billed amounts.");
  const amount = parseMoney(input.amount);
  if (!amount.ok) return ask(`${amount.error}. How much was billed?`);
  return { ok: true, value: { kind: "billing", project: f.value, month: input.month, cents: amount.value, note: (input.note ?? "").trim() } };
}

/** An expense for the person asking, on a project they can see. The category is matched by name when it is added. */
export function resolveExpense(input: ProposeExpenseInput, l: ManageLookup): ManageResolved {
  const f = findProject(l, input.project);
  if (!f.ok) return f.result;
  let cents: number | null = null;
  if (input.units === undefined) {
    if (!input.amount) return ask("How much was the expense?");
    const amount = parseMoney(input.amount);
    if (!amount.ok) return ask(`${amount.error}. How much was the expense?`);
    cents = amount.value;
  }
  return { ok: true, value: { kind: "expense", project: f.value, category: input.category.trim(), date: input.date, cents, units: input.units ?? null, notes: (input.notes ?? "").trim() } };
}

/** A draft invoice for a client's billable work in a date range: owner and admin. Nothing is sent. */
export function resolveInvoice(input: ProposeInvoiceInput, l: ManageLookup): ManageResolved {
  if (l.role !== "owner" && l.role !== "admin") return refuse("Only an owner or admin can make invoices.");
  const f = findClient(l, input.client);
  if (!f.ok) return f.result;
  if (input.from > input.to) return ask("Which dates should the invoice cover?");
  return { ok: true, value: { kind: "invoice", client: f.value, from: input.from, to: input.to } };
}

export function resolveClientStatus(input: ProposeClientStatusInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  const f = findClient(l, input.client);
  if (!f.ok) return f.result;
  const c = f.value;
  if (input.active === !c.archived) return refuse(`${c.name} is already ${c.archived ? "inactive" : "active"}.`);
  return { ok: true, value: { kind: "clientStatus", client: c, active: input.active, projects: input.active ? c.archivedWithClient : c.activeProjects } };
}

export function resolveInvite(input: ProposeInviteInput, l: ManageLookup): ManageResolved {
  if (l.role !== "owner" && l.role !== "admin") return refuse(`Your role is ${l.role === "manager" ? "Manager" : "Member"}. Only an owner or admin can invite people.`);
  if (input.role === "owner" && l.role !== "owner") return refuse("Only an owner can make someone an owner.");
  const existing = l.people.find((p) => norm(p.email) === norm(input.email));
  if (existing) return refuse(`${existing.name} (${existing.email}) is already in the workspace.`);
  return { ok: true, value: { kind: "invite", email: input.email.trim().toLowerCase(), name: input.name.trim(), role: input.role } };
}

export function resolveContract(input: ProposeContractInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  const f = findProject(l, input.project);
  if (!f.ok) return f.result;
  if (f.value.type === "internal" || f.value.type === "time_off") return refuse("Only a billable project has a contract.");
  if (input.renewal === "auto" && (!input.endsOn || !input.renewalTermMonths)) return ask("A contract that renews automatically needs an end date and a term in months. What are they?");
  return {
    ok: true,
    value: {
      kind: "contract",
      project: f.value,
      contract: { startsOn: input.startsOn, endsOn: input.endsOn ?? null, renewal: input.renewal, renewalTermMonths: input.renewalTermMonths ?? null, noticeDays: input.noticeDays },
    },
  };
}

export function resolveTeam(input: ProposeTeamInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  if (!isAdmin(l)) return refuse(ADMIN_GROUPS);
  const name = input.name.trim().replace(/\s+/g, " ");
  const same = (l.teams ?? []).find((t) => norm(t.name) === norm(name));
  if (same) return refuse(`A team named ${same.name} already exists${same.archived ? " and is archived" : ""}. Add people to it on the Team screen, under Teams.`);
  const people = readPeople(l, input.people.map((person) => ({ person })));
  if (!people.ok) return people.result;
  return { ok: true, value: { kind: "team", name, people: people.value } };
}

export function resolveProjectTeam(input: ProposeProjectTeamInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  const f = findProject(l, input.project);
  if (!f.ok) return f.result;
  const project = f.value;
  if (!manages(l, project)) return refuse(`You can change the teams only on projects you manage, and you do not manage ${project.clientName} / ${project.name}.`);
  const t = findTeam(l, input.team);
  if (!t.ok) return t.result;
  const team = t.value;
  const remove = input.remove === true;
  const on = (project.teamIds ?? []).includes(team.id);
  if (remove && !on) return refuse(`The ${team.name} team is not on ${project.clientName} / ${project.name}.`);
  if (!remove && on) return refuse(`The ${team.name} team is already on ${project.clientName} / ${project.name}.`);
  if (!remove && team.archived) return refuse(`The ${team.name} team is archived. Restore it on the Team screen first.`);
  const people = l.people
    .filter((p) => team.memberIds.includes(p.id) && (remove || !project.peopleIds.includes(p.id)))
    .map((p) => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl }));
  return { ok: true, value: { kind: "projectTeam", project, team: { id: team.id, name: team.name }, remove, people } };
}

export function resolveProjectGroup(input: ProposeProjectGroupInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  const name = input.name.trim().replace(/\s+/g, " ");
  const existing = (l.projectGroups ?? []).find((g) => norm(g.name) === norm(name)) ?? null;
  if (!existing && !isAdmin(l)) return refuse(ADMIN_GROUPS);
  if (existing?.archived) return refuse(`The ${existing.name} group is archived. Restore it on the Projects screen, under Groups, first.`);
  const projects: LookupProject[] = [];
  for (const ref of input.projects) {
    const f = findProject(l, ref);
    if (!f.ok) return f.result;
    if (!manages(l, f.value)) return refuse(`You can change the groups only on projects you manage, and you do not manage ${f.value.clientName} / ${f.value.name}.`);
    if (!projects.some((p) => p.id === f.value.id) && !(existing?.projectIds ?? []).includes(f.value.id)) projects.push(f.value);
  }
  if (existing && projects.length === 0) return refuse(`Those projects are already in the ${existing.name} group.`);
  return { ok: true, value: { kind: "projectGroup", group: existing ? { id: existing.id, name: existing.name } : null, name: existing?.name ?? name, projects } };
}

export function resolveClientParent(input: ProposeClientParentInput, l: ManageLookup): ManageResolved {
  if (l.role === "member") return refuse(MEMBER_REFUSAL);
  if (!isAdmin(l)) return refuse(ADMIN_GROUPS);
  const f = findClient(l, input.client);
  if (!f.ok) return f.result;
  const client = f.value;
  const before = client.parentId ? (l.clients.find((c) => c.id === client.parentId) ?? null) : null;
  if (input.parent === null) {
    if (!before) return refuse(`${client.name} has no parent client.`);
    return { ok: true, value: { kind: "clientParent", client, parent: null, before } };
  }
  const p = findClient(l, input.parent);
  if (!p.ok) return p.result;
  const parent = p.value;
  if (parent.id === client.id) return refuse("A client cannot be its own parent.");
  if (parent.parentId) return refuse(`${parent.name} is a child client of another client, so it cannot be a parent. Choose a top-level client.`);
  if (l.clients.some((c) => c.parentId === client.id)) return refuse(`${client.name} has child clients, so it cannot have a parent.`);
  if (before?.id === parent.id) return refuse(`${client.name} is already under ${parent.name}.`);
  return { ok: true, value: { kind: "clientParent", client, parent, before } };
}

/** "$4,000" from cents. */
export function dollarsText(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** "January 2027" from "2027-01". */
export function monthText(month: string): string {
  return new Date(`${month.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

/** The proposal in one line, for the tool result the model reads after Confirm. */
export function describeManage(p: ManageProposal): string {
  const hours = (m: number) => `${Math.round((m / 60) * 100) / 100} hours`;
  switch (p.kind) {
    case "client":
      return `client ${p.name}${p.website ? ` (${p.website})` : ""}`;
    case "project": {
      const client = "id" in p.client ? p.client.name : `new client ${p.client.newName}`;
      const terms = p.terms
        ? `, ${hours(p.terms.monthlyMinutes)} and ${p.terms.monthlyFeeCents !== null ? dollarsText(p.terms.monthlyFeeCents) : "no fee"} a month from ${monthText(p.terms.startMonth)}`
        : "";
      const fee = p.feeCents !== null ? `, ${p.type === "hourly" ? "cap" : "total fee"} ${dollarsText(p.feeCents)}` : "";
      const budget = p.budgetMinutes !== null ? `, hours budget ${hours(p.budgetMinutes)}` : "";
      return `${TYPE_WORDS[p.type].toLowerCase()} project ${p.name} for ${client}${terms}${fee}${budget}`;
    }
    case "change":
      return `changes to ${p.project.clientName} / ${p.project.name}${p.type ? `, now ${TYPE_WORDS[p.type].toLowerCase()}` : ""}`;
    case "billing":
      return `${dollarsText(p.cents)} billed for ${p.project.clientName} / ${p.project.name} in ${monthText(p.month)}`;
    case "expense":
      return `expense of ${p.cents !== null ? dollarsText(p.cents) : `${p.units} units`} for ${p.category} on ${p.project.clientName} / ${p.project.name}, ${p.date}`;
    case "invoice":
      return `draft invoice for ${p.client.name}, ${p.from} to ${p.to}`;
    case "clientStatus":
      return `${p.client.name} ${p.active ? "active" : "inactive"}, ${p.projects} ${p.projects === 1 ? "project" : "projects"} ${p.active ? "restored" : "archived"}`;
    case "invite":
      return `invite ${p.name} <${p.email}> as ${p.role}`;
    case "contract":
      return `contract on ${p.project.clientName} / ${p.project.name}`;
    case "team":
      return `team ${p.name} with ${p.people.length ? p.people.map((x) => x.name).join(", ") : "nobody yet"}`;
    case "projectTeam":
      return `${p.remove ? "remove" : "add"} the ${p.team.name} team ${p.remove ? "from" : "to"} ${p.project.clientName} / ${p.project.name}`;
    case "projectGroup":
      return `${p.group ? "add to" : "new"} project group ${p.name}: ${p.projects.map((x) => `${x.clientName} / ${x.name}`).join(", ") || "no projects"}`;
    case "clientParent":
      return p.parent ? `${p.client.name} under ${p.parent.name}` : `${p.client.name} as a top-level client`;
  }
}
