import { OBJECTS, type ObjectName } from "@/domain/harvest-api/fields";
import { HARVEST_SHAPES } from "@/domain/harvest-api/harvest-shapes.fixture";
import { ROUTES, type Param, type Route } from "@/domain/harvest-api/routes";

// The API docs pages under /help/api. The topic pages are written here; each object page lists the
// endpoints and fields from the route table and fields.ts, the same source as the router and the
// OpenAPI document, so a page cannot describe an endpoint the API does not serve. Examples use
// invented data. Text follows the help pages' wording rules (api-docs.test.ts).

export type Block =
  | { kind: "p"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "table"; head: string[]; rows: string[][] };

export type DocSection = { id: string; title: string; blocks: Block[] };

export type ApiPage = {
  slug: string;
  title: string;
  description: string;
  /** The route table's page key, for object pages. */
  routes?: string;
  sections: DocSection[];
};

export const EXAMPLE_BASE = "https://time-tracker.example.com";

const p = (text: string): Block => ({ kind: "p", text });
const list = (...items: string[]): Block => ({ kind: "list", items });
const code = (text: string): Block => ({ kind: "code", text });

const TOPICS: ApiPage[] = [
  {
    slug: "authentication",
    title: "Authentication",
    description: "Send a workspace API token and the account id with each request.",
    sections: [
      {
        id: "headers",
        title: "Headers",
        blocks: [
          p("Each request sends three headers:"),
          list(
            "Authorization: Bearer followed by an API token. Create one in **Settings**, **API tokens**. The token is shown once.",
            "Harvest-Account-Id: the account id shown on the same page. The workspace slug works too.",
            "User-Agent: the name of your application and a contact, such as MyApp (admin@example.com). A request without it is refused with 400.",
          ),
          code(`curl "{base}/users/me" \\\n  -H "Authorization: Bearer $TOKEN" \\\n  -H "Harvest-Account-Id: $ACCOUNT_ID" \\\n  -H "User-Agent: MyApp (admin@example.com)"`),
        ],
      },
      {
        id: "person",
        title: "A token acts as its person",
        blocks: [
          p("A token reads and changes what the person who created it can read and change in the app, with that person's role at the time of the request. A member reads their own time entries. A manager also reads the entries on projects they manage. An owner or admin reads the whole workspace."),
          p("A token stops working when it is revoked, or when its person is archived, removed or given a lower role."),
        ],
      },
      {
        id: "scopes",
        title: "Scopes",
        blocks: [
          p("A new token is read only. Choose more scopes when you create it. The form lists only the scopes your role may hold."),
          {
            kind: "table",
            head: ["Scope", "What it allows"],
            rows: [
              ["reports:read", "Each GET endpoint."],
              ["rates:read", "Adds billable rates, fees and billable amounts where the person's role sees them in the app. Cost is not returned with any scope."],
              ["people:read", "Adds other people's emails, for an owner or admin."],
              ["time:write", "Creates, changes and deletes time entries, and starts and stops timers."],
              ["projects:write", "Projects, tasks, and user and task assignments. Owner, admin and manager."],
              ["clients:write", "Clients. Owner, admin and manager."],
              ["people:write", "People, billable rates and roles. Owner and admin."],
            ],
          },
        ],
      },
      {
        id: "url-tokens",
        title: "Tokens in the URL",
        blocks: [
          p("A token in the access_token query parameter is refused with 401. An owner or admin can turn on **Accept API tokens in the URL (for older Harvest integrations)** in **Settings**, **API tokens**. Then a token in the URL works for GET requests only. A token in a URL can end up in server logs, browser history and proxies, so send the header when your client allows it. The account_id query parameter is accepted in place of the Harvest-Account-Id header."),
        ],
      },
    ],
  },
  {
    slug: "pagination",
    title: "Pagination",
    description: "Lists return pages of up to 2000 records, with links to the next page.",
    sections: [
      {
        id: "parameters",
        title: "Parameters",
        blocks: [
          p("page is the page to return, from 1. per_page is the number of records per page, from 1 to 2000, with 2000 when it is left out. A per_page outside that range is refused with 422."),
        ],
      },
      {
        id: "response",
        title: "Response",
        blocks: [
          p("Each list response holds the records under the collection name, such as time_entries, and these fields:"),
          {
            kind: "table",
            head: ["Field", "Type", "Meaning"],
            rows: [
              ["per_page", "integer", "Records per page."],
              ["total_pages", "integer", "Pages in the list. 1 for an empty list."],
              ["total_entries", "integer", "Records in the list."],
              ["next_page", "integer or null", "The next page number, or null on the last page."],
              ["previous_page", "integer or null", "The previous page number, or null on the first page."],
              ["page", "integer", "This page."],
              ["links", "object", "first, next, previous and last: addresses of those pages, with the request's filters. next and previous are null where there is no such page."],
            ],
          },
          p("To read a whole list, request links.next until it is null. The links use page numbers; this API does not issue cursor links."),
        ],
      },
    ],
  },
  {
    slug: "rate-limits",
    title: "Rate limits",
    description: "100 requests in 15 seconds per token, and 100 in 15 minutes for reports.",
    sections: [
      {
        id: "limits",
        title: "Limits",
        blocks: [
          list(
            "Each token may send 100 requests in any 15 seconds.",
            "The reports endpoints, under /reports, also count toward a limit of 100 requests in any 15 minutes per token.",
          ),
          p("A request over a limit is answered with 429 and a Retry-After header: the number of seconds to wait. The count is kept on each server instance, so a token spread across instances can send more before it is limited."),
        ],
      },
    ],
  },
  {
    slug: "errors",
    title: "Errors",
    description: "Status codes and the body of an error response.",
    sections: [
      {
        id: "codes",
        title: "Status codes",
        blocks: [
          {
            kind: "table",
            head: ["Code", "When"],
            rows: [
              ["200", "The request worked. A DELETE returns no body."],
              ["201", "A record was created. The body is the record."],
              ["400", "No User-Agent header, or a body that is not JSON or form data."],
              ["401", "The token is missing, revoked or not for this account, or it was sent in the URL where that is not accepted."],
              ["403", "The token lacks the scope, or the person's role may not do this."],
              ["404", "No such endpoint, or no record with that id that the person can read. An id of another workspace is a 404."],
              ["405", "The path exists with other methods. The Allow header lists them."],
              ["413", "The body is over 256 KB."],
              ["422", "The request was read but refused: a missing or invalid field, a closed month, an archived project, a task that is not on the project, an endpoint this app does not support."],
              ["429", "Over a rate limit. Wait the seconds in Retry-After."],
              ["500", "The server failed. Retry later."],
            ],
          },
        ],
      },
      {
        id: "body",
        title: "Body",
        blocks: [
          p("A 401 has error and error_description. The other errors have status, error and message, where message says what to change."),
          code(`{\n  "status": 422,\n  "error": "Unprocessable Entity",\n  "message": "This month is closed."\n}`),
        ],
      },
    ],
  },
  {
    slug: "moving-from-harvest",
    title: "Moving from Harvest",
    description: "Point a Harvest API v2 integration at the time tracker: the base URL, a token, the account id and the differences.",
    sections: [
      {
        id: "steps",
        title: "Point your integration here",
        blocks: [
          list(
            "Change the base URL from https://api.harvestapp.com/v2 to {base}/api/v2. Paths, methods, parameters and objects stay the same.",
            "Create a token in **Settings**, **API tokens**, with the scopes the integration needs. It replaces the Harvest personal access token.",
            "Use the account id shown on that page as the Harvest-Account-Id.",
            "Keep sending a User-Agent.",
          ),
          p("Records you imported from Harvest keep their Harvest ids where the import stored them, so ids an integration saved still work. Records created here get new ids above the highest one of their kind."),
        ],
      },
      {
        id: "differences",
        title: "What differs",
        blocks: [
          list(
            "A token acts as the person who created it. Create the token as a person whose access matches what the integration needs.",
            "Cost rates and figures from cost are not returned. cost_rate is null and cost rate lists are empty.",
            "A token in the access_token query parameter is refused unless an owner or admin turns on **Accept API tokens in the URL (for older Harvest integrations)**, and then it works for GET requests only.",
            "A running timer is a time entry with is_running true. Restart starts a new timer with the entry's project, task and notes, with its own id; stopping it writes a new entry with that id.",
            "Entries in a closed month are locked: is_locked is true and changes are refused with 422 for each role.",
            "Nothing is invoiced or approved here, so is_billed is false, invoice is null and approval_status is unsubmitted.",
            "Hours are not rounded. rounded_hours is the same as hours.",
            "Teams are listed as roles. Retainers are projects with a monthly budget in hours.",
            "Money is in US dollars.",
            "Lists use page links only, with no cursor.",
          ),
        ],
      },
      {
        id: "not-supported",
        title: "What is not supported",
        blocks: [
          p("The time tracker has no invoices, estimates, expenses, expense categories, client contacts or teammates. Their lists return no records, a single record returns 404, and a write returns 422. Deleting people, clients, projects and tasks is refused with 422: archive them with is_active false. [Invoices, estimates and expenses](/help/api/not-available) lists these endpoints."),
          p("docs/api/COMPATIBILITY.md in the source repository lists each Harvest endpoint with its support level."),
        ],
      },
    ],
  },
];

