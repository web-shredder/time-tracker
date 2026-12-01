// The Manage agent with mock models: routing of the three kinds and a mixed request, one proposal
// that creates a client and a project, a question for an ambiguous client, a member refused before
// any proposal, a client status proposal that states the project count, and the usage row's agent.
import { readUIMessageStream, simulateReadableStream, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { resolveBilling, resolveClientStatus, resolveInvite, resolveProject, resolveProjectChange, type ManageLookup } from "../../domain/assistant/manage-resolve";
import { proposeProjectInput } from "../../domain/assistant/manage-schemas";
import type { AssistantMessage } from "../../domain/assistant/messages";
import type { AskData } from "./agents/ask";
import type { LogData } from "./agents/log";
import { manageInstructions, manageTools } from "./agents/manage";
import type { AssistantContext } from "./agents/shared";
import { ruleRoute } from "./router";
import { runAssistant } from "./run";

const ME = "33333333-3333-4333-8333-333333333333";
const CLIENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLIENT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PROJECT_H = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PROJECT_I = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const ctxFor = (role: AssistantContext["person"]["role"]): AssistantContext => ({
  slug: "e2e",
  workspaceName: "Example Workspace",
  timezone: "America/Chicago",
  today: "2026-11-30",
  weekday: "Monday",
  weekStartsOn: 1,
  notesRequired: true,
  person: { memberId: ME, name: "Example Person", role, weeklyCapacityMinutes: 2400 },
  screen: { label: "Projects" },
});

const lookup = (role: ManageLookup["role"] = "owner"): ManageLookup => ({
  role,
  me: ME,
  clients: [
    { id: CLIENT_A, name: "Example Client A", archived: false, logoUrl: null, activeProjects: 2, archivedWithClient: 0 },
    { id: CLIENT_B, name: "Example Client AB", archived: false, logoUrl: null, activeProjects: 1, archivedWithClient: 0 },
    { id: CLIENT_C, name: "Example Client C", archived: true, logoUrl: null, activeProjects: 0, archivedWithClient: 3 },
  ],
  projects: [
    { id: PROJECT_H, name: "Site build", clientId: CLIENT_A, clientName: "Example Client A", type: "hourly", archived: false, peopleIds: [ME] },
    { id: PROJECT_I, name: "Operations", clientId: CLIENT_A, clientName: "Example Client A", type: "internal", archived: false, peopleIds: [ME] },
  ],
  people: [{ id: ME, name: "Example Person", email: "person@example.com", role, avatarUrl: null }],
});

const askData: AskData = {
  options: async () => ({
    ok: true,
    value: { clients: [{ id: CLIENT_A, name: "Example Client A", inactive: false }], projects: [], tasks: [], people: [{ id: ME, name: "Example Person" }] },
  }),
} as unknown as AskData;
const logData = {} as LogData;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

type Step = { toolCall?: { name: string; input: object }; text?: string };

function scripted(steps: Step[]) {
  let n = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[Math.min(n, steps.length - 1)];
      n += 1;
      const chunks: object[] = step.toolCall
        ? [
            { type: "tool-call", toolCallId: `call-${n}`, toolName: step.toolCall.name, input: JSON.stringify(step.toolCall.input) },
            { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
          ]
        : [
            { type: "text-start", id: `t${n}` },
            { type: "text-delta", id: `t${n}`, delta: step.text ?? "" },
            { type: "text-end", id: `t${n}` },
            { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
          ];
      return { stream: simulateReadableStream({ chunks }) } as never;
    },
  });
}

const noRouter = new MockLanguageModelV4({
  doGenerate: async () => {
    throw new Error("The router model should not be called: the rules route these messages.");
  },
});

async function run(role: AssistantContext["person"]["role"], model: MockLanguageModelV4, messages: AssistantMessage[], recorded: string[] = []) {
  const response = await runAssistant({
    ctx: ctxFor(role),
    messages,
    models: { agent: model, agentId: "anthropic/claude-sonnet-5.5", router: noRouter, routerId: "anthropic/claude-haiku-5.5" },
    logData,
    askData,
    budgetCents: 500,
    recordUsage: async (agent: string) => {
      recorded.push(agent);
    },
  });
  const chunks: UIMessageChunk[] = (await response.text())
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
  let message: AssistantMessage | undefined;
  const last = messages.at(-1);
  for await (const m of readUIMessageStream<AssistantMessage>({
    message: last?.role === "assistant" ? last : undefined,
    stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }),
  })) {
    message = m;
  }
  return message!;
}

const user = (text: string): AssistantMessage => ({ id: `u-${text.length}`, role: "user", parts: [{ type: "text", text }] });

