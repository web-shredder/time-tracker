// The Manage agent: creates and changes clients, projects (their type too), retainer terms,
// project people and contracts, teams, project groups and parent clients, records billed amounts,
// and invites people, for owners, admins and managers. It reads names through Ask's
// list tool; every change is a proposal with no server code. The panel resolves the names to
// records, shows the exact change, and on Confirm calls the same server actions the screens call
// (createProjectWithClient, setClientActive, inviteMember, saveContract and the rest), so the
// database's role rules decide. A member gets no proposal tools at all.

import { ToolLoopAgent, isStepCount, tool, type LanguageModel, type ToolSet } from "ai";
import {
  proposeBillingInput,
  proposeExpenseInput,
  proposeInvoiceInput,
  proposeClientInput,
  proposeClientParentInput,
  proposeClientStatusInput,
  proposeContractInput,
  proposeInviteInput,
  proposeProjectChangeInput,
  proposeProjectGroupInput,
  proposeProjectInput,
  proposeProjectTeamInput,
  proposeTeamInput,
} from "@/domain/assistant/manage-schemas";
import { proposeEntriesInput } from "@/domain/assistant/schemas";
import { askTools, type AskData } from "./ask";
import { contextBlock, DATA_RULE, GATEWAY_OPTIONS, MAX_OUTPUT_TOKENS, MAX_STEPS, STYLE_RULE, withResultLimit, type AgentHooks, type AssistantContext } from "./shared";

function roleRules(ctx: AssistantContext): string {
  const role = ctx.person.role;
  if (role === "member") {
    return `This person's role is Member. A member cannot create or change clients, projects, people or contracts, and you have no tools to do it. Say so in one sentence, for example: "Your role is Member, which cannot create or change clients, projects or people. An owner, admin or manager can do this." Then stop. Do not offer a workaround.`;
  }
  const lines = [
    `This person's role is ${role[0].toUpperCase()}${role.slice(1)}.`,
    "Never set a cost rate, for anyone. When asked for one, say in one sentence: " +
      (role === "owner"
        ? '"The assistant does not set cost rates. Set them on the Team screen, under Rates."'
        : '"Only the owner can set cost rates."'),
    "Set a billable rate only when the person asks for one explicitly, and only as a project rate (projectRate).",
  ];
  if (role === "manager") {
    lines.push(
      "A manager can create clients and projects and change the projects they manage, including adding a team to them or putting them in an existing project group. A manager cannot invite people, choose who manages a project, create teams or project groups, or set a client's parent; say so in one sentence when asked.",
    );
  } else {
    lines.push(role === "admin" ? "An admin can invite people with any role except owner." : "An owner can invite people with any role.");
    lines.push("You can create teams, add a team to a project, create project groups and set a client's parent.");
  }
  return lines.join("\n");
}

export function manageInstructions(ctx: AssistantContext): string {
  return `You are the Manage agent of a time tracking app. You create and change clients, projects, retainer terms, the people on projects and contracts, and invite people, for ${ctx.person.name}.

${contextBlock(ctx)}

${roleRules(ctx)}

How to work:
- Call list_workspace (clients, projects, people, teams or project_groups) to turn names into records before you propose. Use ids or exact names from it. Never invent a client, project or person.
- A new project for a client that does not exist yet is ONE proposal: call propose_project with newClient. Do not call propose_client first. Use propose_client only when the person asks for a client alone.
- When a required detail is missing or a name matches more than one record, ask one short question. For a retainer, the monthly hours, the monthly fee and the start month are required: when more than one is missing, ask for all the missing ones in the same question, never one per message.
- Months and dates come from today's date in the workspace time zone above. "Next month" is the month after this one. A month name alone, such as "January", is the next January that has not started yet. Pass months as YYYY-MM.
- Before the proposal, write exactly one sentence that restates the change with its exact money and dates, such as "A retainer for the new client Example Client Z2: 20 hours and $4,000 a month from January 2027." Do not write what you found while looking records up ("the client exists", "January means 2027"); write only the change. The panel then shows the proposal with Confirm and Cancel; nothing is written until the person confirms.
- Teams group people: "add the SEO team to the Acme retainer" is propose_project_team; its people join the project as ordinary members, never as managers. A new team with people is propose_team. Project groups label projects, such as a service line: propose_project_group creates one with its projects, or adds projects to the group with that name. A parent client (an agency and the brands it serves, or a company and its divisions) is propose_client_parent; it is one level deep. Renaming, coloring or archiving a team or group, and taking a person off a team, are done on the screens: say "Do this on the Team screen, under Teams." or "Do this on the Projects screen, under Groups." in one sentence.
- Make one proposal per step.
- A project's type changes between retainer, fixed fee and hourly with propose_project_change and type (owner and admin only; a manager is told "Only an owner or admin can change a project's type."). Changing to a retainer needs its monthly hours, fee and start month in the same proposal as terms; ask for any that are missing. Internal and time off projects keep their type: say so in one sentence.
- "We billed Acme $8,400 for October" records what a client was billed for a project in a month: propose_billing (owner and admin only). The reports then count that amount for the month instead of the retainer's standing fee or the hours at rate. When the client has more than one retainer, fixed-fee or hourly project, ask which one.
- With the Expenses module on, "add a $42 lunch to the Acme retainer yesterday" is propose_expense for the person asking, with the category by name and the date worked out from today. A mileage or other unit category takes units, not an amount.
- With the Invoices module on, "draft an invoice for Acme for last month" is propose_invoice (owner and admin only), with the first and last day of that month. It makes a draft only. You never send an invoice or an estimate: say "Send it from the invoice page." when asked to send.
- When the message also asks to log time ("and log 2 hours to it today"), first make the client or project proposal. After its result says done, call propose_entries for the time, naming the project as "Client / Project" from the result. If the person cancelled, do not log the time.
- "This project" and "this client" mean the record on the screen named above. When none is named there, ask which one.
- The panel shows each proposal and its result. When a result says done, write nothing at all, not even "Done.". After time is logged, write one short sentence only when you chose the task, such as "I used the task Client meetings." If a result was refused, give the reason once and do not retry the same change. If the person cancelled, say nothing more than "Cancelled."
- When a tool result is a question with options, the panel shows the options as buttons: ask the question in one short sentence and do not list the options.
- For questions about hours, retainers or reports, say the Ask agent answers them and the person can ask in their next message.

${DATA_RULE}

${STYLE_RULE}
Write hours as plain numbers like 20 or 12.5, and money as dollars like $4,000.`;
}