const OBJECT_PAGES: { slug: string; title: string; description: string; intro: string }[] = [
  { slug: "company", title: "Company", description: "The workspace's settings as Harvest's company object.", intro: "The company is the workspace the token belongs to." },
  { slug: "users", title: "Users", description: "People in the workspace, the token's own person, and their project assignments.", intro: "A user is a person in the workspace. access_roles gives their role: administrator for an owner or admin, manager or member." },
  { slug: "billable-rates", title: "Billable and cost rates", description: "A person's default billable rates over time. Cost rates are not returned.", intro: "A billable rate applies from its start date until the next rate starts." },
  { slug: "clients", title: "Clients and contacts", description: "Clients, and the contact endpoints, which return no records.", intro: "A client owns projects. Archiving a client archives its projects." },
  { slug: "projects", title: "Projects", description: "Projects with their type, budget in hours, fee and dates.", intro: "A project is a retainer, a fixed fee project, an hourly project, an internal project or a time off project. A retainer reads as a project with a monthly budget in hours." },
  { slug: "user-assignments", title: "User assignments", description: "Who is on each project, who manages it, and their rate on it.", intro: "A user assignment puts a person on a project. A person on a project through a team is listed as well." },
  { slug: "task-assignments", title: "Task assignments", description: "The tasks each project offers, and whether each is billable there.", intro: "A task assignment adds a task to a project's task list." },
  { slug: "tasks", title: "Tasks", description: "The workspace's tasks.", intro: "Tasks are shared by projects. New tasks join the standard list." },
  { slug: "roles", title: "Roles", description: "Teams, as Harvest's roles.", intro: "A role here is a team. A team gives its people access to the team's projects." },
  { slug: "time-entries", title: "Time entries", description: "List, create, change and delete time entries, and start and stop timers.", intro: "A time entry is time on a date for a person, project and task. A running timer is listed as a time entry with is_running true." },
  { slug: "reports", title: "Reports", description: "Hours and billable amounts by client, project, task and person; uninvoiced time; project budgets.", intro: "Reports count the entries the token's person can read. The reports endpoints have their own rate limit." },
  { slug: "not-available", title: "Invoices, estimates and expenses", description: "Endpoints for records the time tracker does not have, and what each returns.", intro: "The time tracker has no invoices, estimates or expenses. These endpoints answer so that a Harvest client that calls them keeps working: lists return no records, a single record returns 404 and a write returns 422." },
];