describe("routing", () => {
  it("sends creating and changing clients, projects, people and rates to Manage", () => {
    for (const text of [
      "add a retainer for Example Client Z2 at 20 hours and $4,000 a month starting January",
      "make Example Client Z2 inactive",
      "invite pat@example.com as a manager",
      "set Riley's cost rate to $50",
      "Create a new client called Example Client Q",
      "rename the Acme project to Launch",
      "add Riley to the Acme retainer",
      "change the Acme retainer to 30 hours a month from January",
    ]) {
      expect([text, ruleRoute(text)]).toEqual([text, "manage"]);
    }
  });

  it("keeps the person's own time with Log and questions with Ask", () => {
    expect(ruleRoute("log 2 hours to Acme retainer today")).toBe("log");
    expect(ruleRoute("add 2 hours to the Acme retainer yesterday")).toBe("log");
    expect(ruleRoute("Which projects had no time this month?")).toBe("ask");
    expect(ruleRoute("How many hours are left on the Acme retainer?")).toBe("ask");
    expect(ruleRoute("Which new projects had no time this month?")).toBe("ask");
    expect(ruleRoute("start a timer on Search retainer")).toBe("log");
  });

  it("sends a mixed request to Manage, which handles the project first and then the time", () => {
    expect(ruleRoute("create a retainer for Acme and log 2 hours to it today")).toBe("manage");
    const tools = manageTools(ctxFor("owner"), askData);
    expect(Object.keys(tools)).toContain("propose_entries");
    expect(manageInstructions(ctxFor("owner"))).toContain("first make the client or project proposal");
  });

  it("sends a reply to Manage's question back to Manage", () => {
    expect(ruleRoute("20 hours, $4,000, January", false, true)).toBe("manage");
  });
});

