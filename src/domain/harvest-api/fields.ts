// The objects of the Harvest-compatible API (/api/v2) and their fields, in the order and with the
// JSON types a Harvest API v2 client expects. One source for three readers: the response
// serializers' contract tests (tests check each response has exactly these fields and types), the
// OpenAPI document (openapi.ts) and the docs pages under /docs/api.
//
// `note` says where this app's value comes from when it is not a direct copy, or that the field
// always holds its empty value because this app has no such data. Notes are plain sentences for
// the docs pages.

export type FieldType =
  | "integer"
  | "number"
  | "string"
  | "boolean"
  | "date"
  | "datetime"
  | "time"
  | "string[]"
  | "integer[]"
  | { object: ObjectName }
  | { array: ObjectName };

export type Field = {
  name: string;
  type: FieldType;
  nullable?: boolean;
  /** What the field holds, in one plain sentence. */
  text: string;
  /** How this app fills it, when that differs from a plain copy. */
  note?: string;
};

export type ObjectName =
  | "company"
  | "user"
  | "user_ref"
  | "billable_rate"
  | "cost_rate"
  | "project_assignment"
  | "project_assignment_task"
  | "teammate"
  | "client"
  | "client_ref"
  | "client_ref_currency"
  | "contact"
  | "project"
  | "project_ref"
  | "project_ref_billable"
  | "project_tag"
  | "task"
  | "task_ref"
  | "user_assignment"
  | "user_assignment_embedded"
  | "task_assignment"
  | "task_assignment_embedded"
  | "role"
  | "time_entry"
  | "external_reference"
  | "invoice_ref"
  | "report_time_client"
  | "report_time_project"
  | "report_time_task"
  | "report_time_team"
  | "report_uninvoiced"
  | "report_project_budget";

const id = (what: string): Field => ({ name: "id", type: "integer", text: `The ${what}'s id.` });
const created: Field = { name: "created_at", type: "datetime", text: "When the record was created." };
const updated: Field = { name: "updated_at", type: "datetime", text: "When the record was last changed." };
const NO_DATA = "The time tracker has no such data, so this is the empty value.";
const RATE_RULE = "Null unless the token has rates:read and its person is an owner, an admin or a manager of the project.";