const SUPPORT: Record<Route["support"], string> = {
  supported: "Supported.",
  differences: "Supported with differences.",
  not_supported: "Not supported.",
};

/** Example values for request bodies, from the example objects where a field has the same name. */
function exampleValue(param: Param): unknown {
  const fromEntry = (HARVEST_SHAPES.time_entry as Record<string, unknown>)[param.name];
  const known: Record<string, unknown> = {
    project_id: 3001,
    task_id: 4001,
    user_id: 1001,
    client_id: 2001,
    spent_date: "2026-03-02",
    hours: 1.5,
    notes: "Homepage layout",
    started_time: "9:00am",
    ended_time: "10:30am",
    name: "Example Client",
    first_name: "Alex",
    last_name: "Example",
    email: "alex@example.com",
    amount: 150,
    start_date: "2026-03-01",
    is_billable: true,
    bill_by: "Project",
    budget_by: "project",
    budget: 120,
    fee: 18000,
    user_ids: [1001],
    access_roles: ["member"],
  };
  if (param.name in known) return known[param.name];
  if (fromEntry !== undefined && typeof fromEntry !== "object") return fromEntry;
  switch (param.type) {
    case "integer":
      return 1;
    case "number":
      return 1.5;
    case "boolean":
      return true;
    case "date":
      return "2026-03-02";
    default:
      return "Example";
  }
}