describe("Manage agent", () => {
  it("creates a new client and its project in one proposal, waits for Confirm, and records the usage as manage", async () => {
    const input = {
      newClient: { name: "Example Client Z2" },
      type: "retainer",
      terms: { monthlyHours: "20", monthlyFee: "$4,000", startMonth: "2027-01" },
    };
    const model = scripted([
      { toolCall: { name: "list_workspace", input: { kind: "clients" } } },
      { toolCall: { name: "propose_project", input } },
    ]);
    const recorded: string[] = [];
    const message = await run("owner", model, [user("add a retainer for Example Client Z2 at 20 hours and $4,000 a month starting January")], recorded);
    expect(message.metadata?.agent).toBe("manage");
    const proposals = message.parts.filter((p) => p.type === "tool-propose_project");
    expect(proposals).toHaveLength(1);
    expect(proposals[0] && "state" in proposals[0] ? proposals[0].state : null).toBe("input-available");
    expect(model.doStreamCalls).toHaveLength(2);
    expect(recorded).toEqual(["manage"]);

    const resolved = resolveProject(proposeProjectInput.parse(input), lookup("owner"));
    expect(resolved.ok && resolved.value.kind === "project" ? resolved.value : null).toMatchObject({
      client: { newName: "Example Client Z2", website: null },
      name: "Retainer",
      terms: { monthlyMinutes: 1200, monthlyFeeCents: 400000, startMonth: "2027-01", rolloverMonths: 0 },
      people: [{ id: ME, manager: false }],
    });
  });

  it("asks which client when a name matches more than one", () => {
    const r = resolveProject(proposeProjectInput.parse({ client: "Example Client A", type: "hourly" }), {
      ...lookup(),
      clients: lookup().clients.map((c) => (c.id === CLIENT_B ? { ...c, name: "Example Client A" } : c)),
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && "clarify" in r ? r.clarify.question : "").toMatch(/More than one client matches/);
    const partial = resolveProject(proposeProjectInput.parse({ client: "Example", type: "hourly" }), lookup());
    expect(!partial.ok && "clarify" in partial ? partial.clarify.options : []).toEqual(["Example Client A", "Example Client AB", "Example Client C"]);
  });

  it("asks for the retainer's hours, fee and start month in one question", () => {
    const r = resolveProject(proposeProjectInput.parse({ client: CLIENT_A, type: "retainer" }), lookup());
    expect(!r.ok && "clarify" in r ? r.clarify.question : "").toBe("What are the monthly hours, the monthly fee and the start month for the retainer?");
  });

  it("refuses a member before any proposal: no proposal tools, a plain sentence, and the resolver refuses too", async () => {
    const tools = manageTools(ctxFor("member"), askData);
    expect(Object.keys(tools)).toEqual(["list_workspace"]);
    expect(manageInstructions(ctxFor("member"))).toContain("Your role is Member, which cannot create or change clients, projects or people.");
    const model = scripted([{ text: "Your role is Member, which cannot create or change clients, projects or people. An owner, admin or manager can do this." }]);
    const message = await run("member", model, [user("create a new client called Example Client Q")]);
    expect(message.metadata?.agent).toBe("manage");
    expect(message.parts.some((p) => p.type.startsWith("tool-propose"))).toBe(false);
    const r = resolveProject(proposeProjectInput.parse({ client: CLIENT_A, type: "hourly" }), lookup("member"));
    expect(!r.ok && "refused" in r ? r.refused : "").toMatch(/Your role is Member/);
  });

  it("states in the client status proposal how many projects are archived or restored", () => {
    const off = resolveClientStatus({ client: "Example Client A", active: false }, lookup());
    expect(off.ok && off.value.kind === "clientStatus" ? off.value.projects : -1).toBe(2);
    const on = resolveClientStatus({ client: "Example Client C", active: true }, lookup());
    expect(on.ok && on.value.kind === "clientStatus" ? on.value.projects : -1).toBe(3);
    const again = resolveClientStatus({ client: "Example Client C", active: false }, lookup());
    expect(!again.ok && "refused" in again ? again.refused : "").toBe("Example Client C is already inactive.");
  });

  it("never offers a cost rate tool, and invites only as an owner or admin", () => {
    for (const role of ["owner", "admin", "manager"] as const) {
      const names = Object.keys(manageTools(ctxFor(role), askData));
      expect(names.some((n) => /cost/.test(n))).toBe(false);
      expect(names.includes("propose_invite")).toBe(role !== "manager");
    }
    expect(manageInstructions(ctxFor("admin"))).toContain('"Only the owner can set cost rates."');
    const ownerInvite = resolveInvite({ email: "pat@example.com", name: "Pat", role: "owner" }, lookup("admin"));
    expect(!ownerInvite.ok && "refused" in ownerInvite ? ownerInvite.refused : "").toBe("Only an owner can make someone an owner.");
  });

  it("changes a project's type in its change proposal, for an owner or admin only, with terms when it becomes a retainer", async () => {
    const r = resolveProjectChange(
      { project: "Example Client A / Site build", type: "retainer", terms: { monthlyHours: "20", monthlyFee: "$4,000", startMonth: "2026-12" } },
      lookup("admin"),
    );
    expect(r.ok && r.value.kind === "change" ? [r.value.type, r.value.terms?.monthlyFeeCents] : null).toEqual(["retainer", 400_000]);
    const manager = resolveProjectChange({ project: "Example Client A / Site build", type: "retainer" }, lookup("manager"));
    expect(!manager.ok && "refused" in manager ? manager.refused : "").toBe("Only an owner or admin can change a project's type.");
    const internal = resolveProjectChange({ project: "Example Client A / Operations", type: "hourly" }, lookup());
    expect(!internal.ok && "refused" in internal ? internal.refused : "").toMatch(/Internal and time off projects keep theirs/);
    const same = resolveProjectChange({ project: "Example Client A / Site build", type: "hourly" }, lookup());
    expect(!same.ok && "refused" in same ? same.refused : "").toBe("Example Client A / Site build is already hourly.");
    // The model calls propose_project_change with type; the panel waits for Confirm.
    const message = await run("owner", scripted([{ toolCall: { name: "propose_project_change", input: { project: PROJECT_H, type: "retainer", terms: { monthlyHours: "20", monthlyFee: "$4,000", startMonth: "2026-12" } } } }]), [user("change Site build to a retainer, 20 hours and $4,000 a month from December")]);
    expect(message.metadata?.agent).toBe("manage");
    expect(message.parts.some((p) => p.type === "tool-propose_project_change")).toBe(true);
  });

  it("records a billed amount with propose_billing, for an owner or admin only", async () => {
    for (const role of ["owner", "admin", "manager"] as const) {
      expect(Object.keys(manageTools(ctxFor(role), askData)).includes("propose_billing")).toBe(role !== "manager");
    }
    const r = resolveBilling({ project: "Site build", month: "2026-10", amount: "$8,400", note: "Invoice 1042" }, lookup("admin"));
    expect(r).toEqual({
      ok: true,
      value: { kind: "billing", project: expect.objectContaining({ id: PROJECT_H }), month: "2026-10", cents: 840_000, note: "Invoice 1042" },
    });
    const manager = resolveBilling({ project: "Site build", month: "2026-10", amount: "$8,400" }, lookup("manager"));
    expect(!manager.ok && "refused" in manager ? manager.refused : "").toBe("Only an owner or admin can record a billed amount.");
    const internal = resolveBilling({ project: "Operations", month: "2026-10", amount: "100" }, lookup());
    expect(!internal.ok && "refused" in internal ? internal.refused : "").toBe("Only a retainer, fixed-fee or hourly project has billed amounts.");
    const message = await run("owner", scripted([{ toolCall: { name: "propose_billing", input: { project: PROJECT_H, month: "2026-10", amount: "$8,400" } } }]), [
      user("we billed Example Client A $8,400 for October on Site build"),
    ]);
    expect(message.metadata?.agent).toBe("manage");
    expect(message.parts.some((p) => p.type === "tool-propose_billing")).toBe(true);
  });

  it("names the screen's record for this project", () => {
    const ctx = { ...ctxFor("owner"), screen: { label: "project page", project: { id: CLIENT_A, name: "Retainer", clientName: "Example Client A" } } };
    expect(manageInstructions(ctx)).toContain('"This project" is Example Client A / Retainer');
  });
});
