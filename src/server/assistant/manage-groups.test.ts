// The Manage agent's group tools with mock models: which roles get them, routing of group requests
// to Manage, a scripted run that ends in a team proposal waiting for Confirm, and the resolvers for
// a new team, a team added to a project, a project group and a parent client, with their refusals.
import { readUIMessageStream, simulateReadableStream, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import {
  describeManage,
  resolveClientParent,
  resolveProjectGroup,
  resolveProjectTeam,
  resolveTeam,
  type ManageLookup,
} from "../../domain/assistant/manage-resolve";
import { MANAGE_PROPOSAL_TOOLS } from "../../domain/assistant/manage-schemas";
import type { AssistantMessage } from "../../domain/assistant/messages";
import type { AskData } from "./agents/ask";
import { askTools } from "./agents/ask";
import type { LogData } from "./agents/log";
import { manageInstructions, manageTools } from "./agents/manage";
import type { AssistantContext } from "./agents/shared";
import { ruleRoute } from "./router";
import { runAssistant } from "./run";

const ME = "33333333-3333-4333-8333-333333333333";
const PIA = "44444444-4444-4444-8444-444444444444";
const PAX = "55555555-5555-4555-8555-555555555555";
const AGENCY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRAND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LOOSE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RETAINER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SITE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SEO = "11111111-1111-4111-8111-111111111111";
const OLD = "22222222-2222-4222-8222-222222222222";
const WEBSITES = "66666666-6666-4666-8666-666666666666";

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

const client = (id: string, name: string, parentId: string | null = null) => ({
  id,
  name,
  archived: false,
  logoUrl: null,
  activeProjects: 1,
  archivedWithClient: 0,
  parentId,
});

const lookup = (role: ManageLookup["role"] = "owner"): ManageLookup => ({
  role,
  me: ME,
  clients: [client(AGENCY, "Example Agency"), client(BRAND, "Example Brand", AGENCY), client(LOOSE, "Example Loose")],
  projects: [
    { id: RETAINER, name: "Retainer", clientId: LOOSE, clientName: "Example Loose", type: "retainer", archived: false, peopleIds: [ME, PIA], managerIds: [ME], teamIds: [] },
    { id: SITE, name: "Website build", clientId: AGENCY, clientName: "Example Agency", type: "hourly", archived: false, peopleIds: [], managerIds: [], teamIds: [SEO] },
  ],
  people: [
    { id: ME, name: "Example Person", email: "person@example.com", role, avatarUrl: null },
    { id: PIA, name: "Pia Example", email: "pia@example.com", role: "member", avatarUrl: null },
    { id: PAX, name: "Pax Example", email: "pax@example.com", role: "member", avatarUrl: null },
  ],
  teams: [
    { id: SEO, name: "SEO", archived: false, memberIds: [PIA, PAX] },
    { id: OLD, name: "Old", archived: true, memberIds: [PAX] },
  ],
  projectGroups: [{ id: WEBSITES, name: "Websites", archived: false, projectIds: [SITE] }],
});

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

function scripted(steps: { toolCall?: { name: string; input: object }; text?: string }[]) {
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

const askData = {
  options: async () => ({
    ok: true,
    value: {
      clients: [
        { id: AGENCY, name: "Example Agency", inactive: false },
        { id: BRAND, name: "Example Brand", inactive: false },
      ],
      projects: [{ id: SITE, name: "Website build", clientId: AGENCY, type: "hourly", archived: false }],
      tasks: [],
      people: [
        { id: PIA, name: "Pia Example" },
        { id: PAX, name: "Pax Example" },
      ],
    },
  }),
  groups: async () => ({
    ok: true,
    value: {
      teams: [{ id: SEO, name: "SEO", color: 1, archived: false, memberIds: [PIA, PAX] }],
      projectGroups: [{ id: WEBSITES, name: "Websites", color: 2, sortOrder: 1, archived: false, projectIds: [SITE, RETAINER] }],
      taskGroups: [],
      clientParents: { [BRAND]: AGENCY },
    },
  }),
} as unknown as AskData;

const user = (text: string): AssistantMessage => ({ id: `u-${text.length}`, role: "user", parts: [{ type: "text", text }] });

async function run(role: AssistantContext["person"]["role"], model: MockLanguageModelV4, messages: AssistantMessage[]) {
  const response = await runAssistant({
    ctx: ctxFor(role),
    messages,
    models: { agent: model, agentId: "anthropic/claude-sonnet-5.5", router: noRouter, routerId: "anthropic/claude-haiku-5.5" },
    logData: {} as LogData,
    askData,
    budgetCents: 500,
    recordUsage: async () => {},
  });
  const chunks: UIMessageChunk[] = (await response.text())
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
  let message: AssistantMessage | undefined;
  for await (const m of readUIMessageStream<AssistantMessage>({
    stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }),
  })) {
    message = m;
  }
  return message!;
}