export function curlFor(route: Route, base: string): string {
  const url = `${base}/api${route.path.replace(/\{([a-z_]+)\}/g, (_m, n: string) => String(exampleId(n)))}`;
  const lines = [`curl${route.method === "GET" ? "" : ` -X ${route.method}`} "${url}${route.method === "GET" && route.query?.some((q) => q.name === "from") ? "?from=2026-03-01&to=2026-03-31" : ""}"`];
  lines.push('  -H "Authorization: Bearer $TOKEN"', '  -H "Harvest-Account-Id: $ACCOUNT_ID"', '  -H "User-Agent: MyApp (admin@example.com)"');
  const body = (route.body ?? []).filter((b) => b.required || ["hours", "notes", "budget", "is_fixed_fee", "fee"].includes(b.name));
  if (body.length && route.support !== "not_supported") {
    lines.push('  -H "Content-Type: application/json"');
    lines.push(`  -d '${JSON.stringify(Object.fromEntries(body.map((b) => [b.name, exampleValue(b)])))}'`);
  }
  return lines.join(" \\\n");
}

function exampleId(name: string): number {
  const ids: Record<string, number> = { user_id: 1001, client_id: 2001, project_id: 3001, task_id: 4001, task_assignment_id: 5001, user_assignment_id: 6001, role_id: 7001, time_entry_id: 9001, billable_rate_id: 7 };
  return ids[name] ?? 1;
}

const EXAMPLE_FOR: Partial<Record<ObjectName, string>> = {
  company: "company",
  user: "user",
  billable_rate: "billable_rate",
  client: "client",
  project: "project",
  task: "task",
  task_assignment: "task_assignment",
  user_assignment: "user_assignment",
  project_assignment: "project_assignment",
  role: "role",
  time_entry: "time_entry",
  report_time_client: "report_time_client",
  report_time_project: "report_time_project",
  report_time_task: "report_time_task",
  report_time_team: "report_time_team",
};

export function exampleResponse(route: Route, base: string): string | null {
  if (route.support === "not_supported" && route.handler !== "emptyList" && route.handler !== "emptyReport") return null;
  const r = route.response;
  if (r.kind === "object") {
    const key = EXAMPLE_FOR[r.object];
    return key ? JSON.stringify(HARVEST_SHAPES[key], null, 2) : null;
  }
  if (r.kind === "list") {
    const key = EXAMPLE_FOR[r.object];
    const items = route.support === "not_supported" || !key ? [] : [HARVEST_SHAPES[key]];
    const link = (page: number) => `${base}/api${route.path.replace(/\{([a-z_]+)\}/g, (_m, n: string) => String(exampleId(n)))}?page=${page}&per_page=2000`;
    return JSON.stringify(
      { [r.key]: items, per_page: 2000, total_pages: 1, total_entries: items.length, next_page: null, previous_page: null, page: 1, links: { first: link(1), next: null, previous: null, last: link(1) } },
      null,
      2,
    );
  }
  return null;
}

function paramTable(params: Param[]): Block {
  return {
    kind: "table",
    head: ["Name", "Type", "Required", "Description"],
    rows: params.map((q) => [q.name, q.type, q.required ? "yes" : "no", q.text]),
  };
}

