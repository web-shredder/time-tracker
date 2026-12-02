// Every endpoint of Harvest API v2 and what /api/v2 does with it. This table is the one source for
// the request router (src/server/harvest-api/dispatch.ts matches requests against it), the OpenAPI
// document (openapi.ts, served at /api/v2/openapi.json and committed at docs/api/openapi.json), the
// compatibility matrix (docs/api/COMPATIBILITY.md) and the docs pages under /docs/api. A test
// fails when a route has no handler or a handler no route, and when the committed files differ
// from what this table generates.

import type { FieldType, ObjectName } from "./fields";

export type Support = "supported" | "differences" | "not_supported";

export type Scope = "reports:read" | "time:write" | "projects:write" | "clients:write" | "people:write";

export type Param = {
  name: string;
  type: Exclude<FieldType, { object: ObjectName } | { array: ObjectName }> | "object";
  required?: boolean;
  text: string;
};

export type Response =
  | { kind: "list"; key: string; object: ObjectName }
  | { kind: "object"; object: ObjectName }
  | { kind: "empty" }
  | { kind: "teammates" };

export type Route = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** Harvest's path, with {name} for each integer in it. */
  path: string;
  /** The docs page it is listed on: /docs/api/<page>. */
  page: string;
  summary: string;
  support: Support;
  /** For "differences" and "not_supported": what differs or why, in plain sentences. */
  notes?: string[];
  /** The scope a token needs, besides being valid for the workspace. */
  scope: Scope;
  /** The report rate limit (100 requests in 15 minutes) instead of the general one. */
  report?: boolean;
  query?: Param[];
  body?: Param[];
  status: 200 | 201;
  response: Response;
  /** The handler's name in src/server/harvest-api/handlers. */
  handler: string;
};

const PAGE: Param[] = [
  { name: "page", type: "integer", text: "The page to return, from 1. Default 1. A page past the end returns no records." },
  { name: "per_page", type: "integer", text: "Records per page, 1 to 2000. Default 2000. Another value is refused with 400." },
];
const UPDATED_SINCE: Param = { name: "updated_since", type: "datetime", text: "Only records changed at or after this ISO 8601 date-time. A value that is not a date-time is refused with 400." };
const IS_ACTIVE: Param = { name: "is_active", type: "boolean", text: "true for active records only, false for archived only. Another value is ignored, as in Harvest." };

const NO_INVOICES = "The time tracker has no invoices. Lists are empty, a single record is not found (404), and a write is refused (422).";
const NO_ESTIMATES = "The time tracker has no estimates. Lists are empty, a single record is not found (404), and a write is refused (422).";
const NO_EXPENSES = "The time tracker has no expenses. Lists are empty, a single record is not found (404), and a write is refused (422).";
const NO_COST = "This API does not return cost rates, for any role or scope: the list is empty, a single rate is not found (404) and a write is refused (403).";

type Def = Omit<Route, "status" | "scope"> & { status?: 200 | 201; scope?: Scope };

function r(def: Def): Route {
  const write = def.method !== "GET";
  return { status: def.method === "POST" && def.support !== "not_supported" ? 201 : 200, scope: write ? "time:write" : "reports:read", ...def };
}

/** The empty, refused or not-found answers for an object this app does not have. */
function absent(base: string, page: string, key: string, object: ObjectName, why: string, opts: { listQuery?: Param[]; idName: string; noWrite?: boolean; writes?: ("POST" | "PATCH" | "DELETE")[] }): Route[] {
  const item = `${base}/{${opts.idName}}`;
  const writes = opts.writes ?? ["POST", "PATCH", "DELETE"];
  const out: Route[] = [
    r({ method: "GET", path: base, page, summary: `List ${key.replace(/_/g, " ")}`, support: "not_supported", notes: [why], query: [...(opts.listQuery ?? []), ...PAGE], response: { kind: "list", key, object }, handler: "emptyList" }),
    r({ method: "GET", path: item, page, summary: `Retrieve one`, support: "not_supported", notes: [why], response: { kind: "object", object }, handler: "notFound" }),
  ];
  for (const method of writes) {
    out.push(
      r({
        method,
        path: method === "POST" ? base : item,
        page,
        summary: method === "POST" ? "Create" : method === "PATCH" ? "Update" : "Delete",
        support: "not_supported",
        notes: [why],
        scope: "reports:read",
        status: 200,
        response: { kind: "empty" },
        handler: "unsupportedWrite",
      }),
    );
  }
  return out;
}

const ENTRY_FILTERS: Param[] = [
  { name: "user_id", type: "integer", text: "Only this person's entries. An id that is not an integer matches none." },
  { name: "client_id", type: "integer", text: "Only entries on this client's projects." },
  { name: "project_id", type: "integer", text: "Only entries on this project." },
  { name: "task_id", type: "integer", text: "Only entries on this task." },
  { name: "external_reference_id", type: "string", text: "Only entries attached to this Asana task id." },
  { name: "is_billed", type: "boolean", text: "true matches no entry: nothing is invoiced here. false matches each entry. Another value is ignored." },
  { name: "is_running", type: "boolean", text: "true for running timers only, false for stopped entries only. Another value is ignored." },
  { name: "approval_status", type: "string", text: "unsubmitted matches each entry; submitted, approved and any other value match none." },
  UPDATED_SINCE,
  { name: "from", type: "date", text: "Only entries on or after this date: YYYY-MM-DD, YYYYMMDD or a date-time. Another value is refused with 400." },
  { name: "to", type: "date", text: "Only entries on or before this date." },
];

