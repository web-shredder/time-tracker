import { describe, expect, it } from "vitest";
import { apiTask, fakeAsana } from "../../../tests/fixtures/asana";
import { asanaBaseUrl, asanaErrorMessage, AsanaHttpError, ASANA_API_URL, getMe, listAll, listProjectTasks } from "./client";

// A fetch that serves the fake Asana data with pagination and one 429, like scripts/fake-asana.ts.
function fakeFetch(opts: { throttleFirst?: boolean } = {}) {
  const data = fakeAsana({ today: "2026-12-01", projectNames: ["Example Client A retainer"], assigneeEmails: ["casey@example.com"] });
  const calls: string[] = [];
  let throttled = !opts.throttleFirst;
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push(url);
    if ((init?.headers as Record<string, string>).Authorization !== "Bearer good") return new Response("{}", { status: 401 });
    if (!throttled) {
      throttled = true;
      return new Response("{}", { status: 429, headers: { "Retry-After": "2" } });
    }
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/1\.0\//, "");
    if (path === "users/me") return Response.json({ data: { gid: "1", name: "Casey", email: "casey@example.com", workspaces: [data.workspace] } });
    if (path === "tasks") {
      const all = data.tasks.filter((t) => t.projectGid === u.searchParams.get("project")).map(apiTask);
      const limit = Number(u.searchParams.get("limit"));
      const start = Number(u.searchParams.get("offset") ?? 0);
      const next = start + limit < all.length ? String(start + limit) : null;
      return Response.json({ data: all.slice(start, start + limit), next_page: next ? { offset: next } : null });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetch, calls, data };
}

describe("Asana client", () => {
  it("uses Asana's fixed host unless a development base URL is set, and refuses one in production", () => {
    expect(asanaBaseUrl({})).toBe(ASANA_API_URL);
    expect(ASANA_API_URL).toBe("https://app.asana.com/api/1.0/");
    expect(asanaBaseUrl({ ASANA_API_BASE_URL: "http://localhost:4798/api/1.0" })).toBe("http://localhost:4798/api/1.0/");
    expect(() => asanaBaseUrl({ NODE_ENV: "production", ASANA_API_BASE_URL: "http://localhost:4798/api/1.0/" })).toThrow(/ASANA_API_ALLOW_CUSTOM/);
  });

  it("follows next_page offsets and waits Retry-After on 429", async () => {
    const f = fakeFetch({ throttleFirst: true });
    const waits: number[] = [];
    const env = { ASANA_API_BASE_URL: "http://localhost:4798/api/1.0/" };
    const tasks = await listProjectTasks("good", f.data.projects[0].gid, { completedSince: "2026-06-01T00:00:00.000Z" }, { fetch: f.fetch, sleep: async (ms) => void waits.push(ms), env });
    expect(tasks).toHaveLength(30);
    expect(waits).toEqual([2000]);
    expect(f.calls.every((u) => u.startsWith("http://localhost:4798/api/1.0/tasks?"))).toBe(true);
  });

  it("turns a refused token into a sentence without the token", async () => {
    const f = fakeFetch();
    const env = { ASANA_API_BASE_URL: "http://localhost:4798/api/1.0/" };
    const error = await getMe("secret-token-value", { fetch: f.fetch, env }).catch((e) => e);
    expect(error).toBeInstanceOf(AsanaHttpError);
    expect(String(error.message)).not.toContain("secret-token-value");
    expect(asanaErrorMessage(error)).toBe("Asana refused the token. Paste a new personal access token.");
    expect((await getMe("good", { fetch: f.fetch, env })).workspaces).toEqual([{ gid: "1000", name: "Example Agency" }]);
  });

  it("gives up after the retry limit", async () => {
    const fetch = async () => new Response("{}", { status: 429, headers: { "Retry-After": "1" } });
    await expect(listAll("tasks?project=1", "good", { fetch, sleep: async () => {}, maxRetries: 2, env: {} })).rejects.toThrow(/429/);
  });
});
