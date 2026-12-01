/**
 * A local fake of the Asana API (read endpoints the tracker uses), for tests and development, with
 * pagination (limit and offset), 429 responses with Retry-After, sections, assignees and two
 * number fields ("Estimated hours" and the duration field "Estimated time", in minutes).
 *
 *   pnpm fake-asana                          listens on http://localhost:4798
 *   FAKE_ASANA_PORT=4797 pnpm fake-asana
 *   FAKE_ASANA_PROJECTS="Example Client A retainer|Website (Example Client B)"   Asana project names
 *   FAKE_ASANA_EMAILS="a@example.com,b@example.com"                               assignee emails
 *   FAKE_ASANA_429_EVERY=25                  answer every 25th request with 429 (default 0, never)
 *
 * Token "fake-asana-token" is accepted; any other token gets 401. Point the app at it with
 * ASANA_API_BASE_URL=http://localhost:4798/api/1.0/ in .env.local (a development server only; a
 * production build refuses it without ASANA_API_ALLOW_CUSTOM=1).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { todayIn } from "../src/domain/week";
import { apiTask, fakeAsana, type FakeAsana } from "../tests/fixtures/asana";

const PORT = Number(process.env.FAKE_ASANA_PORT ?? 4798);
const EVERY_429 = Number(process.env.FAKE_ASANA_429_EVERY ?? 0);
const TOKEN = "fake-asana-token";

const data: FakeAsana = fakeAsana({
  today: todayIn("America/Chicago"),
  projectNames: (process.env.FAKE_ASANA_PROJECTS ?? "Example Client A retainer|Website rebuild (Example Client B)|Example Client C content|Internal ops").split("|").map((s) => s.trim()).filter(Boolean),
  assigneeEmails: (process.env.FAKE_ASANA_EMAILS ?? "casey@example.com,jordan@example.com").split(",").map((s) => s.trim()).filter(Boolean),
});

let requests = 0;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function page<T>(res: ServerResponse, url: URL, items: T[]) {
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 100);
  const raw = url.searchParams.get("offset");
  const start = raw ? Number(Buffer.from(raw, "base64url").toString("utf8")) : 0;
  if (!Number.isInteger(start) || start < 0) return send(res, 400, { errors: [{ message: "offset: invalid" }] });
  const slice = items.slice(start, start + limit);
  const next = start + limit < items.length ? Buffer.from(String(start + limit)).toString("base64url") : null;
  send(res, 200, { data: slice, next_page: next ? { offset: next, path: `${url.pathname}?offset=${next}`, uri: `http://localhost:${PORT}${url.pathname}?offset=${next}` } : null });
}

function handle(req: IncomingMessage, res: ServerResponse) {
  requests++;
  if (req.method !== "GET") return send(res, 405, { errors: [{ message: "Only GET" }] });
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { errors: [{ message: "Not Authorized" }] });
  if (EVERY_429 > 0 && requests % EVERY_429 === 0) return send(res, 429, { errors: [{ message: "Rate limited" }] }, { "Retry-After": "1" });
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const path = url.pathname.replace(/^\/api\/1\.0\//, "");
  if (path === "users/me") {
    return send(res, 200, { data: { gid: data.me.gid, name: data.me.name, email: data.me.email, workspaces: [data.workspace] } });
  }
  if (path === "workspaces") return page(res, url, [data.workspace]);
  if (path === "projects") {
    if (url.searchParams.get("workspace") !== data.workspace.gid) return send(res, 400, { errors: [{ message: "workspace: unknown" }] });
    return page(res, url, data.projects.map((p) => ({ gid: p.gid, name: p.name, archived: p.archived, permalink_url: `https://app.asana.com/0/${p.gid}/list` })));
  }
  const fields = path.match(/^workspaces\/(\d+)\/custom_fields$/);
  if (fields) return page(res, url, fields[1] === data.workspace.gid ? data.fields : []);
  if (path === "tasks") {
    const project = url.searchParams.get("project");
    if (!project || !data.projects.some((p) => p.gid === project)) return send(res, 404, { errors: [{ message: "project: Unknown object" }] });
    const modifiedSince = url.searchParams.get("modified_since");
    const completedSince = url.searchParams.get("completed_since");
    const rows = data.tasks
      .filter((t) => t.projectGid === project)
      .filter((t) => !modifiedSince || t.modified_at >= modifiedSince)
      .filter((t) => modifiedSince || !t.completed || !completedSince || (t.completed_at ?? "") >= completedSince);
    return page(res, url, rows.map(apiTask));
  }
  const one = path.match(/^tasks\/(\d+)$/);
  if (one) {
    const t = data.tasks.find((x) => x.gid === one[1]);
    return t ? send(res, 200, { data: apiTask(t) }) : send(res, 404, { errors: [{ message: "task: Unknown object" }] });
  }
  send(res, 404, { errors: [{ message: "Not found" }] });
}

createServer(handle).listen(PORT, () => {
  console.log(`Fake Asana API on http://localhost:${PORT}/api/1.0/ (${data.projects.length} projects, ${data.tasks.length} tasks)`);
});
