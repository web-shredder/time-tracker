import { describe, expect, it } from "vitest";
import { OBJECTS, type Field, type ObjectName } from "./fields";
import { HARVEST_SHAPES } from "./harvest-shapes.fixture";
import { decodeCursor, encodeCursor, envelope, pageOf, parsePaging } from "./pagination";
import { apiError, blank, htmlBadRequest, htmlNotFound, missingAccount, noCredentials, noSuchAccount } from "./errors";
import { bodyFromText, formatTimeOfDay, parseDate, parseDateTime, parseHours, parseId, parseString, parseTimeOfDay, queryBool, queryDate } from "./params";
import { railsTimeZone } from "./timezones";
import {
  billableRateJson,
  clientJson,
  companyJson,
  contactJson,
  entryJson,
  projectAssignmentJson,
  projectBudgetJson,
  projectJson,
  roleJson,
  taskAssignmentJson,
  taskJson,
  timeReportJson,
  uninvoicedJson,
  userAssignmentJson,
  userJson,
  type EntryRow,
  type Grants,
  type ProjectRow,
  type ReportRow,
  type TaskAssignmentRow,
  type UserAssignmentRow,
  type UserRow,
} from "./serialize";

// Contract tests: each object the API returns has exactly Harvest's field set, nested objects
// included, with Harvest's JSON types; and the rules on cost, rates and emails hold for each role
// and scope.

const T = "2026-01-05T15:00:00.000Z";
const owner: Grants = { role: "owner", memberId: "m-owner", rates: true, people: true };
const memberNoScopes: Grants = { role: "member", memberId: "m-member", rates: false, people: false };

const user: UserRow = { id: "m-1", int_id: 1001, name: "Alex Example", email: "alex@example.com", role: "member", weekly_capacity_minutes: 2400, is_active: true, avatar_url: null, default_rate_cents: 15000, team_names: ["Design"], created_at: T, updated_at: T };
const project: ProjectRow = { id: "p-1", int_id: 3001, name: "Website Refresh", type: "fixed_fee", client_id: "c-1", client_int: 2001, client_name: "Example Client", is_active: true, open_to_all: false, starts_on: "2026-01-01", ends_on: "2026-06-30", budget_minutes: 7200, budget_monthly: false, fee_cents: 1800000, rate_cents: 15000, monthly_fee_cents: null, can_see_money: true, caller_assigned: true, caller_manages: false, created_at: T, updated_at: T };
const ta: TaskAssignmentRow = { project_id: "p-1", task_id: "t-1", int_id: 5001, project_int: 3001, project_name: "Website Refresh", task_int: 4001, task_name: "Design", is_active: true, billable: true, hourly_rate_cents: 15000, created_at: T, updated_at: T };
const ua: UserAssignmentRow = { project_id: "p-1", member_id: "m-1", int_id: 6001, project_int: 3001, project_name: "Website Refresh", client_int: 2001, client_name: "Example Client", user_int: 1001, user_name: "Alex Example", is_active: true, is_project_manager: false, has_own_rate: false, hourly_rate_cents: 15000, created_at: T, updated_at: T };
const entry: EntryRow = {
  ref: "e-1", int_id: 9001, spent_date: "2026-03-02", member_id: "m-1", user_int: 1001, user_name: "Alex Example", client_int: 2001, client_name: "Example Client",
  project_id: "p-1", project_int: 3001, project_name: "Website Refresh", task_id: "t-1", task_int: 4001, task_name: "Design",
  ua_int: 6001, ua_is_manager: false, ua_active: true, ua_rate_cents: 15000, ua_created_at: T, ua_updated_at: T,
  ta_int: 5001, ta_billable: true, ta_active: true, ta_rate_cents: 15000, ta_created_at: T, ta_updated_at: T,
  minutes: 90, note: "Homepage layout", starts_at: "2026-03-02T15:00:00Z", ends_at: "2026-03-02T16:30:00Z", billable: true, is_locked: false,
  asana_task_gid: "1200000000000001", asana_task_name: "Layout", is_running: false, timer_started_at: null, budgeted: true, billable_rate_cents: 15000, created_at: T, updated_at: T,
};
const report: ReportRow = { key_id: "c-1", key_int: 2001, key_name: "Example Client", client_int: 2001, client_name: "Example Client", minutes: 750, billable_minutes: 600, billable_cent_minutes: 600 * 15000, money_hidden: false };