/** The objects an object page describes: the ones its routes return, then the objects nested in them. */
export function objectsOn(slug: string): ObjectName[] {
  const out: ObjectName[] = [];
  const add = (name: ObjectName) => {
    if (out.includes(name)) return;
    out.push(name);
    for (const f of OBJECTS[name]) {
      if (typeof f.type === "object") add("object" in f.type ? f.type.object : f.type.array);
    }
  };
  for (const r of ROUTES.filter((x) => x.page === slug && x.support !== "not_supported")) {
    if (r.response.kind === "object" || r.response.kind === "list") add(r.response.object);
  }
  return out;
}

const typeText = (t: unknown, nullable?: boolean): string => {
  const base = typeof t === "string" ? t : t && typeof t === "object" && "object" in t ? `object (${(t as { object: string }).object})` : `array of ${(t as { array: string }).array}`;
  return nullable ? `${base} or null` : base;
};

export function objectPage(slug: string, base = EXAMPLE_BASE): ApiPage {
  const meta = OBJECT_PAGES.find((o) => o.slug === slug);
  if (!meta) throw new Error(`No API page ${slug}`);
  const sections: DocSection[] = [{ id: "about", title: "About", blocks: [p(meta.intro)] }];
  for (const route of ROUTES.filter((r) => r.page === slug)) {
    const blocks: Block[] = [code(`${route.method} /api${route.path}`), p(`${SUPPORT[route.support]} Scope: ${route.scope}.`)];
    for (const note of route.notes ?? []) blocks.push(p(note));
    if (route.query?.length) blocks.push(p("Query parameters:"), paramTable(route.query));
    if (route.body?.length) blocks.push(p("Body, as JSON or form fields:"), paramTable(route.body));
    blocks.push(p("Example request:"), code(curlFor(route, base)));
    const example = exampleResponse(route, base);
    if (example) blocks.push(p(`Example response, status ${route.status}:`), code(example));
    sections.push({ id: `${route.method.toLowerCase()}-${route.path.replace(/^\/v2\//, "").replace(/[{}]/g, "").replace(/[^a-z0-9]+/g, "-")}`, title: route.summary, blocks });
  }
  for (const name of objectsOn(slug)) {
    sections.push({
      id: `object-${name.replace(/_/g, "-")}`,
      title: `The ${name.replace(/_/g, " ")} object`,
      blocks: [{ kind: "table", head: ["Field", "Type", "Description"], rows: OBJECTS[name].map((f) => [f.name, typeText(f.type, f.nullable), f.note ? `${f.text} ${f.note}` : f.text]) }],
    });
  }
  return { slug, title: meta.title, description: meta.description, routes: slug, sections };
}

export const API_OVERVIEW = {
  title: "API",
  description: "A Harvest API v2 compatible API for scripts and integrations: base URL, authentication and one page per object.",
  lead: [
    "The time tracker serves Harvest API v2's paths, methods, parameters and objects under /api/v2, so a Harvest API client works after you change its base URL and token.",
    "Base URL: {base}/api/v2",
    "The OpenAPI 3.1 document is at {base}/api/v2/openapi.json.",
  ],
};

/** Every API page in reading order. */
export function apiPages(base = EXAMPLE_BASE): ApiPage[] {
  return [...TOPICS.map((t) => fill(t, base)), ...OBJECT_PAGES.map((o) => objectPage(o.slug, base))];
}

export const API_PAGE_SLUGS = [...TOPICS.map((t) => t.slug), ...OBJECT_PAGES.map((o) => o.slug)];

function fill(page: ApiPage, base: string): ApiPage {
  const sub = (t: string) => t.replaceAll("{base}", base);
  return {
    ...page,
    sections: page.sections.map((s) => ({
      ...s,
      blocks: s.blocks.map((b) =>
        b.kind === "p" || b.kind === "code" ? { ...b, text: sub(b.text) } : b.kind === "list" ? { ...b, items: b.items.map(sub) } : b,
      ),
    })),
  };
}

export function apiPage(slug: string, base = EXAMPLE_BASE): ApiPage | null {
  return apiPages(base).find((p) => p.slug === slug) ?? null;
}
