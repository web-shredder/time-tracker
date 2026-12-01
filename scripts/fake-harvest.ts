/**
 * A local fake of the Harvest API v2, for tests and development. It answers the GET endpoints
 * the import reads, with pagination, 429 responses with Retry-After, and these tokens:
 *
 *   fake-admin-small   an administrator; a generated account of about 1,200 entries
 *   fake-admin-large   an administrator; a generated account of 20,000 entries (for timing)
 *   fake-member        a person who is not an administrator: company and users answer 403, and
 *                      time entries list only that person's own
 *   fake-failing       an administrator; the account has a project whose budget does not fit
 *                      the database, so an import fails after it starts writing
 *   anything else      401
 *
 * Any account ID of digits is accepted. Every name and email is made up (example.com).
 *
 *   pnpm fake-harvest                      listens on http://localhost:4799
 *   FAKE_HARVEST_PORT=4800 pnpm fake-harvest
 *   FAKE_HARVEST_429_EVERY=10              answer every 10th request with 429 (default 40; 0 for never)
 *   FAKE_HARVEST_DELAY_MS=200              wait before each list page (default 0)
 *
 * Point the app at it with HARVEST_API_BASE_URL=http://localhost:4799/v2/ in .env.local (a
 * development server only; a production build refuses it without HARVEST_API_ALLOW_CUSTOM=1).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { generateAccount, type GeneratedAccount } from "../tests/fixtures/harvest-generated";

const PORT = Number(process.env.FAKE_HARVEST_PORT ?? 4799);
const EVERY_429 = Number(process.env.FAKE_HARVEST_429_EVERY ?? 40);
const DELAY_MS = Number(process.env.FAKE_HARVEST_DELAY_MS ?? 0);

type Account = GeneratedAccount & { meId: number; admin: boolean };

const cache = new Map<string, Account>();
function account(token: string): Account | null {
  if (cache.has(token)) return cache.get(token)!;
  let made: Account | null = null;
  if (token === "fake-admin-small") made = { ...generateAccount({ entries: 1200, seed: 3 }), meId: 3000, admin: true };
  else if (token === "fake-admin-large") made = { ...generateAccount({ entries: 20000, seed: 11 }), meId: 3000, admin: true };
  else if (token === "fake-failing") made = { ...generateAccount({ entries: 300, seed: 5, failing: true }), meId: 3000, admin: true };
  else if (token === "fake-member") made = { ...generateAccount({ entries: 1200, seed: 3 }), meId: 3001, admin: false };
  if (made) cache.set(token, made);
  return made;
}

const LISTS: Record<string, keyof GeneratedAccount> = {
  clients: "clients",
  tasks: "tasks",
  users: "users",
  projects: "projects",
  task_assignments: "taskAssignments",
  user_assignments: "userAssignments",
  time_entries: "timeEntries",
};

let requests = 0;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `localhost:${PORT}`}`);
  if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });
  const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  const accountId = String(req.headers["harvest-account-id"] ?? "");
  const acct = account(token);
  if (!acct || !/^\d+$/.test(accountId)) return send(res, 401, { error: "invalid_token", error_description: "The access token provided is expired, revoked, malformed or invalid for other reasons." });

  requests++;
  if (EVERY_429 > 0 && requests % EVERY_429 === 0) return send(res, 429, { error: "rate limited" }, { "Retry-After": "1" });

  const path = url.pathname.replace(/^\/v2\//, "").replace(/\/$/, "");
  const me = acct.users.find((u) => u.id === acct.meId)!;
  if (path === "users/me") {
    return send(res, 200, { ...me, access_roles: acct.admin ? ["administrator"] : ["member"] });
  }
  if (path === "company") {
    if (!acct.admin) return send(res, 403, { error: "forbidden" });
    return send(res, 200, { name: acct.company.name, base_uri: "https://example.harvestapp.com", full_domain: "example.harvestapp.com", is_active: true });
  }
  if (path === "expenses" || path === "invoices" || path === "estimates") {
    return send(res, 200, { [path]: [], total_entries: 0, links: { next: null } });
  }
  const key = LISTS[path];
  if (!key) return send(res, 404, { error: "not found" });
  if (!acct.admin && path === "users") return send(res, 403, { error: "forbidden" });

  let items = acct[key] as { spent_date?: string; user?: { id: number } }[];
  if (path === "time_entries") {
    const from = url.searchParams.get("from");
    if (from) items = items.filter((e) => (e.spent_date ?? "") >= from);
    if (!acct.admin) items = items.filter((e) => e.user?.id === acct.meId);
  }
  const perPage = Math.min(2000, Math.max(1, Number(url.searchParams.get("per_page") ?? 100)));
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const next = new URL(url);
  next.searchParams.set("page", String(page + 1));
  if (DELAY_MS > 0) await new Promise((r) => setTimeout(r, DELAY_MS));
  return send(res, 200, {
    [path]: items.slice((page - 1) * perPage, page * perPage),
    per_page: perPage,
    total_pages: totalPages,
    total_entries: items.length,
    page,
    next_page: page < totalPages ? page + 1 : null,
    previous_page: page > 1 ? page - 1 : null,
    links: { next: page < totalPages ? next.toString() : null },
  });
}

/** Starts the fake on port; resolves with a function that stops it. */
export function startFakeHarvest(port = PORT): Promise<() => Promise<void>> {
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => send(res, 500, { error: String(error) }));
  });
  return new Promise((resolve) => {
    server.listen(port, () => resolve(() => new Promise<void>((done) => server.close(() => done()))));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startFakeHarvest().then(() => console.log(`Fake Harvest API on http://localhost:${PORT}/v2/`));
}