const ENTRY_BODY_COMMON: Param[] = [
  { name: "user_id", type: "integer", text: "The person the entry is for. Default: the token's person. Logging for someone else needs the same right as in the app." },
  { name: "project_id", type: "integer", required: true, text: "The project." },
  { name: "task_id", type: "integer", required: true, text: "The task. It must be on the project's task list." },
  { name: "spent_date", type: "date", required: true, text: "The date the time counts on." },
  { name: "notes", type: "string", text: "The note, up to 2000 characters. Required when the workspace requires notes." },
  { name: "external_reference", type: "object", text: "An Asana task: id (the task id) or permalink (its address). The task must be in an Asana project linked to the project." },
];

const REPORT_QUERY: Param[] = [
  { name: "from", type: "date", required: true, text: "The first date, YYYY-MM-DD or YYYYMMDD. Without it the report is refused with 400." },
  { name: "to", type: "date", required: true, text: "The last date, at most one year after from (400 otherwise). A to before from returns no rows." },
  ...PAGE,
];

export const ROUTES: Route[] = [
  // Company
  r({ method: "GET", path: "/v2/company", page: "company", summary: "Retrieve the company", support: "differences", notes: ["Fields the time tracker has no data for hold their empty value; see the field table."], response: { kind: "object", object: "company" }, handler: "getCompany" }),
  r({ method: "PATCH", path: "/v2/company", page: "company", summary: "Update the company", support: "not_supported", notes: ["Timer mode and weekly capacity are not workspace settings here. Change workspace settings in the app."], status: 200, response: { kind: "empty" }, handler: "unsupportedWrite" }),
  r({ method: "GET", path: "/v2/company/reimbursement_settings", page: "company", summary: "Retrieve reimbursement settings", support: "not_supported", notes: [NO_EXPENSES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "PATCH", path: "/v2/company/reimbursement_settings", page: "company", summary: "Update reimbursement settings", support: "not_supported", notes: [NO_EXPENSES], response: { kind: "empty" }, handler: "unsupportedWrite" }),
  r({ method: "POST", path: "/v2/company/e_invoicing", page: "company", summary: "Enroll in e-invoicing", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "unsupportedWrite" }),
  r({ method: "DELETE", path: "/v2/company/e_invoicing", page: "company", summary: "Leave e-invoicing", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "unsupportedWrite" }),

  // Users
  r({ method: "GET", path: "/v2/users", page: "users", summary: "List users", support: "differences", notes: ["Owners, admins and managers may list people; a member is refused (403), as in Harvest. Emails of other people need an owner or admin token with people:read.", "first_name is the first word of the name and last_name the rest."], query: [IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "users", object: "user" }, handler: "listUsers" }),
  r({ method: "GET", path: "/v2/users/me", page: "users", summary: "Retrieve the token's person", support: "differences", notes: ["The same fields as a user. The email is the person's own."], response: { kind: "object", object: "user" }, handler: "getMe" }),
  r({ method: "GET", path: "/v2/users/{user_id}", page: "users", summary: "Retrieve a user", support: "differences", query: [], response: { kind: "object", object: "user" }, handler: "getUser" }),
  r({ method: "POST", path: "/v2/users", page: "users", summary: "Create a user", support: "differences", scope: "people:write", notes: ["Adds the person with the role from access_roles (administrator becomes admin, manager, member) and sends the app's invitation. Only an owner can add an owner.", "default_hourly_rate and cost_rate are not taken: set rates with the billable rates endpoint. timezone, is_contractor and has_access_to_all_future_projects are ignored."], body: [
    { name: "first_name", type: "string", required: true, text: "First name." },
    { name: "last_name", type: "string", required: true, text: "Last name." },
    { name: "email", type: "string", required: true, text: "Email. The person signs in with it." },
    { name: "weekly_capacity", type: "integer", text: "Weekly capacity in seconds. Default 144000 (40 hours)." },
    { name: "access_roles", type: "string[]", text: "administrator, manager or member. Default member." },
  ], response: { kind: "object", object: "user" }, handler: "createUser" }),
  r({ method: "PATCH", path: "/v2/users/{user_id}", page: "users", summary: "Update a user", support: "differences", scope: "people:write", notes: ["Changes the name, weekly capacity, role (access_roles) and is_active (false archives, true restores). Email, timezone and the other fields are ignored."], body: [
    { name: "first_name", type: "string", text: "First name." },
    { name: "last_name", type: "string", text: "Last name." },
    { name: "weekly_capacity", type: "integer", text: "Weekly capacity in seconds." },
    { name: "access_roles", type: "string[]", text: "administrator, manager or member." },
    { name: "is_active", type: "boolean", text: "false archives the person; true restores them." },
  ], response: { kind: "object", object: "user" }, handler: "updateUser" }),
  r({ method: "PATCH", path: "/v2/users/me", page: "users", summary: "Update the token's person", support: "differences", scope: "people:write", notes: ["The update of /v2/users/{user_id} for the token's own person, with the same fields and rules. An owner or admin edits people, themselves included; other roles cannot hold people:write, so their tokens are refused (403). PUT is accepted too, as in Harvest."], body: [
    { name: "first_name", type: "string", text: "First name." },
    { name: "last_name", type: "string", text: "Last name." },
    { name: "weekly_capacity", type: "integer", text: "Weekly capacity in seconds." },
  ], response: { kind: "object", object: "user" }, handler: "updateMe" }),
  r({ method: "DELETE", path: "/v2/users/{user_id}", page: "users", summary: "Delete a user", support: "differences", scope: "people:write", notes: ["As in Harvest, only a person with no time entries can be deleted; anyone else is refused (422): archive them with is_active false. Needs an owner or admin token; the app's rules on owners and the last owner apply."], response: { kind: "empty" }, handler: "deleteUser" }),
  r({ method: "GET", path: "/v2/users/{user_id}/billable_rates", page: "billable-rates", summary: "List a user's billable rates", support: "differences", notes: ["Needs rates:read, and an owner, admin or manager token, as in the app."], query: PAGE, response: { kind: "list", key: "billable_rates", object: "billable_rate" }, handler: "listBillableRates" }),
  r({ method: "GET", path: "/v2/users/{user_id}/billable_rates/{billable_rate_id}", page: "billable-rates", summary: "Retrieve a billable rate", support: "differences", response: { kind: "object", object: "billable_rate" }, handler: "getBillableRate" }),
  r({ method: "POST", path: "/v2/users/{user_id}/billable_rates", page: "billable-rates", summary: "Create a billable rate", support: "differences", scope: "people:write", notes: ["start_date is required here: the app keeps rate history from a date and does not replace it."], body: [
    { name: "amount", type: "number", required: true, text: "The hourly rate in dollars." },
    { name: "start_date", type: "date", required: true, text: "The first day the rate applies." },
  ], response: { kind: "object", object: "billable_rate" }, handler: "createBillableRate" }),
  r({ method: "GET", path: "/v2/users/{user_id}/cost_rates", page: "billable-rates", summary: "List a user's cost rates", support: "not_supported", notes: [NO_COST], query: PAGE, response: { kind: "list", key: "cost_rates", object: "cost_rate" }, handler: "emptyList" }),
  r({ method: "GET", path: "/v2/users/{user_id}/cost_rates/{cost_rate_id}", page: "billable-rates", summary: "Retrieve a cost rate", support: "not_supported", notes: [NO_COST], response: { kind: "object", object: "cost_rate" }, handler: "notFound" }),
  r({ method: "POST", path: "/v2/users/{user_id}/cost_rates", page: "billable-rates", summary: "Create a cost rate", support: "not_supported", notes: [NO_COST], response: { kind: "empty" }, handler: "forbiddenCost" }),
  r({ method: "GET", path: "/v2/users/{user_id}/project_assignments", page: "users", summary: "List a user's project assignments", support: "differences", notes: ["A member reads only their own."], query: [UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "project_assignments", object: "project_assignment" }, handler: "listProjectAssignments" }),
  r({ method: "GET", path: "/v2/users/me/project_assignments", page: "users", summary: "List the token person's project assignments", support: "differences", notes: ["Projects open to everyone are listed only where the person is assigned."], query: [UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "project_assignments", object: "project_assignment" }, handler: "listMyProjectAssignments" }),
  r({ method: "GET", path: "/v2/users/{user_id}/teammates", page: "users", summary: "List a manager's teammates", support: "not_supported", notes: ["The time tracker has teams, not teammates; teams are listed as roles. The list is empty."], query: PAGE, response: { kind: "list", key: "teammates", object: "teammate" }, handler: "emptyList" }),
  r({ method: "PATCH", path: "/v2/users/{user_id}/teammates", page: "users", summary: "Set a manager's teammates", support: "not_supported", notes: ["Use roles (teams) instead."], response: { kind: "empty" }, handler: "unsupportedWrite" }),

  // Clients
  r({ method: "GET", path: "/v2/clients", page: "clients", summary: "List clients", support: "differences", notes: ["Owners, admins and managers; a member is refused (403). address is null and currency is USD."], query: [IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "clients", object: "client" }, handler: "listClients" }),
  r({ method: "GET", path: "/v2/clients/{client_id}", page: "clients", summary: "Retrieve a client", support: "differences", response: { kind: "object", object: "client" }, handler: "getClient" }),
  r({ method: "POST", path: "/v2/clients", page: "clients", summary: "Create a client", support: "differences", scope: "clients:write", notes: ["address and currency are ignored."], body: [
    { name: "name", type: "string", required: true, text: "The client's name, up to 200 characters." },
    { name: "is_active", type: "boolean", text: "false creates it archived." },
  ], response: { kind: "object", object: "client" }, handler: "createClient" }),
  r({ method: "PATCH", path: "/v2/clients/{client_id}", page: "clients", summary: "Update a client", support: "differences", scope: "clients:write", notes: ["Changes name and is_active. address and currency are ignored."], body: [
    { name: "name", type: "string", text: "The client's name." },
    { name: "is_active", type: "boolean", text: "false archives the client and its projects; true restores it." },
  ], response: { kind: "object", object: "client" }, handler: "updateClient" }),
  r({ method: "DELETE", path: "/v2/clients/{client_id}", page: "clients", summary: "Delete a client", support: "not_supported", scope: "clients:write", notes: ["Archive with is_active false. Deleting clients is not offered by the app."], response: { kind: "empty" }, handler: "unsupportedWrite" }),
  r({ method: "GET", path: "/v2/contacts", page: "clients", summary: "List contacts", support: "differences", notes: ["Owners, admins and managers; a member is refused (403). A contact has one name and one phone number: first_name is the first word of the name, the phone is phone_office, and phone_mobile and fax are empty. invoice_recipient_status is none: invoice recipients are chosen per client in the app."], query: [{ name: "client_id", type: "integer", text: "Only this client's contacts." }, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "contacts", object: "contact" }, handler: "listContacts" }),
  r({ method: "GET", path: "/v2/contacts/{contact_id}", page: "clients", summary: "Retrieve a contact", support: "differences", response: { kind: "object", object: "contact" }, handler: "getContact" }),
  r({ method: "POST", path: "/v2/contacts", page: "clients", summary: "Create a contact", support: "differences", scope: "clients:write", notes: ["email is required here: the app sends invoices to contacts by email. phone_office, or else phone_mobile, is kept as the one phone number; fax is ignored. A client has one contact per email address."], body: [
    { name: "client_id", type: "integer", required: true, text: "The client." },
    { name: "first_name", type: "string", required: true, text: "First name." },
    { name: "last_name", type: "string", text: "Last name." },
    { name: "email", type: "string", required: true, text: "Email." },
    { name: "title", type: "string", text: "Title." },
    { name: "phone_office", type: "string", text: "Phone number." },
    { name: "phone_mobile", type: "string", text: "Used when phone_office is not sent." },
  ], response: { kind: "object", object: "contact" }, handler: "createContact" }),
  r({ method: "PATCH", path: "/v2/contacts/{contact_id}", page: "clients", summary: "Update a contact", support: "differences", scope: "clients:write", notes: ["Changes first_name, last_name, title, email and the phone number. client_id and fax are ignored: a contact stays with its client."], body: [
    { name: "first_name", type: "string", text: "First name." },
    { name: "last_name", type: "string", text: "Last name." },
    { name: "email", type: "string", text: "Email." },
    { name: "title", type: "string", text: "Title." },
    { name: "phone_office", type: "string", text: "Phone number." },
  ], response: { kind: "object", object: "contact" }, handler: "updateContact" }),
  r({ method: "DELETE", path: "/v2/contacts/{contact_id}", page: "clients", summary: "Delete a contact", support: "supported", scope: "clients:write", response: { kind: "empty" }, handler: "deleteContact" }),

  // Projects
  r({ method: "GET", path: "/v2/projects", page: "projects", summary: "List projects", support: "differences", notes: ["Owners and admins list the whole workspace's projects; a manager the projects they are on; a member is refused (403), as in Harvest.", "A retainer is a project with budget_is_monthly true and its monthly hours as budget. code, notes and tags are empty; cost_budget is null."], query: [IS_ACTIVE, { name: "client_id", type: "integer", text: "Only this client's projects." }, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "projects", object: "project" }, handler: "listProjects" }),
  r({ method: "GET", path: "/v2/projects/{project_id}", page: "projects", summary: "Retrieve a project", support: "differences", response: { kind: "object", object: "project" }, handler: "getProject" }),
  r({ method: "POST", path: "/v2/projects", page: "projects", summary: "Create a project", support: "differences", scope: "projects:write", notes: ["is_fixed_fee true makes a fixed fee project; is_billable false an internal project; otherwise an hourly project. Retainers are created in the app, since they need monthly terms.", "budget is taken in hours (budget_by project); fee for a fixed fee project. hourly_rate, bill_by, budget_by values other than project and none, code, notes and the notification fields are ignored."], body: [
    { name: "client_id", type: "integer", required: true, text: "The client." },
    { name: "name", type: "string", required: true, text: "The project's name." },
    { name: "is_billable", type: "boolean", required: true, text: "false makes an internal project." },
    { name: "bill_by", type: "string", required: true, text: "Accepted and ignored." },
    { name: "budget_by", type: "string", required: true, text: "project to keep budget as an hours budget; none for no budget." },
    { name: "is_fixed_fee", type: "boolean", text: "true makes a fixed fee project." },
    { name: "fee", type: "number", text: "A fixed fee project's total fee in dollars." },
    { name: "budget", type: "number", text: "The hours budget." },
    { name: "starts_on", type: "date", text: "The start date." },
    { name: "ends_on", type: "date", text: "The end date." },
    { name: "is_active", type: "boolean", text: "false creates it archived." },
  ], response: { kind: "object", object: "project" }, handler: "createProject" }),
  r({ method: "PATCH", path: "/v2/projects/{project_id}", page: "projects", summary: "Update a project", support: "differences", scope: "projects:write", notes: ["Changes client_id, name, budget (hours), fee, starts_on, ends_on and is_active. Other fields are ignored. Changing the type is done in the app."], body: [
    { name: "client_id", type: "integer", text: "The client." },
    { name: "name", type: "string", text: "The project's name." },
    { name: "budget", type: "number", text: "The hours budget; null removes it." },
    { name: "fee", type: "number", text: "A fixed fee project's total fee; null removes it." },
    { name: "starts_on", type: "date", text: "The start date." },
    { name: "ends_on", type: "date", text: "The end date." },
    { name: "is_active", type: "boolean", text: "false archives the project; true restores it." },
  ], response: { kind: "object", object: "project" }, handler: "updateProject" }),
  r({ method: "DELETE", path: "/v2/projects/{project_id}", page: "projects", summary: "Delete a project", support: "not_supported", scope: "projects:write", notes: ["Archive with is_active false. Deleting a project and its time is not offered by the app."], response: { kind: "empty" }, handler: "unsupportedWrite" }),

  // User assignments
  r({ method: "GET", path: "/v2/user_assignments", page: "user-assignments", summary: "List user assignments", support: "differences", notes: ["budget is null. A member is refused (403)."], query: [{ name: "user_id", type: "integer", text: "Only this person's assignments." }, IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "user_assignments", object: "user_assignment" }, handler: "listUserAssignments" }),
  r({ method: "GET", path: "/v2/projects/{project_id}/user_assignments", page: "user-assignments", summary: "List a project's user assignments", support: "differences", query: [{ name: "user_id", type: "integer", text: "Only this person's assignment." }, IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "user_assignments", object: "user_assignment" }, handler: "listProjectUserAssignments" }),
  r({ method: "GET", path: "/v2/projects/{project_id}/user_assignments/{user_assignment_id}", page: "user-assignments", summary: "Retrieve a user assignment", support: "differences", response: { kind: "object", object: "user_assignment" }, handler: "getUserAssignment" }),
  r({ method: "POST", path: "/v2/projects/{project_id}/user_assignments", page: "user-assignments", summary: "Assign a person to a project", support: "differences", scope: "projects:write", notes: ["is_project_manager needs an owner or admin token, as in the app. hourly_rate is the person's rate on the project when use_default_rates is false. budget is ignored."], body: [
    { name: "user_id", type: "integer", required: true, text: "The person." },
    { name: "is_project_manager", type: "boolean", text: "true makes them a manager of the project." },
    { name: "use_default_rates", type: "boolean", text: "false to use hourly_rate on this project." },
    { name: "hourly_rate", type: "number", text: "Their billable rate on this project, in dollars." },
  ], response: { kind: "object", object: "user_assignment" }, handler: "createUserAssignment" }),
  r({ method: "PATCH", path: "/v2/projects/{project_id}/user_assignments/{user_assignment_id}", page: "user-assignments", summary: "Update a user assignment", support: "differences", scope: "projects:write", notes: ["is_active and budget are ignored: remove the assignment to take the person off the project."], body: [
    { name: "is_project_manager", type: "boolean", text: "true makes them a manager of the project." },
    { name: "use_default_rates", type: "boolean", text: "true removes their own rate on the project." },
    { name: "hourly_rate", type: "number", text: "Their billable rate on this project." },
  ], response: { kind: "object", object: "user_assignment" }, handler: "updateUserAssignment" }),
  r({ method: "DELETE", path: "/v2/projects/{project_id}/user_assignments/{user_assignment_id}", page: "user-assignments", summary: "Remove a user assignment", support: "differences", scope: "projects:write", notes: ["Allowed when the person has time on the project; their entries stay. A person on the project through a team stays on it."], response: { kind: "empty" }, handler: "deleteUserAssignment" }),

  // Task assignments
  r({ method: "GET", path: "/v2/task_assignments", page: "task-assignments", summary: "List task assignments", support: "differences", notes: ["budget and hourly_rate are null: a task rate applies to projects billed by task, which the time tracker does not have. A member is refused (403)."], query: [IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "task_assignments", object: "task_assignment" }, handler: "listTaskAssignments" }),
  r({ method: "GET", path: "/v2/projects/{project_id}/task_assignments", page: "task-assignments", summary: "List a project's task assignments", support: "differences", query: [IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "task_assignments", object: "task_assignment" }, handler: "listProjectTaskAssignments" }),
  r({ method: "GET", path: "/v2/projects/{project_id}/task_assignments/{task_assignment_id}", page: "task-assignments", summary: "Retrieve a task assignment", support: "differences", response: { kind: "object", object: "task_assignment" }, handler: "getTaskAssignment" }),
  r({ method: "POST", path: "/v2/projects/{project_id}/task_assignments", page: "task-assignments", summary: "Add a task to a project", support: "differences", scope: "projects:write", notes: ["hourly_rate and budget are ignored: rates are set on people and projects."], body: [
    { name: "task_id", type: "integer", required: true, text: "The task." },
    { name: "billable", type: "boolean", text: "Whether time on the task is billable on this project. Default: the task's default." },
  ], response: { kind: "object", object: "task_assignment" }, handler: "createTaskAssignment" }),
  r({ method: "PATCH", path: "/v2/projects/{project_id}/task_assignments/{task_assignment_id}", page: "task-assignments", summary: "Update a task assignment", support: "differences", scope: "projects:write", notes: ["Changes billable. is_active, hourly_rate and budget are ignored."], body: [{ name: "billable", type: "boolean", text: "Whether time on the task is billable on this project." }], response: { kind: "object", object: "task_assignment" }, handler: "updateTaskAssignment" }),
  r({ method: "DELETE", path: "/v2/projects/{project_id}/task_assignments/{task_assignment_id}", page: "task-assignments", summary: "Remove a task from a project", support: "differences", scope: "projects:write", notes: ["Refused (422) while the project has entries on the task, as in Harvest."], response: { kind: "empty" }, handler: "deleteTaskAssignment" }),

  // Tasks
  r({ method: "GET", path: "/v2/tasks", page: "tasks", summary: "List tasks", support: "differences", notes: ["default_hourly_rate is 0. A member is refused (403)."], query: [IS_ACTIVE, UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "tasks", object: "task" }, handler: "listTasks" }),
  r({ method: "GET", path: "/v2/tasks/{task_id}", page: "tasks", summary: "Retrieve a task", support: "differences", response: { kind: "object", object: "task" }, handler: "getTask" }),
  r({ method: "POST", path: "/v2/tasks", page: "tasks", summary: "Create a task", support: "differences", scope: "projects:write", notes: ["default_hourly_rate is ignored."], body: [
    { name: "name", type: "string", required: true, text: "The task's name." },
    { name: "billable_by_default", type: "boolean", text: "Default true." },
    { name: "is_default", type: "boolean", text: "true adds it to new projects." },
    { name: "is_active", type: "boolean", text: "false creates it archived." },
  ], response: { kind: "object", object: "task" }, handler: "createTask" }),
  r({ method: "PATCH", path: "/v2/tasks/{task_id}", page: "tasks", summary: "Update a task", support: "differences", scope: "projects:write", body: [
    { name: "name", type: "string", text: "The task's name." },
    { name: "billable_by_default", type: "boolean", text: "Whether new project time on it is billable." },
    { name: "is_default", type: "boolean", text: "true adds it to new projects." },
    { name: "is_active", type: "boolean", text: "false archives it; true restores it." },
  ], response: { kind: "object", object: "task" }, handler: "updateTask" }),
  r({ method: "DELETE", path: "/v2/tasks/{task_id}", page: "tasks", summary: "Delete a task", support: "not_supported", scope: "projects:write", notes: ["Archive with is_active false. Deleting tasks is not offered by the app."], response: { kind: "empty" }, handler: "unsupportedWrite" }),

  // Roles (teams)
  r({ method: "GET", path: "/v2/roles", page: "roles", summary: "List roles", support: "differences", notes: ["Roles are the app's teams. A member is refused (403)."], query: [UPDATED_SINCE, ...PAGE], response: { kind: "list", key: "roles", object: "role" }, handler: "listRoles" }),
  r({ method: "GET", path: "/v2/roles/{role_id}", page: "roles", summary: "Retrieve a role", support: "differences", response: { kind: "object", object: "role" }, handler: "getRole" }),
  r({ method: "POST", path: "/v2/roles", page: "roles", summary: "Create a role", support: "differences", scope: "people:write", notes: ["Creates a team. A team gives its people access to the team's projects."], body: [
    { name: "name", type: "string", required: true, text: "The team's name, up to 60 characters." },
    { name: "user_ids", type: "integer[]", text: "Its people." },
  ], response: { kind: "object", object: "role" }, handler: "createRole" }),
  r({ method: "PATCH", path: "/v2/roles/{role_id}", page: "roles", summary: "Update a role", support: "differences", scope: "people:write", body: [
    { name: "name", type: "string", text: "The team's name." },
    { name: "user_ids", type: "integer[]", text: "Its people; replaces the list." },
  ], response: { kind: "object", object: "role" }, handler: "updateRole" }),
  r({ method: "DELETE", path: "/v2/roles/{role_id}", page: "roles", summary: "Delete a role", support: "differences", scope: "people:write", notes: ["Archives the team, which removes the access it gave. The team's history stays."], response: { kind: "empty" }, handler: "deleteRole" }),

  // Time entries
  r({ method: "GET", path: "/v2/time_entries", page: "time-entries", summary: "List time entries", support: "differences", notes: ["A member reads their own entries, a manager also the entries on projects they manage, an owner or admin the whole workspace's entries.", "A running timer is listed as an entry with is_running true.", "is_billed, invoice and approval_status hold their empty values: nothing is invoiced or approved here. is_locked is true in a closed month."], query: [...ENTRY_FILTERS, ...PAGE], response: { kind: "list", key: "time_entries", object: "time_entry" }, handler: "listTimeEntries" }),
  r({ method: "GET", path: "/v2/time_entries/{time_entry_id}", page: "time-entries", summary: "Retrieve a time entry", support: "differences", response: { kind: "object", object: "time_entry" }, handler: "getTimeEntry" }),
  r({ method: "POST", path: "/v2/time_entries", page: "time-entries", summary: "Create a time entry", support: "differences", notes: ["Both forms are accepted: hours (duration), or started_time and ended_time. Without hours and without ended_time, a timer starts, for the token's own person only.", "An entry is at most 24 hours and at least one minute. Closed months, archived projects, the project's task list and the workspace's notes rule apply as in the app."], body: [
    ...ENTRY_BODY_COMMON,
    { name: "hours", type: "number", text: "Duration form: hours, such as 1.5. Leave out to start a timer." },
    { name: "started_time", type: "time", text: "Start and end form: the start, such as 9:00am, in the workspace time zone." },
    { name: "ended_time", type: "time", text: "Start and end form: the end. Leave out to start a timer." },
  ], response: { kind: "object", object: "time_entry" }, handler: "createTimeEntry" }),
  r({ method: "PATCH", path: "/v2/time_entries/{time_entry_id}", page: "time-entries", summary: "Update a time entry", support: "differences", notes: ["A running timer takes project_id, task_id, notes and external_reference; stop it to change its time."], body: [
    { name: "project_id", type: "integer", text: "The project." },
    { name: "task_id", type: "integer", text: "The task." },
    { name: "spent_date", type: "date", text: "The date." },
    { name: "started_time", type: "time", text: "The start." },
    { name: "ended_time", type: "time", text: "The end." },
    { name: "hours", type: "number", text: "The hours. Clears the start and end times when they no longer match." },
    { name: "notes", type: "string", text: "The note." },
    { name: "external_reference", type: "object", text: "An Asana task, as on create." },
  ], response: { kind: "object", object: "time_entry" }, handler: "updateTimeEntry" }),
  r({ method: "DELETE", path: "/v2/time_entries/{time_entry_id}/external_reference", page: "time-entries", summary: "Remove the external reference", support: "differences", notes: ["Removes the Asana task from the entry."], response: { kind: "empty" }, handler: "deleteExternalReference" }),
  r({ method: "DELETE", path: "/v2/time_entries/{time_entry_id}", page: "time-entries", summary: "Delete a time entry", support: "differences", notes: ["Refused in a closed month for each role. Deleting a running timer discards it."], response: { kind: "empty" }, handler: "deleteTimeEntry" }),
  r({ method: "PATCH", path: "/v2/time_entries/{time_entry_id}/restart", page: "time-entries", summary: "Restart a time entry", support: "differences", notes: ["Starts a new timer with the entry's project, task, note and Asana task, for the token's own person. The stopped entry stays as it is; the response is the running timer, with its own id, and stopping it writes a new entry."], response: { kind: "object", object: "time_entry" }, handler: "restartTimeEntry" }),
  r({ method: "PATCH", path: "/v2/time_entries/{time_entry_id}/stop", page: "time-entries", summary: "Stop a running time entry", support: "supported", notes: ["The entry the stop writes keeps the timer's id."], response: { kind: "object", object: "time_entry" }, handler: "stopTimeEntry" }),

  // Reports
  r({ method: "GET", path: "/v2/reports/time/clients", page: "reports", summary: "Time report by client", support: "differences", report: true, notes: ["include_fixed_fee is accepted and has no effect. Amounts need rates:read and an owner, admin or managing manager."], query: [...REPORT_QUERY, { name: "include_fixed_fee", type: "boolean", text: "Accepted; no effect." }], response: { kind: "list", key: "results", object: "report_time_client" }, handler: "reportTimeClients" }),
  r({ method: "GET", path: "/v2/reports/time/projects", page: "reports", summary: "Time report by project", support: "differences", report: true, notes: ["scheduled_hours is not included: the time tracker has no forecast schedule."], query: [...REPORT_QUERY, { name: "include_fixed_fee", type: "boolean", text: "Accepted; no effect." }, { name: "include_forecast", type: "boolean", text: "Accepted; no effect." }], response: { kind: "list", key: "results", object: "report_time_project" }, handler: "reportTimeProjects" }),
  r({ method: "GET", path: "/v2/reports/time/tasks", page: "reports", summary: "Time report by task", support: "differences", report: true, query: [...REPORT_QUERY, { name: "include_fixed_fee", type: "boolean", text: "Accepted; no effect." }], response: { kind: "list", key: "results", object: "report_time_task" }, handler: "reportTimeTasks" }),
  r({ method: "GET", path: "/v2/reports/time/team", page: "reports", summary: "Time report by person", support: "differences", report: true, query: [...REPORT_QUERY, { name: "include_fixed_fee", type: "boolean", text: "Accepted; no effect." }, { name: "include_forecast", type: "boolean", text: "Accepted; no effect." }], response: { kind: "list", key: "results", object: "report_time_team" }, handler: "reportTimeTeam" }),
  r({ method: "GET", path: "/v2/reports/uninvoiced", page: "reports", summary: "Uninvoiced report", support: "differences", report: true, notes: ["The time entries this API reports are not invoiced, so uninvoiced hours are the billable hours, the amount is the billable amount and invoiced_amount is 0. uninvoiced_expenses is 0."], query: [...REPORT_QUERY, { name: "include_fixed_fee", type: "boolean", text: "Accepted; no effect." }], response: { kind: "list", key: "results", object: "report_uninvoiced" }, handler: "reportUninvoiced" }),
  r({ method: "GET", path: "/v2/reports/project_budget", page: "reports", summary: "Project budget report", support: "differences", report: true, notes: ["Budgets are in hours. A retainer's budget is its monthly hours and its spent hours are this month's."], query: [...PAGE, IS_ACTIVE], response: { kind: "list", key: "results", object: "report_project_budget" }, handler: "reportProjectBudget" }),
  r({ method: "GET", path: "/v2/reports/expenses/clients", page: "reports", summary: "Expense report by client", support: "not_supported", report: true, notes: [NO_EXPENSES], query: REPORT_QUERY, response: { kind: "list", key: "results", object: "report_time_client" }, handler: "emptyReport" }),
  r({ method: "GET", path: "/v2/reports/expenses/projects", page: "reports", summary: "Expense report by project", support: "not_supported", report: true, notes: [NO_EXPENSES], query: REPORT_QUERY, response: { kind: "list", key: "results", object: "report_time_project" }, handler: "emptyReport" }),
  r({ method: "GET", path: "/v2/reports/expenses/categories", page: "reports", summary: "Expense report by category", support: "not_supported", report: true, notes: [NO_EXPENSES], query: REPORT_QUERY, response: { kind: "list", key: "results", object: "report_time_task" }, handler: "emptyReport" }),
  r({ method: "GET", path: "/v2/reports/expenses/team", page: "reports", summary: "Expense report by person", support: "not_supported", report: true, notes: [NO_EXPENSES], query: REPORT_QUERY, response: { kind: "list", key: "results", object: "report_time_team" }, handler: "emptyReport" }),

  // Invoices
  ...absent("/v2/invoices", "not-available", "invoices", "invoice_ref", NO_INVOICES, { idName: "invoice_id", listQuery: [{ name: "client_id", type: "integer", text: "Client." }, { name: "project_id", type: "integer", text: "Project." }, UPDATED_SINCE, { name: "from", type: "date", text: "From." }, { name: "to", type: "date", text: "To." }, { name: "state", type: "string", text: "State." }] }),
  r({ method: "POST", path: "/v2/invoices/{invoice_id}/send_e_invoice", page: "not-available", summary: "Send an e-invoice", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "GET", path: "/v2/invoices/{invoice_id}/e_invoice_status", page: "not-available", summary: "E-invoice status", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "GET", path: "/v2/invoices/{invoice_id}/e_invoice_document", page: "not-available", summary: "E-invoice document", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "GET", path: "/v2/invoices/{invoice_id}/messages", page: "not-available", summary: "List invoice messages", support: "not_supported", notes: [NO_INVOICES + " Each invoice is not found, so its messages are too."], query: PAGE, response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "POST", path: "/v2/invoices/{invoice_id}/messages", page: "not-available", summary: "Create an invoice message", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "GET", path: "/v2/invoices/{invoice_id}/messages/new", page: "not-available", summary: "New invoice message text", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "DELETE", path: "/v2/invoices/{invoice_id}/messages/{message_id}", page: "not-available", summary: "Delete an invoice message", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "GET", path: "/v2/invoices/{invoice_id}/payments", page: "not-available", summary: "List invoice payments", support: "not_supported", notes: [NO_INVOICES], query: PAGE, response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "POST", path: "/v2/invoices/{invoice_id}/payments", page: "not-available", summary: "Create an invoice payment", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "DELETE", path: "/v2/invoices/{invoice_id}/payments/{payment_id}", page: "not-available", summary: "Delete an invoice payment", support: "not_supported", notes: [NO_INVOICES], response: { kind: "empty" }, handler: "notFound" }),
  ...absent("/v2/invoice_item_categories", "not-available", "invoice_item_categories", "invoice_ref", NO_INVOICES, { idName: "invoice_item_category_id", listQuery: [UPDATED_SINCE] }),

  // Estimates
  ...absent("/v2/estimates", "not-available", "estimates", "invoice_ref", NO_ESTIMATES, { idName: "estimate_id", listQuery: [{ name: "client_id", type: "integer", text: "Client." }, UPDATED_SINCE, { name: "from", type: "date", text: "From." }, { name: "to", type: "date", text: "To." }, { name: "state", type: "string", text: "State." }] }),
  r({ method: "GET", path: "/v2/estimates/{estimate_id}/messages", page: "not-available", summary: "List estimate messages", support: "not_supported", notes: [NO_ESTIMATES], query: PAGE, response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "POST", path: "/v2/estimates/{estimate_id}/messages", page: "not-available", summary: "Create an estimate message", support: "not_supported", notes: [NO_ESTIMATES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "DELETE", path: "/v2/estimates/{estimate_id}/messages/{message_id}", page: "not-available", summary: "Delete an estimate message", support: "not_supported", notes: [NO_ESTIMATES], response: { kind: "empty" }, handler: "notFound" }),
  ...absent("/v2/estimate_item_categories", "not-available", "estimate_item_categories", "invoice_ref", NO_ESTIMATES, { idName: "estimate_item_category_id", listQuery: [UPDATED_SINCE] }),

  // Expenses
  ...absent("/v2/expenses", "not-available", "expenses", "invoice_ref", NO_EXPENSES, { idName: "expense_id", listQuery: [{ name: "user_id", type: "integer", text: "Person." }, { name: "client_id", type: "integer", text: "Client." }, { name: "project_id", type: "integer", text: "Project." }, { name: "is_billed", type: "boolean", text: "Billed." }, UPDATED_SINCE, { name: "from", type: "date", text: "From." }, { name: "to", type: "date", text: "To." }] }),
  r({ method: "POST", path: "/v2/expenses/{expense_id}/approve", page: "not-available", summary: "Approve an expense", support: "not_supported", notes: [NO_EXPENSES], response: { kind: "empty" }, handler: "notFound" }),
  r({ method: "POST", path: "/v2/expenses/{expense_id}/withdraw", page: "not-available", summary: "Withdraw an expense approval", support: "not_supported", notes: [NO_EXPENSES], response: { kind: "empty" }, handler: "notFound" }),
  ...absent("/v2/expense_categories", "not-available", "expense_categories", "invoice_ref", NO_EXPENSES, { idName: "expense_category_id", listQuery: [IS_ACTIVE, UPDATED_SINCE] }),
];

/** Scopes by write handler, overriding the default time:write of r(). */
const WRITE_SCOPES: Record<string, Scope> = {};
for (const route of ROUTES) if (route.method !== "GET" && route.handler !== "unsupportedWrite" && route.handler !== "notFound" && route.handler !== "forbiddenCost") WRITE_SCOPES[route.handler] = route.scope;

export type Match = { route: Route; params: Record<string, string> };

const compiled = ROUTES.map((route) => {
  const names: string[] = [];
  const pattern = route.path.replace(/\{([a-z_]+)\}/g, (_m, name: string) => {
    names.push(name);
    return "(\\d{1,15})";
  });
  return { route, names, re: new RegExp(`^${pattern}/?$`) };
});

/**
 * The route for a method and a path under /api (such as "/v2/users/me"). Literal segments win over
 * integer ones, so /v2/users/me is never read as a user id. Returns the routes of the path with
 * other methods when the method does not match, for a 405.
 */
export function matchRoute(method: string, path: string): { match: Match | null; allowed: string[] } {
  const hits = compiled.filter((c) => c.re.test(path));
  const allowed = [...new Set(hits.map((h) => h.route.method))];
  const literal = (c: (typeof compiled)[number]) => c.names.length;
  const sorted = hits.filter((h) => h.route.method === method).sort((a, b) => literal(a) - literal(b));
  const hit = sorted[0];
  if (!hit) return { match: null, allowed };
  const values = hit.re.exec(path)!.slice(1);
  return { match: { route: hit.route, params: Object.fromEntries(hit.names.map((n, i) => [n, values[i]])) }, allowed };
}

export function supportCounts(): Record<Support, number> {
  const out: Record<Support, number> = { supported: 0, differences: 0, not_supported: 0 };
  for (const route of ROUTES) out[route.support] += 1;
  return out;
}

export { WRITE_SCOPES };