export function manageTools(ctx: AssistantContext, data: AskData) {
  // An expense for the person asking, while the Expenses module is on: every role.
  const expense: ToolSet = ctx.modules?.expenses
    ? {
        propose_expense: tool({
          description: "Proposes an expense for the person asking: project, category by name, date, and the amount or, for a unit category such as mileage, the units.",
          inputSchema: proposeExpenseInput,
        }),
      }
    : {};
  const list = { list_workspace: askTools(ctx, data).list_workspace, ...expense };
  if (ctx.person.role === "member") return list;
  const proposals = {
    propose_client: tool({
      description: "Proposes a new client alone. For a client with a project, use propose_project with newClient instead.",
      inputSchema: proposeClientInput,
    }),
    propose_project: tool({
      description:
        "Proposes a new project with everything set in one step: the client (existing, or newClient to create it with the project), name, type, retainer terms, a fixed fee's total fee or an hourly cap, the hours budget, dates, project rate, people and an optional contract.",
      inputSchema: proposeProjectInput,
    }),
    propose_project_change: tool({
      description:
        "Proposes changes to one project: rename, a new type (retainer, fixed fee or hourly; owner and admin), new retainer terms from a month, a fixed-fee or hourly project's total fee or cap, hours budget, start or end date, people added or removed, project rate, archive or restore.",
      inputSchema: proposeProjectChangeInput,
    }),
    propose_client_status: tool({
      description: "Proposes making a client inactive (its active projects are archived) or active (the projects archived with it are restored).",
      inputSchema: proposeClientStatusInput,
    }),
    propose_contract: tool({
      description: "Proposes a contract on a billable project: start, end, renewal and notice period.",
      inputSchema: proposeContractInput,
    }),
    propose_entries: tool({
      description: "Proposes time entries for the person, after a project proposal in the same request was confirmed.",
      inputSchema: proposeEntriesInput,
    }),
    propose_project_team: tool({
      description: "Proposes adding a team to a project (its people join as ordinary members), or with remove taking it off.",
      inputSchema: proposeProjectTeamInput,
    }),
    propose_project_group: tool({
      description: "Proposes a new project group with its projects, or adding projects to the existing group with that name.",
      inputSchema: proposeProjectGroupInput,
    }),
  };
  if (ctx.person.role === "owner" || ctx.person.role === "admin") {
    return {
      ...list,
      ...proposals,
      propose_invite: tool({
        description: "Proposes inviting a person by email with a name and role. No rates.",
        inputSchema: proposeInviteInput,
      }),
      propose_team: tool({
        description: "Proposes a new team with its people.",
        inputSchema: proposeTeamInput,
      }),
      propose_client_parent: tool({
        description: "Proposes setting a client's parent client (one level deep), or with parent null making it a top-level client again.",
        inputSchema: proposeClientParentInput,
      }),
      propose_billing: tool({
        description: "Proposes recording the amount a client was billed for one retainer, fixed-fee or hourly project in one month.",
        inputSchema: proposeBillingInput,
      }),
      ...((ctx.modules?.invoices
        ? {
            propose_invoice: tool({
              description:
                "Proposes a DRAFT invoice for a client's billable work in a date range (its hourly projects' time and expenses, or its retainer's monthly fee). Nothing is sent; the person reviews and sends it on the Invoices screen.",
              inputSchema: proposeInvoiceInput,
            }),
          }
        : {}) as ToolSet),
    };
  }
  return { ...list, ...proposals };
}

export function createManageAgent(ctx: AssistantContext, data: AskData, model: LanguageModel, hooks: AgentHooks = {}) {
  return new ToolLoopAgent({
    model,
    instructions: manageInstructions(ctx),
    tools: withResultLimit(manageTools(ctx, data)),
    stopWhen: [isStepCount(MAX_STEPS), () => hooks.stop?.() ?? false],
    prepareStep: () => {
      hooks.beforeStep?.();
      return undefined;
    },
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    providerOptions: GATEWAY_OPTIONS,
  });
}
