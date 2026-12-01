// updateTimer's flow against a fake Supabase client: input checks, the task check a start also
// makes, the running-timer check, the conditional update and the refusal from row-level security.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { table: string; op: string; payload?: unknown; filters: [string, unknown][] };
type Reply = { data: unknown; error: { code?: string; message: string } | null };

const calls: Call[] = [];
let replies: (call: Call) => Reply;

function builder(table: string) {
  const call: Call = { table, op: "select", filters: [] };
  const b = {
    select: () => b,
    update: (payload: unknown) => ((call.op = "update"), (call.payload = payload), b),
    eq: (col: string, value: unknown) => (call.filters.push([col, value]), b),
    maybeSingle: () => b,
    then: (resolve: (r: Reply) => void) => {
      calls.push(call);
      resolve(replies(call));
    },
  };
  return b;
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({ from: builder }) }));
vi.mock("./time-data", () => ({
  membershipFor: async (slug: string) => (slug === "e2e" ? { workspaceId: "w1", memberId: "m1", role: "member" } : null),
  loadWorkspace: async () => ({ notesRequired: false, timezone: "America/Chicago" }),
}));
vi.mock("./logos/url", () => ({ logoUrl: () => null }));
vi.mock("./entry-write", () => ({ writeEntry: vi.fn() }));

const { updateTimer } = await import("./timer");

const P = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const STARTED = "2026-11-30T15:00:00.000Z";
const timerRow = (projectId = "p0", note = "") => ({
  project_id: projectId,
  task_id: "t0",
  note,
  started_at: STARTED,
  project: { name: "Website", client: { name: "Example Client A", logo_path: null } },
  task: { name: "Content writing" },
});

describe("updateTimer", () => {
  let timer: ReturnType<typeof timerRow> | null;

  beforeEach(() => {
    calls.length = 0;
    timer = timerRow();
    replies = (call) => {
      if (call.table === "project_tasks") return { data: { task_id: T }, error: null };
      if (call.table === "timers" && call.op === "select") return { data: timer, error: null };
      if (call.table === "timers" && call.op === "update") {
        timer = timerRow(P, (call.payload as { note: string }).note);
        return { data: [{ member_id: "m1" }], error: null };
      }
      return { data: null, error: null };
    };
  });

  it("changes project, task and note of the running timer and keeps its start", async () => {
    const res = await updateTimer("e2e", { projectId: P, taskId: T, note: "  Draft  " });
    expect(res).toMatchObject({ ok: true, timer: { projectId: P, note: "Draft", startedAt: STARTED } });
    const write = calls.find((c) => c.op === "update")!;
    expect(write.payload).toEqual({ project_id: P, task_id: T, note: "Draft" });
    expect(write.filters).toEqual([
      ["workspace_id", "w1"],
      ["member_id", "m1"],
      ["started_at", STARTED],
    ]);
  });

  it("checks the input before reading anything", async () => {
    expect(await updateTimer("e2e", { projectId: "nope", taskId: T })).toEqual({ ok: false, error: "Choose a project." });
    expect(await updateTimer("e2e", { projectId: P, taskId: "nope" })).toEqual({ ok: false, error: "Choose a task." });
    expect(await updateTimer("e2e", { projectId: P, taskId: T, note: "x".repeat(5000) })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("refuses outside the workspace", async () => {
    expect(await updateTimer("other", { projectId: P, taskId: T })).toEqual({ ok: false, error: "You are not a member of this workspace." });
  });

  it("refuses a task that does not belong to the project", async () => {
    replies = (call) => (call.table === "project_tasks" ? { data: null, error: null } : { data: timer, error: null });
    expect(await updateTimer("e2e", { projectId: P, taskId: T })).toEqual({
      ok: false,
      error: "Choose a task that belongs to this project.",
    });
    expect(calls.some((c) => c.op === "update")).toBe(false);
  });

  it("says so when no timer runs", async () => {
    timer = null;
    expect(await updateTimer("e2e", { projectId: P, taskId: T })).toEqual({ ok: false, error: "No timer is running." });
  });

  it("passes on the refusal from row-level security in plain words", async () => {
    const base = replies;
    replies = (call) =>
      call.op === "update" ? { data: null, error: { code: "42501", message: "new row violates row-level security policy" } } : base(call);
    expect(await updateTimer("e2e", { projectId: P, taskId: T })).toEqual({ ok: false, error: "You cannot log time to this project." });
  });

  it("changes nothing when the timer restarted in another tab meanwhile", async () => {
    const base = replies;
    replies = (call) => (call.op === "update" ? { data: [], error: null } : base(call));
    expect(await updateTimer("e2e", { projectId: P, taskId: T })).toMatchObject({ ok: false });
  });
});