function jsonType(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/** The field names and JSON types of a value, nested objects as nested shapes; nulls match anything nullable. */
function sameShape(actual: unknown, expected: unknown, path: string, fields?: Field[]) {
  const a = actual as Record<string, unknown>;
  const e = expected as Record<string, unknown>;
  expect(Object.keys(a).sort(), `${path}: field names`).toEqual(Object.keys(e).sort());
  for (const key of Object.keys(e)) {
    const field = fields?.find((f) => f.name === key);
    const at = jsonType(a[key]);
    const et = jsonType(e[key]);
    if (at === "null" || et === "null") {
      if (field) expect(field.nullable === true || at === et, `${path}.${key} is null but not nullable`).toBe(true);
      continue;
    }
    expect(at, `${path}.${key}`).toBe(et);
    if (at === "object") {
      const nested = field && typeof field.type === "object" && "object" in field.type ? OBJECTS[field.type.object] : undefined;
      sameShape(a[key], e[key], `${path}.${key}`, nested);
    }
    if (at === "array" && (e[key] as unknown[]).length && (a[key] as unknown[]).length && jsonType((e[key] as unknown[])[0]) === "object") {
      const nested = field && typeof field.type === "object" && "array" in field.type ? OBJECTS[field.type.array] : undefined;
      sameShape((a[key] as unknown[])[0], (e[key] as unknown[])[0], `${path}.${key}[0]`, nested);
    }
  }
}

const OUTPUTS: Record<string, [ObjectName, Record<string, unknown>]> = {
  company: ["company", companyJson({ name: "Example Agency", timezone: "America/Chicago", week_starts_on: 1, read_only: false }, "https://tracker.example.com")],
  user: ["user", userJson(user, owner, "America/Chicago")],
  billable_rate: ["billable_rate", billableRateJson({ int_id: 7, cents: 15000, start_date: "2026-01-01", end_date: null, created_at: T, updated_at: T })],
  client: ["client", clientJson({ id: "c-1", int_id: 2001, name: "Example Client", is_active: true, created_at: T, updated_at: T })],
  project: ["project", projectJson(project, owner)],
  task: ["task", taskJson({ id: "t-1", int_id: 4001, name: "Design", billable_default: true, is_default: true, is_active: true, created_at: T, updated_at: T })],
  task_assignment: ["task_assignment", taskAssignmentJson(ta)],
  user_assignment: ["user_assignment", userAssignmentJson(ua, owner)],
  project_assignment: ["project_assignment", projectAssignmentJson(ua, [ta], owner)],
  contact: ["contact", contactJson({ id: "k-1", int_id: 8001, client_id: "c-1", client_int: 2001, client_name: "Example Client", name: "Pat Example", email: "pat@example.com", title: "Finance lead", phone: "555-0100", created_at: T, updated_at: T })],
  role: ["role", roleJson({ id: "r-1", int_id: 7001, name: "Design", user_ints: [1001], is_active: true, created_at: T, updated_at: T })],
  time_entry: ["time_entry", entryJson(entry, owner, "America/Chicago")],
  report_time_client: ["report_time_client", timeReportJson("clients", report, owner)],
  report_time_project: ["report_time_project", timeReportJson("projects", report, owner)],
  report_time_task: ["report_time_task", timeReportJson("tasks", report, owner)],
  report_time_team: ["report_time_team", timeReportJson("team", report, owner, new Map([["c-1", { capacity: 2400, avatar: "" }]]))],
  report_uninvoiced: ["report_uninvoiced", uninvoicedJson(report, owner)],
  report_project_budget: ["report_project_budget", projectBudgetJson({ project, minutesSpent: 750 })],
};

describe("contract: Harvest field sets and types", () => {
  it.each(Object.keys(OUTPUTS))("%s has exactly Harvest's fields with Harvest's types", (name) => {
    const [object, out] = OUTPUTS[name];
    sameShape(out, HARVEST_SHAPES[name], name, OBJECTS[object]);
    // The field table in fields.ts lists the same fields, so the docs and OpenAPI match too.
    expect(Object.keys(out).sort()).toEqual(OBJECTS[object].map((f) => f.name).sort());
  });

  it("writes times on the 12-hour clock and a running timer with hours so far", () => {
    const out = entryJson(entry, owner, "America/Chicago");
    expect(out.started_time).toBe("9:00am");
    expect(out.ended_time).toBe("10:30am");
    const running = entryJson({ ...entry, is_running: true, minutes: null, timer_started_at: "2026-03-02T15:00:00Z", ends_at: null }, owner, "America/Chicago", new Date("2026-03-02T15:45:00Z"));
    expect(running).toMatchObject({ is_running: true, hours: 0.75, hours_without_timer: 0, ended_time: null, timer_started_at: "2026-03-02T15:00:00Z" });
  });
});

describe("values as the real Harvest API returns them (compared 2026-12-01)", () => {
  it("writes the time zone as a Rails name, and an IANA name Rails has no name for unchanged", () => {
    expect(userJson(user, owner, "America/Chicago").timezone).toBe("Central Time (US & Canada)");
    expect(railsTimeZone("Europe/London")).toBe("London");
    expect(railsTimeZone("America/Boise")).toBe("America/Boise");
  });

  it("names the role in permissions_profile and lists its claims", () => {
    expect(userJson({ ...user, role: "owner" }, owner, "UTC")).toMatchObject({ permissions_profile: "Owner", can_create_projects: true, access_roles: ["administrator"] });
    expect(userJson({ ...user, role: "admin" }, owner, "UTC").permissions_profile).toBe("Administrator");
    expect(userJson({ ...user, role: "manager" }, owner, "UTC")).toMatchObject({ permissions_profile: "Manager", can_create_projects: true });
    const member = userJson(user, owner, "UTC");
    expect(member).toMatchObject({ permissions_profile: "Member", can_create_projects: false, employee_id: null, calendar_integration_source: null });
    expect(member.permissions_claims).toEqual(["timers:read:own", "timers:write:own"]);
    for (const role of ["owner", "admin", "manager", "member"] as const) {
      const claims = userJson({ ...user, role }, owner, "UTC").permissions_claims as string[];
      expect(claims.some((c) => c.startsWith("cost_rates") || c.startsWith("invoices") || c.startsWith("expenses"))).toBe(false);
    }
  });

  it("writes a missing project code as null, a task's default rate as null, and no task rates", () => {
    expect(projectJson(project, owner).code).toBeNull();
    expect((entryJson(entry, owner, "UTC").project as { code: unknown }).code).toBeNull();
    expect(taskJson({ id: "t-1", int_id: 4001, name: "Design", billable_default: true, is_default: true, is_active: true, created_at: T, updated_at: T }).default_hourly_rate).toBeNull();
    expect(taskAssignmentJson(ta).hourly_rate).toBeNull();
    expect((entryJson(entry, owner, "UTC").task_assignment as { hourly_rate: unknown }).hourly_rate).toBeNull();
    const pa = projectAssignmentJson(ua, [ta], owner);
    expect((pa.task_assignments as { hourly_rate: unknown }[])[0].hourly_rate).toBeNull();
    // The person's own rate on the project stays where Harvest has it.
    expect(pa.hourly_rate).toBe(150);
  });

  it("lists a project assignment's tasks by task name and marks the project billable or not", () => {
    const tasks = [{ ...ta, int_id: 1, task_name: "Writing" }, { ...ta, int_id: 2, task_name: "Design" }, { ...ta, int_id: 3, task_name: "Meetings" }];
    const pa = projectAssignmentJson(ua, tasks, owner, false);
    expect((pa.task_assignments as { task: { name: string } }[]).map((t) => t.task.name)).toEqual(["Design", "Meetings", "Writing"]);
    expect(pa.project).toMatchObject({ is_billable: false, code: null });
  });

  it("marks use_default_rates on an entry's assignment from the person's own project rate", () => {
    expect((entryJson({ ...entry, ua_own_rate: true }, owner, "UTC").user_assignment as { use_default_rates: boolean }).use_default_rates).toBe(false);
    expect((entryJson(entry, owner, "UTC").user_assignment as { use_default_rates: boolean }).use_default_rates).toBe(true);
  });

  it("reports nothing invoiced, and hides the invoiced amount with the other amounts", () => {
    expect(uninvoicedJson(report, owner)).toMatchObject({ uninvoiced_hours: 10, uninvoiced_amount: 1500, invoiced_amount: 0 });
    expect(uninvoicedJson(report, { ...owner, rates: false })).toMatchObject({ uninvoiced_amount: null, invoiced_amount: null });
  });
});

describe("error bodies as the real Harvest API returns them", () => {
  it("writes 404 as status and error, 400 and 422 as message only, 401 as OAuth", () => {
    expect(apiError(404, "ignored").body).toEqual({ status: 404, error: "Not Found" });
    expect(apiError(422, "Name can't be blank").body).toEqual({ message: "Name can't be blank" });
    expect(apiError(400, "Invalid per_page parameter: must be from 1 to 2000").body).toEqual({ message: "Invalid per_page parameter: must be from 1 to 2000" });
    expect(apiError(401, "x").body).toEqual({ error: "invalid_token", error_description: "x" });
    expect(apiError(403, "x").body).toEqual({ status: 403, error: "Forbidden", message: "x" });
  });

  it("answers a request without credentials with Harvest's empty 404", () => {
    expect(noCredentials()).toMatchObject({ status: 404, body: "", headers: { "Content-Type": "application/json; charset=utf-8" } });
  });

  it("answers a missing account with 400 bad_request and another account with plain-text 404", () => {
    expect(missingAccount()).toEqual({ status: 400, body: { error: "bad_request", error_description: "Harvest-Account-Id header required" } });
    expect(noSuchAccount()).toMatchObject({ status: 404, body: "No such account.", headers: { "Content-Type": "text/plain; charset=utf-8" } });
  });

  it("answers an unknown path and a body that is not JSON with HTML pages", () => {
    expect(htmlNotFound()).toMatchObject({ status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
    expect(String(htmlNotFound().body)).toContain("<html>");
    expect(htmlBadRequest().status).toBe(400);
  });

  it("words missing fields as Rails does", () => {
    expect(blank(["project_id", "task_id", "spent_date"])).toBe("Project can't be blank, Task can't be blank, Spent date can't be blank");
    expect(parseString(undefined, "name", 10)).toEqual({ ok: false, error: "Name can't be blank" });
    expect(parseString("  ", "name", 10)).toEqual({ ok: false, error: "Name can't be blank" });
  });
});

describe("objects strict clients require", () => {
  it("sends a user assignment with id 0 for a person not assigned to an open project", () => {
    const out = entryJson({ ...entry, ua_int: null, ua_is_manager: null, ua_active: null, ua_rate_cents: null }, owner, "UTC");
    sameShape(out.user_assignment, (HARVEST_SHAPES.time_entry as Record<string, unknown>).user_assignment, "user_assignment", OBJECTS.user_assignment_embedded);
    expect((out.user_assignment as { id: number }).id).toBe(0);
    expect(projectJson({ ...project, budget_minutes: null }, owner).over_budget_notification_percentage).toBe(80);
  });
});

describe("cost, rates and emails", () => {
  const roles: Grants["role"][] = ["owner", "admin", "manager", "member"];

  it("returns cost_rate and cost_budget as null for every role and scope", () => {
    for (const role of roles) {
      for (const rates of [true, false]) {
        const g: Grants = { role, memberId: "x", rates, people: true };
        expect(userJson({ ...user, default_rate_cents: 15000 }, g, "UTC").cost_rate).toBeNull();
        expect(entryJson(entry, g, "UTC").cost_rate).toBeNull();
        expect(projectJson(project, g).cost_budget).toBeNull();
      }
    }
  });

  it("returns billable rates and fees only with rates:read, and only what the database returned", () => {
    expect(entryJson(entry, { ...owner, rates: false }, "UTC").billable_rate).toBeNull();
    expect(entryJson(entry, owner, "UTC").billable_rate).toBe(150);
    // The database returns no rate to a member: null whatever the scope.
    expect(entryJson({ ...entry, billable_rate_cents: null, ua_rate_cents: null, ta_rate_cents: null }, { ...memberNoScopes, rates: true }, "UTC").billable_rate).toBeNull();
    const hidden = projectJson({ ...project, fee_cents: null, rate_cents: null, can_see_money: false }, { ...owner, role: "manager" });
    expect(hidden).toMatchObject({ fee: null, hourly_rate: null, fee_schedule: null, milestones: null });
    expect(projectJson(project, { ...owner, rates: false })).toMatchObject({ fee: null, hourly_rate: null });
    expect(timeReportJson("clients", report, { ...owner, rates: false })).toMatchObject({ billable_amount: null, currency: null });
    expect(timeReportJson("clients", { ...report, money_hidden: true }, owner)).toMatchObject({ billable_amount: null });
    expect(timeReportJson("clients", report, owner).billable_amount).toBe(1500);
  });

  it("shows another person's email only to an owner or admin with people:read; one's own always", () => {
    expect(userJson(user, owner, "UTC").email).toBe("alex@example.com");
    expect(userJson(user, { ...owner, people: false }, "UTC").email).toBeNull();
    expect(userJson(user, { ...owner, role: "manager" }, "UTC").email).toBeNull();
    expect(userJson(user, { ...memberNoScopes, memberId: "m-1" }, "UTC").email).toBe("alex@example.com");
  });
});

describe("pagination", () => {
  const url = new URL("https://tracker.example.com/api/v2/time_entries?from=2026-01-01&access_token=secret");

  it("defaults to page 1 of 2000 and refuses a bad page or per_page with Harvest's messages", () => {
    expect(parsePaging(new URLSearchParams())).toEqual({ ok: true, value: { page: 1, perPage: 2000 } });
    expect(parsePaging(new URLSearchParams("per_page=2001"))).toEqual({ ok: false, status: 400, error: "Invalid per_page parameter: must be from 1 to 2000" });
    expect(parsePaging(new URLSearchParams("per_page=0"))).toEqual({ ok: false, status: 400, error: "Invalid per_page parameter: must be from 1 to 2000" });
    expect(parsePaging(new URLSearchParams("per_page=abc"))).toEqual({ ok: false, status: 400, error: "Invalid per_page parameter: must be an integer" });
    expect(parsePaging(new URLSearchParams("page=0"))).toEqual({ ok: false, status: 400, error: "Invalid page parameter: must be greater than 0" });
    expect(parsePaging(new URLSearchParams("page=-1"))).toEqual({ ok: false, status: 400, error: "Invalid page parameter: must be greater than 0" });
    expect(parsePaging(new URLSearchParams("page=abc"))).toEqual({ ok: false, status: 400, error: "Invalid page parameter: must be an integer" });
  });

  it("counts pages, links keep the filters, and never carry a token", () => {
    const e = envelope(5, { page: 2, perPage: 2 }, url);
    expect(e).toMatchObject({ total_entries: 5, total_pages: 3, page: 2, next_page: 3, previous_page: 1, per_page: 2 });
    // Harvest's link form past the first page: the request's parameters plus page, per_page and ref, keys sorted.
    expect(e.links.next).toBe("https://tracker.example.com/api/v2/time_entries?from=2026-01-01&page=3&per_page=2&ref=next");
    expect(e.links.previous).toBe("https://tracker.example.com/api/v2/time_entries?from=2026-01-01&page=1&per_page=2&ref=previous");
    expect(e.links.first).toContain("ref=first");
    expect(e.links.last).toContain("page=3&per_page=2&ref=last");
    expect(JSON.stringify(e.links)).not.toContain("secret");
    const last = envelope(5, { page: 3, perPage: 2 }, url);
    expect(last.next_page).toBeNull();
    expect(last.links.next).toBeNull();
    const none = envelope(0, { page: 1, perPage: 2000 }, url);
    expect(none).toMatchObject({ total_pages: 1, next_page: null, previous_page: null });
    // A page past the end, as Harvest answers it: no records, previous_page the last page.
    expect(envelope(9, { page: 999, perPage: 2000 }, url)).toMatchObject({ page: 999, total_pages: 1, next_page: null, previous_page: 1 });
  });

  it("links the first page to the next by a cursor, and a cursor page on by cursors with no page numbers", () => {
    const list = new URL("https://tracker.example.com/api/v2/users?per_page=2");
    const first = envelope(5, { page: 1, perPage: 2 }, list);
    expect(first).toMatchObject({ page: 1, next_page: 2, previous_page: null });
    const next = new URL(first.links.next!);
    expect([...next.searchParams.keys()]).toEqual(["cursor", "per_page", "ref"]);
    expect(next.searchParams.get("ref")).toBe("next_cursor");
    const second = parsePaging(next.searchParams);
    expect(second).toEqual({ ok: true, value: { page: 2, perPage: 2, cursor: true } });
    const e = envelope(5, (second as { value: { page: number; perPage: number; cursor: boolean } }).value, next);
    expect(e).toMatchObject({ page: null, next_page: null, previous_page: null, total_pages: 3 });
    expect(new URL(e.links.next!).searchParams.get("ref")).toBe("next_cursor");
    expect(new URL(e.links.previous!).searchParams.get("ref")).toBe("previous_cursor");
    expect(decodeCursor(new URL(e.links.previous!).searchParams.get("cursor")!)).toBe(1);
    expect(e.links.last).toContain("page=3&per_page=2&ref=last");
  });

  it("refuses a cursor it did not write with Harvest's 422, and lets a cursor win over page", () => {
    expect(parsePaging(new URLSearchParams("cursor=garbage"))).toEqual({ ok: false, status: 422, error: "Invalid cursor parameter: must be a valid base64 encoded JSON string" });
    expect(parsePaging(new URLSearchParams("page=9&cursor=" + encodeCursor("after", 1)))).toMatchObject({ ok: true, value: { page: 2, cursor: true } });
    expect(parsePaging(new URLSearchParams("page=abc"))).toMatchObject({ ok: false, status: 400 });
  });

  it("slices in-memory lists under the collection key", () => {
    const out = pageOf("clients", [1, 2, 3], { page: 2, perPage: 2 }, url);
    expect(out.clients).toEqual([3]);
    expect(out.total_entries).toBe(3);
  });
});

describe("parameters", () => {
  it("parses ids, dates, date-times, times and hours, and refuses the rest", () => {
    expect(parseId("42", "id")).toEqual({ ok: true, value: 42 });
    expect(parseId(-1, "id").ok).toBe(false);
    expect(parseId("1e3", "id").ok).toBe(false);
    expect(parseDate("20260301", "from")).toEqual({ ok: true, value: "2026-03-01" });
    expect(parseDate("2026-02-30", "from").ok).toBe(false);
    expect(parseDateTime("2026-03-01T10:00:00-06:00", "u")).toEqual({ ok: true, value: "2026-03-01T16:00:00.000Z" });
    expect(parseDateTime("yesterday", "u").ok).toBe(false);
    expect(parseTimeOfDay("9:30am", "t")).toEqual({ ok: true, value: 570 });
    expect(parseTimeOfDay("12:00am", "t")).toEqual({ ok: true, value: 0 });
    expect(parseTimeOfDay("2:15 PM", "t")).toEqual({ ok: true, value: 855 });
    expect(parseTimeOfDay("14:15", "t")).toEqual({ ok: true, value: 855 });
    expect(parseTimeOfDay("13:00pm", "t").ok).toBe(false);
    expect(formatTimeOfDay(855)).toBe("2:15pm");
    expect(parseHours(1.5, "hours")).toEqual({ ok: true, value: 90 });
    expect(parseHours("1:30", "hours")).toEqual({ ok: true, value: 90 });
    expect(parseHours(0, "hours").ok).toBe(false);
    expect(parseHours(25, "hours").ok).toBe(false);
  });

  it("reads filters as Harvest does: only true and false, dates or date-times", () => {
    expect(queryBool("true")).toBe(true);
    expect(queryBool("false")).toBe(false);
    expect(queryBool("1")).toBeNull();
    expect(queryBool("maybe")).toBeNull();
    expect(queryBool(null)).toBeNull();
    expect(queryDate("20261101")).toEqual({ ok: true, value: "2026-11-01" });
    expect(queryDate("2026-11-01T00:00:00Z")).toEqual({ ok: true, value: "2026-11-01" });
    expect(queryDate("notadate").ok).toBe(false);
  });

  it("reads JSON and form bodies, nested form fields included, and bounds them", () => {
    expect(bodyFromText('{"hours":1}', "application/json")).toEqual({ ok: true, value: { hours: 1 } });
    expect(bodyFromText("project_id=1&external_reference[id]=99&user_ids[]=1&user_ids[]=2", "application/x-www-form-urlencoded")).toEqual({
      ok: true,
      value: { project_id: "1", external_reference: { id: "99" }, user_ids: ["1", "2"] },
    });
    expect(bodyFromText("[1]", "application/json").ok).toBe(false);
    expect(bodyFromText("x".repeat(300_000), "application/json").ok).toBe(false);
  });
});