describe("group tools by role", () => {
  it("gives owners and admins all four, managers the project ones, members none", () => {
    const names = (role: AssistantContext["person"]["role"]) => Object.keys(manageTools(ctxFor(role), askData));
    for (const role of ["owner", "admin"] as const) {
      expect(names(role)).toEqual(expect.arrayContaining(["propose_team", "propose_project_team", "propose_project_group", "propose_client_parent"]));
    }
    expect(names("manager")).toEqual(expect.arrayContaining(["propose_project_team", "propose_project_group"]));
    expect(names("manager")).not.toContain("propose_team");
    expect(names("manager")).not.toContain("propose_client_parent");
    expect(names("member")).toEqual(["list_workspace"]);
    expect(MANAGE_PROPOSAL_TOOLS).toEqual(expect.arrayContaining(["propose_team", "propose_project_team", "propose_project_group", "propose_client_parent"]));
  });

  it("tells a manager in the instructions which group changes they cannot make", () => {
    expect(manageInstructions(ctxFor("manager"))).toContain("create teams or project groups, or set a client's parent");
  });
});

describe("routing group requests", () => {
  it("sends creating teams, groups and parents to Manage and group questions elsewhere", () => {
    for (const text of [
      "create a team called SEO with Pia and Pax",
      "add the SEO team to the Example Loose retainer",
      "new project group Websites with the Example Agency website build",
      "put the Example Loose retainer in the Websites group",
      "set Example Brand's parent to Example Agency",
      "make Example Brand a child of Example Agency",
    ]) {
      expect([text, ruleRoute(text)]).toEqual([text, "manage"]);
    }
    expect(ruleRoute("How many hours did the SEO team log last month?")).toBe("ask");
    expect(ruleRoute("Which clients have a parent client?")).toBe("ask");
  });
});

describe("Manage agent with group tools", () => {
  it("ends in a team proposal that waits for Confirm", async () => {
    const model = scripted([
      { toolCall: { name: "list_workspace", input: { kind: "people" } } },
      { toolCall: { name: "propose_team", input: { name: "Content", people: ["Pia Example", "pax@example.com"] } } },
    ]);
    const message = await run("owner", model, [user("create a team called Content with Pia and Pax")]);
    expect(message.metadata?.agent).toBe("manage");
    const proposals = message.parts.filter((p) => p.type === "tool-propose_team");
    expect(proposals).toHaveLength(1);
    expect(proposals[0] && "state" in proposals[0] ? proposals[0].state : null).toBe("input-available");
  });

  it("lists teams with people, project groups with the projects this person can see, and client parents", async () => {
    const tools = askTools(ctxFor("owner"), askData);
    const exec = tools.list_workspace.execute!;
    const opts = { toolCallId: "x", messages: [] } as never;
    expect(await exec({ kind: "teams" }, opts)).toEqual({ teams: [{ id: SEO, name: "SEO", people: ["Pia Example", "Pax Example"] }] });
    // RETAINER is in the group but not in this person's projects, so it is not named.
    expect(await exec({ kind: "project_groups" }, opts)).toEqual({ projectGroups: [{ id: WEBSITES, name: "Websites", projects: ["Example Agency / Website build"] }] });
    const clients = (await exec({ kind: "clients" }, opts)) as { clients: { name: string; parent?: string }[] };
    expect(clients.clients.find((c) => c.name === "Example Brand")?.parent).toBe("Example Agency");
  });
});