export const OBJECTS: Record<ObjectName, Field[]> = {
  company: [
    { name: "base_uri", type: "string", text: "The address of the time tracker." },
    { name: "full_domain", type: "string", text: "The host name of the time tracker." },
    { name: "name", type: "string", text: "The workspace name." },
    { name: "is_active", type: "boolean", text: "True while the workspace is not scheduled for deletion." },
    { name: "week_start_day", type: "string", text: "Sunday or Monday, from the workspace settings." },
    { name: "wants_timestamp_timers", type: "boolean", text: "False: entries are tracked by duration, with optional start and end times.", note: "Both create forms are accepted whatever this says." },
    { name: "time_format", type: "string", text: "decimal." },
    { name: "date_format", type: "string", text: "%Y-%m-%d." },
    { name: "plan_type", type: "string", text: "An empty string.", note: NO_DATA },
    { name: "clock", type: "string", text: "12h. Started and ended times are written like 9:30am." },
    { name: "currency_code_display", type: "string", text: "iso_code_none." },
    { name: "currency_symbol_display", type: "string", text: "symbol_before." },
    { name: "decimal_symbol", type: "string", text: "A period." },
    { name: "thousands_separator", type: "string", text: "A comma." },
    { name: "color_scheme", type: "string", text: "An empty string.", note: NO_DATA },
    { name: "weekly_capacity", type: "integer", text: "144000 (40 hours), the capacity a new person gets. Capacity is set per person; see weekly_capacity on users." },
    { name: "expense_feature", type: "boolean", text: "False: the time tracker has no expenses." },
    { name: "invoice_feature", type: "boolean", text: "False: the time tracker has no invoices." },
    { name: "estimate_feature", type: "boolean", text: "False: the time tracker has no estimates." },
    { name: "approval_feature", type: "boolean", text: "False: the time tracker has no timesheet approval. Closed months lock entries instead." },
    { name: "team_feature", type: "boolean", text: "True: teams are listed as roles." },
    { name: "currency", type: "string", text: "USD." },
    { name: "day_entry_notes_required", type: "datetime", nullable: true, text: "Null.", note: "Harvest gives the time notes became required. The workspace's notes rule is in the app and has no such time." },
    { name: "e_invoicing_status", type: "string", nullable: true, text: "Null.", note: NO_DATA },
    { name: "saml_sign_in_required", type: "boolean", text: "False.", note: NO_DATA },
  ],
  user: [
    id("person"),
    { name: "first_name", type: "string", text: "The first word of the person's name." },
    { name: "last_name", type: "string", text: "The rest of the person's name." },
    { name: "employee_id", type: "string", nullable: true, text: "Null.", note: NO_DATA },
    { name: "email", type: "string", nullable: true, text: "The person's email.", note: "Null for other people unless the token's person is an owner or admin and the token has people:read." },
    { name: "telephone", type: "string", text: "An empty string.", note: NO_DATA },
    { name: "timezone", type: "string", text: "The workspace time zone, as a Rails time zone name such as Central Time (US & Canada), as Harvest writes it.", note: "A zone with no Rails name is written as its IANA name, such as America/Boise." },
    { name: "has_access_to_all_future_projects", type: "boolean", text: "False.", note: NO_DATA },
    { name: "is_contractor", type: "boolean", text: "False.", note: NO_DATA },
    { name: "is_active", type: "boolean", text: "False when the person is archived." },
    { name: "weekly_capacity", type: "integer", text: "The person's weekly capacity in seconds." },
    { name: "default_hourly_rate", type: "number", nullable: true, text: "The person's billable rate in effect today.", note: "Null unless the token has rates:read and its person is an owner, an admin or a manager." },
    { name: "cost_rate", type: "number", nullable: true, text: "Null.", note: "This API does not return cost, for any role or scope." },
    { name: "roles", type: "string[]", text: "The names of the person's teams." },
    { name: "access_roles", type: "string[]", text: "administrator for an owner or admin, manager for a manager, member for a member." },
    { name: "permissions_profile", type: "string", text: "Owner, Administrator, Manager or Member." },
    { name: "permissions_claims", type: "string[]", text: "What the role can do, in Harvest's resource:action:scope form, such as timers:write:own.", note: "Lists only records this API has: no invoices, estimates, expenses or cost." },
    { name: "can_create_projects", type: "boolean", text: "True for an owner, admin or manager." },
    { name: "calendar_integration_enabled", type: "boolean", text: "False.", note: NO_DATA },
    { name: "calendar_integration_source", type: "string", nullable: true, text: "Null.", note: NO_DATA },
    { name: "avatar_url", type: "string", text: "The person's profile photo address, or an empty string." },
    created,
    updated,
  ],
  user_ref: [id("person"), { name: "name", type: "string", text: "The person's name." }],
  billable_rate: [
    id("rate"),
    { name: "amount", type: "number", text: "The hourly rate in dollars." },
    { name: "start_date", type: "date", nullable: true, text: "The first day the rate applies." },
    { name: "end_date", type: "date", nullable: true, text: "The last day the rate applies, or null for the current rate." },
    created,
    updated,
  ],
  cost_rate: [
    id("rate"),
    { name: "amount", type: "number", text: "Not returned: cost rate lists are empty." },
    { name: "start_date", type: "date", nullable: true, text: "Not returned." },
    { name: "end_date", type: "date", nullable: true, text: "Not returned." },
    created,
    updated,
  ],
  project_assignment: [
    id("assignment"),
    { name: "is_active", type: "boolean", text: "False when the project or the person is archived." },
    { name: "is_project_manager", type: "boolean", text: "True when the person manages the project." },
    { name: "use_default_rates", type: "boolean", text: "False when the person has their own rate on the project." },
    { name: "hourly_rate", type: "number", nullable: true, text: "The person's billable rate on the project.", note: RATE_RULE },
    { name: "budget", type: "number", nullable: true, text: "Null.", note: NO_DATA },
    created,
    updated,
    { name: "project", type: { object: "project_ref_billable" }, text: "The project." },
    { name: "client", type: { object: "client_ref_currency" }, text: "The project's client." },
    { name: "task_assignments", type: { array: "project_assignment_task" }, text: "The project's tasks, by task name." },
  ],
  project_assignment_task: [
    id("task assignment"),
    { name: "billable", type: "boolean", text: "Whether time on the task is billable on this project." },
    { name: "is_active", type: "boolean", text: "False when the task is archived." },
    created,
    updated,
    { name: "hourly_rate", type: "number", nullable: true, text: "Null: a task rate applies to projects billed by task, which the time tracker does not have. The rate is on the project and the person.", note: NO_DATA },
    { name: "budget", type: "number", nullable: true, text: "Null.", note: NO_DATA },
    { name: "task", type: { object: "task_ref" }, text: "The task." },
  ],
  teammate: [
    id("person"),
    { name: "first_name", type: "string", text: "First name." },
    { name: "last_name", type: "string", text: "Last name." },
    { name: "email", type: "string", text: "Email." },
  ],
  client: [
    id("client"),
    { name: "name", type: "string", text: "The client's name." },
    { name: "is_active", type: "boolean", text: "False when the client is archived." },
    { name: "address", type: "string", nullable: true, text: "Null.", note: NO_DATA },
    { name: "statement_key", type: "string", text: "An empty string.", note: NO_DATA },
    { name: "currency", type: "string", text: "USD." },
    created,
    updated,
  ],
  client_ref: [id("client"), { name: "name", type: "string", text: "The client's name." }],
  client_ref_currency: [
    id("client"),
    { name: "name", type: "string", text: "The client's name." },
    { name: "currency", type: "string", text: "USD." },
  ],
  contact: [
    id("contact"),
    { name: "client", type: { object: "client_ref" }, text: "The contact's client." },
    { name: "title", type: "string", text: "The contact's title, or an empty string." },
    { name: "first_name", type: "string", text: "The first word of the contact's name." },
    { name: "last_name", type: "string", text: "The rest of the contact's name." },
    { name: "email", type: "string", text: "The contact's email." },
    { name: "phone_office", type: "string", text: "The contact's phone number, or an empty string.", note: "The time tracker keeps one phone number per contact." },
    { name: "phone_mobile", type: "string", text: "An empty string.", note: "The time tracker keeps one phone number per contact, returned as phone_office." },
    { name: "fax", type: "string", text: "An empty string.", note: NO_DATA },
    { name: "invoice_recipient_status", type: "string", text: "none.", note: "Invoice recipients are chosen per client in the app, not on the contact." },
    created,
    updated,
  ],
  project: [
    id("project"),
    { name: "client", type: { object: "client_ref_currency" }, text: "The project's client." },
    { name: "name", type: "string", text: "The project's name." },
    { name: "code", type: "string", nullable: true, text: "Null.", note: NO_DATA },
    { name: "currency", type: "string", text: "USD." },
    { name: "is_active", type: "boolean", text: "False when the project is archived." },
    { name: "is_billable", type: "boolean", text: "True for retainer, fixed fee and hourly projects; false for internal and time off projects." },
    { name: "is_fixed_fee", type: "boolean", text: "True for a fixed fee project." },
    { name: "bill_by", type: "string", text: "Project when the project has a project rate, People otherwise, none for internal and time off projects." },
    { name: "hourly_rate", type: "number", nullable: true, text: "The project rate.", note: RATE_RULE },
    { name: "budget_by", type: "string", text: "project when the project has an hours budget (a retainer: its monthly hours), none otherwise." },
    { name: "budget_is_monthly", type: "boolean", text: "True for a retainer, whose budget is its monthly hours." },
    { name: "budget", type: "number", nullable: true, text: "The hours budget, or a retainer's monthly hours in effect today." },
    { name: "cost_budget", type: "number", nullable: true, text: "Null.", note: "This API does not return cost, for any role or scope." },
    { name: "cost_budget_include_expenses", type: "boolean", text: "False.", note: NO_DATA },
    { name: "notify_when_over_budget", type: "boolean", text: "True when the project has a budget: the time tracker notifies at 80 and 100 percent of it." },
    { name: "over_budget_notification_percentage", type: "number", text: "80: the time tracker notifies at 80 percent of a budget." },
    { name: "over_budget_notification_date", type: "date", nullable: true, text: "Null.", note: NO_DATA },
    { name: "show_budget_to_all", type: "boolean", text: "False.", note: NO_DATA },
    { name: "fee", type: "number", nullable: true, text: "A fixed fee project's total fee.", note: RATE_RULE },
    { name: "fee_schedule", type: "string", nullable: true, text: "single, or null when the token may not read fees." },
    { name: "milestones", type: "integer[]", nullable: true, text: "An empty list, or null when the token may not read fees.", note: NO_DATA },
    { name: "notes", type: "string", text: "An empty string.", note: NO_DATA },
    { name: "starts_on", type: "date", nullable: true, text: "The start date." },
    { name: "ends_on", type: "date", nullable: true, text: "The end date." },
    created,
    updated,
    { name: "tags", type: { array: "project_tag" }, text: "An empty list.", note: NO_DATA },
  ],
  project_ref: [
    id("project"),
    { name: "name", type: "string", text: "The project's name." },
    { name: "code", type: "string", nullable: true, text: "Null." },
  ],
  project_ref_billable: [
    id("project"),
    { name: "name", type: "string", text: "The project's name." },
    { name: "code", type: "string", nullable: true, text: "Null." },
    { name: "is_billable", type: "boolean", text: "True for retainer, fixed fee and hourly projects." },
  ],
  project_tag: [id("tag"), { name: "name", type: "string", text: "The tag's name." }],
  task: [
    id("task"),
    { name: "name", type: "string", text: "The task's name." },
    { name: "billable_by_default", type: "boolean", text: "Whether time on the task is billable when a project adds it." },
    { name: "default_hourly_rate", type: "number", nullable: true, text: "Null: rates are set on people and projects, not tasks.", note: NO_DATA },
    { name: "is_default", type: "boolean", text: "True when the task is on the standard list or is added to new projects." },
    { name: "is_active", type: "boolean", text: "False when the task is archived." },
    created,
    updated,
  ],
  task_ref: [id("task"), { name: "name", type: "string", text: "The task's name." }],
  user_assignment: [
    id("assignment"),
    { name: "project", type: { object: "project_ref" }, text: "The project." },
    { name: "user", type: { object: "user_ref" }, text: "The person." },
    { name: "is_active", type: "boolean", text: "False when the project or the person is archived." },
    { name: "is_project_manager", type: "boolean", text: "True when the person manages the project." },
    { name: "use_default_rates", type: "boolean", text: "False when the person has their own rate on the project." },
    { name: "hourly_rate", type: "number", nullable: true, text: "The person's billable rate on the project.", note: RATE_RULE },
    { name: "budget", type: "number", nullable: true, text: "Null.", note: NO_DATA },
    created,
    updated,
  ],
  user_assignment_embedded: [
    id("assignment"),
    { name: "is_project_manager", type: "boolean", text: "True when the person manages the project." },
    { name: "is_active", type: "boolean", text: "False when the person is archived." },
    { name: "use_default_rates", type: "boolean", text: "False when the person has their own rate on the project." },
    { name: "budget", type: "number", nullable: true, text: "Null.", note: NO_DATA },
    created,
    updated,
    { name: "hourly_rate", type: "number", nullable: true, text: "The person's billable rate on the project.", note: RATE_RULE },
  ],
  task_assignment: [
    id("task assignment"),
    { name: "project", type: { object: "project_ref" }, text: "The project." },
    { name: "task", type: { object: "task_ref" }, text: "The task." },
    { name: "is_active", type: "boolean", text: "False when the task or the project is archived." },
    { name: "billable", type: "boolean", text: "Whether time on the task is billable on this project." },
    { name: "hourly_rate", type: "number", nullable: true, text: "Null: a task rate applies to projects billed by task, which the time tracker does not have. The rate is on the project and the person.", note: NO_DATA },
    { name: "budget", type: "number", nullable: true, text: "Null.", note: NO_DATA },
    created,
    updated,
  ],
  task_assignment_embedded: [
    id("task assignment"),
    { name: "billable", type: "boolean", text: "Whether time on the task is billable on this project." },
    { name: "is_active", type: "boolean", text: "False when the task is archived." },
    created,
    updated,
    { name: "hourly_rate", type: "number", nullable: true, text: "Null: a task rate applies to projects billed by task, which the time tracker does not have. The rate is on the project and the person.", note: NO_DATA },
    { name: "budget", type: "number", nullable: true, text: "Null.", note: NO_DATA },
  ],
  role: [
    id("role"),
    { name: "name", type: "string", text: "The team's name." },
    { name: "user_ids", type: "integer[]", text: "The ids of the team's people." },
    created,
    updated,
  ],
  time_entry: [
    id("time entry"),
    { name: "spent_date", type: "date", text: "The date the time counts on." },
    { name: "user", type: { object: "user_ref" }, text: "The person." },
    { name: "user_assignment", type: { object: "user_assignment_embedded" }, text: "The person's assignment to the project.", note: "On a project open to everyone, a person who is not assigned to it gets an assignment with id 0." },
    { name: "client", type: { object: "client_ref_currency" }, text: "The project's client." },
    { name: "project", type: { object: "project_ref" }, text: "The project." },
    { name: "task", type: { object: "task_ref" }, text: "The task." },
    { name: "task_assignment", type: { object: "task_assignment_embedded" }, text: "The task on the project.", note: "Id 0 when the task is no longer on the project's task list." },
    { name: "external_reference", type: { object: "external_reference" }, nullable: true, text: "The Asana task attached to the entry, or null." },
    { name: "invoice", type: { object: "invoice_ref" }, nullable: true, text: "Null.", note: NO_DATA },
    { name: "hours", type: "number", text: "Hours, to two decimals. A running timer: the hours so far." },
    { name: "hours_without_timer", type: "number", text: "The same as hours for a stopped entry; 0 for a running timer." },
    { name: "rounded_hours", type: "number", text: "The same as hours: the time tracker does not round." },
    { name: "notes", type: "string", nullable: true, text: "The note." },
    { name: "is_locked", type: "boolean", text: "True when the entry's month is closed." },
    { name: "is_explicitly_locked", type: "boolean", text: "False: entries are locked by a closed month, not one by one.", note: NO_DATA },
    { name: "locked_reason", type: "string", nullable: true, text: "Why the entry is locked, or null." },
    { name: "is_closed", type: "boolean", text: "False.", note: NO_DATA },
    { name: "approval_status", type: "string", text: "unsubmitted.", note: NO_DATA },
    { name: "is_billed", type: "boolean", text: "False.", note: NO_DATA },
    { name: "timer_started_at", type: "datetime", nullable: true, text: "When the running timer started, or null." },
    { name: "started_time", type: "time", nullable: true, text: "The start time in the workspace time zone, like 9:30am, or null." },
    { name: "ended_time", type: "time", nullable: true, text: "The end time in the workspace time zone, or null." },
    { name: "is_running", type: "boolean", text: "True for a running timer." },
    { name: "billable", type: "boolean", text: "Whether the entry is billable." },
    { name: "budgeted", type: "boolean", text: "True when the project has an hours budget." },
    { name: "billable_rate", type: "number", nullable: true, text: "The billable rate that applied on the entry's date.", note: RATE_RULE },
    { name: "cost_rate", type: "number", nullable: true, text: "Null.", note: "This API does not return cost, for any role or scope." },
    created,
    updated,
  ],
  external_reference: [
    { name: "id", type: "string", text: "The Asana task id." },
    { name: "group_id", type: "string", nullable: true, text: "Null." },
    { name: "account_id", type: "string", nullable: true, text: "Null." },
    { name: "permalink", type: "string", text: "The Asana task's address." },
    { name: "service", type: "string", text: "app.asana.com." },
    { name: "service_icon_url", type: "string", nullable: true, text: "Null." },
  ],
  invoice_ref: [id("invoice"), { name: "number", type: "string", text: "The invoice number." }],
  report_time_client: [
    { name: "client_id", type: "integer", text: "The client's id." },
    { name: "client_name", type: "string", text: "The client's name." },
    { name: "total_hours", type: "number", text: "Hours in the range." },
    { name: "billable_hours", type: "number", text: "Billable hours in the range." },
    { name: "currency", type: "string", nullable: true, text: "USD, or null when the token may not read billable amounts." },
    { name: "billable_amount", type: "number", nullable: true, text: "Billable hours times the rates that applied.", note: RATE_RULE },
  ],
  report_time_project: [
    { name: "project_id", type: "integer", text: "The project's id." },
    { name: "project_name", type: "string", text: "The project's name." },
    { name: "client_id", type: "integer", text: "The client's id." },
    { name: "client_name", type: "string", text: "The client's name." },
    { name: "total_hours", type: "number", text: "Hours in the range." },
    { name: "billable_hours", type: "number", text: "Billable hours in the range." },
    { name: "currency", type: "string", nullable: true, text: "USD, or null when the token may not read billable amounts." },
    { name: "billable_amount", type: "number", nullable: true, text: "Billable hours times the rates that applied.", note: RATE_RULE },
  ],
  report_time_task: [
    { name: "task_id", type: "integer", text: "The task's id." },
    { name: "task_name", type: "string", text: "The task's name." },
    { name: "total_hours", type: "number", text: "Hours in the range." },
    { name: "billable_hours", type: "number", text: "Billable hours in the range." },
    { name: "currency", type: "string", nullable: true, text: "USD, or null when the token may not read billable amounts." },
    { name: "billable_amount", type: "number", nullable: true, text: "Billable hours times the rates that applied.", note: RATE_RULE },
  ],
  report_time_team: [
    { name: "user_id", type: "integer", text: "The person's id." },
    { name: "user_name", type: "string", text: "The person's name." },
    { name: "is_contractor", type: "boolean", text: "False.", note: NO_DATA },
    { name: "total_hours", type: "number", text: "Hours in the range." },
    { name: "billable_hours", type: "number", text: "Billable hours in the range." },
    { name: "currency", type: "string", nullable: true, text: "USD, or null when the token may not read billable amounts." },
    { name: "billable_amount", type: "number", nullable: true, text: "Billable hours times the rates that applied.", note: RATE_RULE },
    { name: "weekly_capacity", type: "integer", text: "The person's weekly capacity in seconds." },
    { name: "avatar_url", type: "string", text: "The person's profile photo address, or an empty string." },
  ],
  report_uninvoiced: [
    { name: "client_id", type: "integer", text: "The client's id." },
    { name: "client_name", type: "string", text: "The client's name." },
    { name: "project_id", type: "integer", text: "The project's id." },
    { name: "project_name", type: "string", text: "The project's name." },
    { name: "currency", type: "string", text: "USD." },
    { name: "total_hours", type: "number", text: "Hours in the range." },
    { name: "uninvoiced_hours", type: "number", text: "Billable hours in the range: the time tracker has no invoices, so no hours are invoiced." },
    { name: "uninvoiced_expenses", type: "number", text: "0.", note: NO_DATA },
    { name: "uninvoiced_amount", type: "number", nullable: true, text: "The billable amount in the range.", note: RATE_RULE },
    { name: "invoiced_amount", type: "number", nullable: true, text: "0: the entries this API reports are not invoiced. Null when the amount is hidden.", note: RATE_RULE },
  ],
  report_project_budget: [
    { name: "client_id", type: "integer", text: "The client's id." },
    { name: "client_name", type: "string", text: "The client's name." },
    { name: "project_id", type: "integer", text: "The project's id." },
    { name: "project_name", type: "string", text: "The project's name." },
    { name: "budget_is_monthly", type: "boolean", text: "True for a retainer." },
    { name: "budget_by", type: "string", text: "project." },
    { name: "is_active", type: "boolean", text: "False when the project is archived." },
    { name: "budget", type: "number", text: "The hours budget, or a retainer's monthly hours." },
    { name: "budget_spent", type: "number", text: "Hours logged to date; a retainer: this month." },
    { name: "budget_remaining", type: "number", text: "The budget less the hours spent." },
    { name: "currency", type: "string", text: "USD." },
  ],
};
