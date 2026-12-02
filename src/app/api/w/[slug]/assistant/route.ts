import { todayLine } from "@/domain/assistant/dates";
import { readModules } from "@/server/invoicing/context";
import { messagesError, messagesToSend, type AssistantMessage } from "@/domain/assistant/messages";
import { isDemoRequest } from "@/lib/demo/request";
import { getSession, requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { askData, logData } from "@/server/assistant/data";
import { MAX_OUTPUT_TOKENS, MAX_STEPS, type ScreenContext } from "@/server/assistant/agents/shared";
import { AGENT_MODEL, estimateInputTokens, MAX_INPUT_TOKENS, requestReserveCents, ROUTER_MODEL } from "@/server/assistant/models";
import { assistantLimiter } from "@/server/assistant/rate-limit";
import { runAssistant } from "@/server/assistant/run";
import { LIMIT_MESSAGE, recordUsage, reserveSpend, settleSpend } from "@/server/assistant/usage";
import { recordAssistantUsageEntry } from "@/server/usage/assistant";
import { loadWorkspace } from "@/server/time-data";

// The assistant's streaming endpoint. The workspace comes from the URL's slug and the person from
// the session; the body carries only the conversation. Every read the agents make goes through
// the person's own Supabase session.

/** An answer can take several model steps with tool reads between them. */
export const maxDuration = 60;

const MAX_BODY_BYTES = 400_000;

function refuse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

const SCREEN_LABELS: Record<string, string> = {
  time: "Time",
  reports: "Reports",
  projects: "Projects",
  project: "project page",
  clients: "Clients",
  tasks: "Tasks",
  team: "Team",
  settings: "Settings",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The screen the panel says the person is on, checked against what the person can read: the
 * record's name comes from the database through their own session, never from the request.
 */
async function readScreen(raw: unknown, workspaceId: string): Promise<ScreenContext | undefined> {
  if (!raw || typeof raw !== "object") return undefined;
  const { route, projectId, clientId } = raw as { route?: unknown; projectId?: unknown; clientId?: unknown };
  if (typeof route !== "string" || !(route in SCREEN_LABELS)) return undefined;
  const screen: ScreenContext = { label: SCREEN_LABELS[route] };
  const db = await createServerSupabase();
  if (typeof projectId === "string" && UUID.test(projectId)) {
    const { data } = await db
      .from("projects")
      .select("id, name, client:clients(name)")
      .eq("workspace_id", workspaceId)
      .eq("id", projectId)
      .maybeSingle<{ id: string; name: string; client: { name: string } | null }>();
    if (data) screen.project = { id: data.id, name: data.name, clientName: data.client?.name ?? "" };
  }
  if (typeof clientId === "string" && UUID.test(clientId)) {
    const { data } = await db.from("clients").select("id, name").eq("workspace_id", workspaceId).eq("id", clientId).maybeSingle<{ id: string; name: string }>();
    if (data) screen.client = { id: data.id, name: data.name };
  }
  return screen;
}

function isMessageList(value: unknown): value is AssistantMessage[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (m) =>
        m !== null &&
        typeof m === "object" &&
        typeof (m as { id?: unknown }).id === "string" &&
        ((m as { role?: unknown }).role === "user" || (m as { role?: unknown }).role === "assistant") &&
        Array.isArray((m as { parts?: unknown }).parts),
    )
  );
}

export async function POST(request: Request, ctx: RouteContext<"/api/w/[slug]/assistant">) {
  const { slug } = await ctx.params;
  // Each message costs money to answer, so the public demo never sends one (docs/setup/DEMO.md).
  if (await isDemoRequest()) return refuse(403, "The assistant is off in the demo. Sign in to use it in your own workspace.");
  const session = await getSession();
  if (!session) return refuse(401, "Sign in again to use the assistant.");
  if (!session.memberships.some((m) => m.slug === slug)) return refuse(404, "You are not a member of this workspace.");
  const membership = await requireMember(slug);

  if (!assistantLimiter.take(membership.memberId)) {
    return refuse(429, "Too many requests to the assistant. Wait a minute and try again.");
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return refuse(413, "This conversation is too long. Start a new conversation.");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse(400, "The request could not be read. Reload the page.");
  }
  const received = (body as { messages?: unknown })?.messages;
  if (!isMessageList(received)) return refuse(400, "The request could not be read. Reload the page.");
  // The same history cap as the panel, enforced here: at most 60 messages, each within its length cap.
  const messages = messagesToSend(received);
  const invalid = messagesError(messages);
  if (invalid) return refuse(413, invalid);
  const inputTokens = estimateInputTokens(messages);
  if (inputTokens > MAX_INPUT_TOKENS) return refuse(413, "This conversation is too long. Start a new conversation.");
  const budgetCents = requestReserveCents(inputTokens, MAX_STEPS, MAX_OUTPUT_TOKENS);

  // The workspace, the person's details and the screen's record are read while the reservation is made.
  const details = (async () => {
    const db = await createServerSupabase();
    return Promise.all([
      loadWorkspace(db, membership.workspaceId),
      db.from("members").select("name, email, weekly_capacity_minutes").eq("id", membership.memberId).single(),
      readScreen((body as { screen?: unknown }).screen, membership.workspaceId),
      readModules(db, membership.workspaceId),
    ]);
  })();
  // A failed read is reported after the reservation, which is then given back.
  details.catch(() => undefined);

  // Reserve this request's most possible spend against the monthly limit before any model call,
  // in one atomic check, so requests started together cannot pass the limit together.
  let reservation: string | null;
  try {
    reservation = await reserveSpend(membership.workspaceId, membership.memberId, budgetCents);
  } catch (error) {
    console.error("Assistant limit check failed", error instanceof Error ? error.message : error);
    return refuse(500, "The assistant could not start. Try again.");
  }
  if (!reservation) return refuse(429, LIMIT_MESSAGE);
  const reservationId = reservation;

  try {
    const [workspace, me, screen, modules] = await details;
    const { today, weekday } = todayLine(workspace.timezone);
    return await runAssistant({
      ctx: {
        slug,
        workspaceName: membership.name,
        timezone: workspace.timezone,
        today,
        weekday,
        weekStartsOn: workspace.weekStartsOn,
        notesRequired: workspace.notesRequired,
        person: {
          memberId: membership.memberId,
          name: (me.data?.name as string | undefined) || (me.data?.email as string | undefined) || session.email,
          role: membership.role,
          weeklyCapacityMinutes: (me.data?.weekly_capacity_minutes as number | undefined) ?? 2400,
        },
        screen,
        modules,
      },
      messages,
      budgetCents,
      models: {
        agent: AGENT_MODEL,
        agentId: AGENT_MODEL,
        router: ROUTER_MODEL,
        routerId: ROUTER_MODEL,
      },
      logData: logData(slug, membership.memberId),
      askData: askData(slug),
      recordUsage: (agent, tally) =>
        Promise.all([
          agent === "router"
            ? recordUsage({
                workspaceId: membership.workspaceId,
                memberId: membership.memberId,
                agent,
                tally,
              })
            : settleSpend(reservationId, agent, tally),
          // An AI usage entry on the owner's chosen internal project, when one is chosen.
          recordAssistantUsageEntry(membership.workspaceId, membership.memberId, agent, tally),
        ]).then(() => undefined),
      abortSignal: request.signal,
    });
  } catch (error) {
    // Nothing streamed: give the reservation back.
    await settleSpend(reservationId, "ask", null);
    console.error("Assistant request failed", error instanceof Error ? error.message : error);
    return refuse(500, "The assistant could not answer. Try again.");
  }
}