describe("group resolvers", () => {
  it("a new team: owners and admins, people by name or email, no duplicate name", () => {
    const r = resolveTeam({ name: "Content", people: ["Pia Example", "pax@example.com"] }, lookup());
    expect(r.ok && r.value.kind === "team" ? r.value.people.map((p) => [p.id, p.manager]) : null).toEqual([
      [PIA, false],
      [PAX, false],
    ]);
    const dup = resolveTeam({ name: "seo", people: [] }, lookup());
    expect(!dup.ok && "refused" in dup ? dup.refused : "").toMatch(/A team named SEO already exists/);
    const mgr = resolveTeam({ name: "Content", people: [] }, lookup("manager"));
    expect(!mgr.ok && "refused" in mgr ? mgr.refused : "").toMatch(/Only an owner or admin/);
    const member = resolveTeam({ name: "Content", people: [] }, lookup("member"));
    expect(!member.ok && "refused" in member ? member.refused : "").toMatch(/Your role is Member/);
  });

  it("a team added to a project lists who joins; a manager only on projects they manage", () => {
    const r = resolveProjectTeam({ project: "Example Loose / Retainer", team: "SEO team" }, lookup("manager"));
    expect(r.ok && r.value.kind === "projectTeam" ? [r.value.team.name, r.value.people.map((p) => p.name)] : null).toEqual(["SEO", ["Pax Example"]]);
    if (r.ok) expect(describeManage(r.value)).toBe("add the SEO team to Example Loose / Retainer");
    const notMine = resolveProjectTeam({ project: SITE, team: "SEO", remove: true }, lookup("manager"));
    expect(!notMine.ok && "refused" in notMine ? notMine.refused : "").toMatch(/only on projects you manage/);
    const again = resolveProjectTeam({ project: SITE, team: "SEO" }, lookup());
    expect(!again.ok && "refused" in again ? again.refused : "").toMatch(/already on/);
    const archived = resolveProjectTeam({ project: RETAINER, team: "Old" }, lookup());
    expect(!archived.ok && "refused" in archived ? archived.refused : "").toMatch(/archived/);
    const unknown = resolveProjectTeam({ project: RETAINER, team: "Design" }, lookup());
    expect(!unknown.ok && "clarify" in unknown ? unknown.clarify.question : "").toMatch(/No team matches/);
  });

  it("a project group: new for owners and admins, an existing one also for a manager on their projects", () => {
    const created = resolveProjectGroup({ name: "Retainers", projects: ["Example Loose / Retainer"] }, lookup());
    expect(created.ok && created.value.kind === "projectGroup" ? [created.value.group, created.value.projects.map((p) => p.id)] : null).toEqual([null, [RETAINER]]);
    const added = resolveProjectGroup({ name: "websites", projects: [RETAINER] }, lookup("manager"));
    expect(added.ok && added.value.kind === "projectGroup" ? added.value.group : null).toEqual({ id: WEBSITES, name: "Websites" });
    const newByManager = resolveProjectGroup({ name: "Retainers", projects: [RETAINER] }, lookup("manager"));
    expect(!newByManager.ok && "refused" in newByManager ? newByManager.refused : "").toMatch(/Only an owner or admin/);
    const notManaged = resolveProjectGroup({ name: "Websites", projects: [SITE] }, lookup("manager"));
    expect(!notManaged.ok && "refused" in notManaged ? notManaged.refused : "").toMatch(/only on projects you manage/);
    const already = resolveProjectGroup({ name: "Websites", projects: [SITE] }, lookup());
    expect(!already.ok && "refused" in already ? already.refused : "").toMatch(/already in the Websites group/);
  });

  it("a parent client: one level deep, not itself, and clearing it", () => {
    const set = resolveClientParent({ client: "Example Loose", parent: "Example Agency" }, lookup());
    expect(set.ok && set.value.kind === "clientParent" ? set.value.parent?.id : null).toBe(AGENCY);
    const childAsParent = resolveClientParent({ client: "Example Loose", parent: "Example Brand" }, lookup());
    expect(!childAsParent.ok && "refused" in childAsParent ? childAsParent.refused : "").toMatch(/cannot be a parent/);
    const parentAsChild = resolveClientParent({ client: "Example Agency", parent: "Example Loose" }, lookup());
    expect(!parentAsChild.ok && "refused" in parentAsChild ? parentAsChild.refused : "").toMatch(/has child clients/);
    const self = resolveClientParent({ client: "Example Loose", parent: LOOSE }, lookup());
    expect(!self.ok && "refused" in self ? self.refused : "").toBe("A client cannot be its own parent.");
    const clear = resolveClientParent({ client: "Example Brand", parent: null }, lookup());
    expect(clear.ok && clear.value.kind === "clientParent" ? [clear.value.parent, clear.value.before?.id] : null).toEqual([null, AGENCY]);
    const manager = resolveClientParent({ client: "Example Loose", parent: "Example Agency" }, lookup("manager"));
    expect(!manager.ok && "refused" in manager ? manager.refused : "").toMatch(/Only an owner or admin/);
  });
});
