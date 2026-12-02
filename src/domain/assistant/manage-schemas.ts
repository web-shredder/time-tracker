// Input schemas of the Manage agent's proposal tools. Like the Log agent's write tools they have no
// server code: the model's call goes to the panel, which resolves names to records, shows the
// exact change and writes only after the person presses Confirm, through the same server actions
// the screens call (createProjectWithClient, setClientActive, inviteMember and the rest).

import { z } from "zod";

const clientRef = z.string().min(1).max(200).describe("The client's id from list_workspace, or its exact name.");
const projectRef = z
  .string()
  .min(1)
  .max(300)
  .describe('The project\'s id from list_workspace, or "Client / Project" as list_workspace names it.');
const personRef = z.string().min(1).max(200).describe("The person's id from list_workspace, or their exact name or email.");
const money = z.string().min(1).max(30).describe('Dollars as the person said them, like "$4,000" or "4000".');
const hours = z.string().min(1).max(20).describe('Hours, like "20" or "12.5".');
const month = z.string().regex(/^\d{4}-\d{2}$/).describe("YYYY-MM, worked out from today's date in the workspace time zone.");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD");

export const PROJECT_TYPES = ["retainer", "fixed_fee", "hourly", "internal", "time_off"] as const;

export const proposeClientInput = z.object({
  name: z.string().min(1).max(200).describe("The new client's name, as the person wrote it."),
  website: z.string().max(200).optional().describe("The client's website domain, like example.com, only when the person gave one."),
});

const terms = z.object({
  monthlyHours: hours,
  monthlyFee: money.optional().describe("Leave out only when the person said the retainer has no fee."),
  startMonth: month,
  rolloverMonths: z.number().int().min(0).max(3).optional(),
});

const contract = z.object({
  endsOn: date.optional().describe("Leave out for no end date."),
  renewal: z.enum(["auto", "manual", "none"]).describe("auto: renews automatically; manual: renewed by a new agreement; none: does not renew."),
  renewalTermMonths: z.number().int().min(1).max(120).optional().describe("For auto renewal only."),
  noticeDays: z.number().int().min(0).max(730),
});

export const proposeProjectInput = z.object({
  client: clientRef.optional().describe("An existing client. Leave out when newClient is given."),
  newClient: proposeClientInput.optional().describe("A client to create with the project, when no existing client matches."),
  name: z.string().min(1).max(200).optional().describe('The project name. Leave out to use the type, such as "Retainer".'),
  type: z.enum(PROJECT_TYPES),
  terms: terms.optional().describe("Retainer only: all three of hours, fee and start month."),
  fee: money.optional().describe("Fixed fee: the total fee. Hourly: the cap, the most the client pays. Fixed fee and hourly only, and only when the person gave one."),
  budgetHours: hours.optional().describe("Fixed fee and hourly only: the hours budget, only when the person gave one. Never work it out from the fee."),
  startsOn: date.optional().describe("Fixed fee and hourly only."),
  endsOn: date.optional().describe("Fixed fee and hourly only."),
  projectRate: money.optional().describe("A billable rate for the whole project, only when the person asked for one."),
  people: z
    .array(z.object({ person: personRef, manager: z.boolean().optional() }))
    .max(30)
    .optional()
    .describe("People to add. The person asking is added unless they say otherwise."),
  openToAll: z.boolean().optional(),
  contract: contract.optional(),
});

export const proposeProjectChangeInput = z.object({
  project: projectRef,
  rename: z.string().min(1).max(200).optional(),
  terms: terms.optional().describe("Retainer only: new terms from a start month; earlier months keep their terms."),
  addPeople: z.array(z.object({ person: personRef, manager: z.boolean().optional() })).max(30).optional(),
  removePeople: z.array(personRef).max(30).optional(),
  projectRate: money.optional().describe("A new billable rate for the whole project, only when the person asked."),
  fee: money.optional().describe("Fixed fee and hourly only: a new total fee (fixed fee) or cap (hourly)."),
  budgetHours: hours.optional().describe("Fixed fee and hourly only: a new hours budget. Never work it out from the fee."),
  startsOn: date.optional().describe("Fixed fee and hourly only: a new start date."),
  endsOn: date.optional().describe("Fixed fee and hourly only: a new end date."),
  archive: z.boolean().optional().describe("true archives the project, false restores it."),
  type: z
    .enum(["retainer", "fixed_fee", "hourly"])
    .optional()
    .describe("A new type, between retainer, fixed fee and hourly only (owner and admin). Changing to retainer usually comes with terms."),
});

export const proposeBillingInput = z.object({
  project: projectRef,
  month: month.describe("The month billed, YYYY-MM, worked out from today's date in the workspace time zone."),
  amount: money.describe('The amount billed for that month, like "$8,400".'),
  note: z.string().max(500).optional().describe("A short note, such as the invoice number, only when the person gave one."),
});

export const proposeExpenseInput = z.object({
  project: projectRef,
  category: z.string().min(1).max(100).describe("The expense category as the person said it, such as Travel, Meals or Mileage."),
  date: date.describe("The day of the expense, worked out from today's date in the workspace time zone."),
  amount: money.optional().describe("The amount, for a category without units."),
  units: z.number().min(0).max(1000000).optional().describe("The count, for a category with units such as miles."),
  notes: z.string().max(500).optional().describe("A short note, only when the person gave one."),
});

export const proposeInvoiceInput = z.object({
  client: clientRef,
  from: date.describe("The first day of the work to invoice, such as the first day of last month."),
  to: date.describe("The last day of the work to invoice."),
});

export const proposeClientStatusInput = z.object({
  client: clientRef,
  active: z.boolean().describe("false makes the client inactive and archives its active projects; true makes it active and restores them."),
});

export const proposeInviteInput = z.object({
  email: z.string().email().max(254),
  name: z.string().min(1).max(120).describe("The person's name. Ask for it when the person did not give one and the email does not show it."),
  role: z.enum(["owner", "admin", "manager", "member"]),
});

export const proposeContractInput = z.object({
  project: projectRef,
  startsOn: date.describe("Usually the project's or retainer's start."),
  ...contract.shape,
});

const teamRef = z.string().min(1).max(200).describe("The team's id from list_workspace (teams), or its exact name.");

export const proposeTeamInput = z.object({
  name: z.string().min(1).max(60).describe("The new team's name, as the person wrote it."),
  people: z.array(personRef).max(50).describe("The people on the team. An empty list when the person named nobody."),
});

export const proposeProjectTeamInput = z.object({
  project: projectRef,
  team: teamRef,
  remove: z.boolean().optional().describe("true takes the team off the project; leave out to add it."),
});

export const proposeProjectGroupInput = z.object({
  name: z
    .string()
    .min(1)
    .max(60)
    .describe("The project group's name. When a group with this name exists, the projects are added to it."),
  projects: z.array(projectRef).max(100).describe("The projects to put in the group. An empty list when the person named none."),
});

export const proposeClientParentInput = z.object({
  client: clientRef.describe("The child client: its id from list_workspace, or its exact name."),
  parent: z
    .string()
    .min(1)
    .max(200)
    .nullable()
    .describe("The parent client's id or exact name, or null to make the client a top-level client again."),
});

export type ProposeTeamInput = z.infer<typeof proposeTeamInput>;
export type ProposeProjectTeamInput = z.infer<typeof proposeProjectTeamInput>;
export type ProposeProjectGroupInput = z.infer<typeof proposeProjectGroupInput>;
export type ProposeClientParentInput = z.infer<typeof proposeClientParentInput>;
export type ProposeClientInput = z.infer<typeof proposeClientInput>;
export type ProposeProjectInput = z.infer<typeof proposeProjectInput>;
export type ProposeProjectChangeInput = z.infer<typeof proposeProjectChangeInput>;
export type ProposeClientStatusInput = z.infer<typeof proposeClientStatusInput>;
export type ProposeInviteInput = z.infer<typeof proposeInviteInput>;
export type ProposeContractInput = z.infer<typeof proposeContractInput>;
export type ProposeBillingInput = z.infer<typeof proposeBillingInput>;
export type ProposeExpenseInput = z.infer<typeof proposeExpenseInput>;
export type ProposeInvoiceInput = z.infer<typeof proposeInvoiceInput>;

/** The Manage agent's tools that wait for the person's Confirm. */
export const MANAGE_PROPOSAL_TOOLS = [
  "propose_client",
  "propose_project",
  "propose_project_change",
  "propose_client_status",
  "propose_invite",
  "propose_contract",
  "propose_team",
  "propose_project_team",
  "propose_project_group",
  "propose_client_parent",
  "propose_billing",
  "propose_expense",
  "propose_invoice",
] as const;
export type ManageProposalTool = (typeof MANAGE_PROPOSAL_TOOLS)[number];
