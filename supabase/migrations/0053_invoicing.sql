-- Invoices, estimates and expenses.
--
-- Tables (each with workspace_id, row-level security, same-workspace references, the
-- workspace-move guard and the read-only trigger of a workspace scheduled for deletion):
--   workspace_billing_settings  numbering, currency, payment term, taxes, notes, payment
--                               instructions, the document header, email templates, the
--                               manager switch and the daily send limit; one row per workspace
--   client_contacts             a client's billing contacts: name, email, title, phone
--   item_categories             the kinds a line can have (Service, Product, Expense and the
--                               workspace's own), for invoices, estimates or both
--   invoices, invoice_line_items, invoice_time_entries (an entry placed on a line),
--   invoice_payments            payments recorded by hand; nothing is collected
--   estimates, estimate_line_items
--   document_messages           each email sent for an invoice or an estimate
--   document_events             the timeline of an invoice or an estimate
--   recurring_invoices          a schedule that makes an invoice on its next date
--   expense_categories, expenses
--
-- Money is integer cents. A line's amount is round(quantity x unit price) in cents, half away
-- from zero; an invoice's discount, taxes and total are recomputed by trigger from its lines
-- (app.recompute_invoice), with the same rule as src/domain/invoices/totals.ts:
--   discount = round(subtotal x discount%)
--   tax      = round(taxed lines x (1 - discount%) x tax%)
--   tax2     = round(taxed2 lines x (1 - discount%) x tax2%
--                    + [compound] lines taxed by both x (1 - discount%) x tax% x tax2%)
--   total    = subtotal - discount + tax + tax2;  due = total - payments
--
-- Revenue (one rule, src/domain/reports/revenue.ts projectMonthFee and app.project_month_fee):
-- a project month's fee is the invoiced amount when a sent invoice (open, paid or written off)
-- has lines for that project and month; else a typed billed amount (project_billings); else a
-- retainer's standing fee or an hourly project's hours at rate. project_billings now keeps the
-- typed amount in typed_cents and the invoiced amount in invoiced_cents, and amount_cents is
-- coalesce(invoiced_cents, typed_cents), kept by trigger, so every existing reader of
-- amount_cents follows the rule. Rows that existed before this migration get
-- typed_cents = amount_cents: no figure changes in a workspace without invoices.
--
-- Roles: owners and admins create, edit, send and delete invoices and estimates and record
-- payments. A manager reads the invoices and estimates of projects they manage only when
-- workspace_billing_settings.managers_read_documents is on (off by default). Members read
-- neither. Everyone adds their own expenses; a manager reads and edits the expenses on projects
-- they manage; owners and admins read and edit all.
--
-- Public links: each invoice and estimate has a random token (two version 4 UUIDs, 244 random
-- bits) that the API role cannot select; the public page and the PDF look it up through
-- service-role functions by its SHA-256 hash, so a lookup compares hashes and never reveals
-- which characters matched.

create type public.invoice_state as enum ('draft', 'open', 'paid', 'closed');
create type public.estimate_state as enum ('draft', 'sent', 'accepted', 'declined');

----------------------------------------------------------------------------------------------
-- Modules: Invoices, Estimates and Expenses are each off until an owner or admin turns them on
-- in Settings. With a module off its write paths refuse here (policies and functions check
-- app.module_on), its jobs skip the workspace, its public links answer as not found, and no
-- figure anywhere changes. Turning Invoices off takes invoiced amounts out of revenue (the
-- typed billed amounts and standing fees count again) and keeps every invoice; turning it on
-- again puts them back.
----------------------------------------------------------------------------------------------

alter table public.workspaces
  add column invoices_enabled boolean not null default false,
  add column estimates_enabled boolean not null default false,
  add column expenses_enabled boolean not null default false;

create function app.module_on(ws uuid, module text) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case module
      when 'invoices' then w.invoices_enabled
      when 'estimates' then w.estimates_enabled
      when 'expenses' then w.expenses_enabled
    end
    from public.workspaces w where w.id = ws), false)
$$;

revoke execute on function app.module_on(uuid, text) from public;
grant execute on function app.module_on(uuid, text) to authenticated, service_role;

create function app.require_module(ws uuid, module text) returns void
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.module_on(ws, module) then
    raise exception '% are off in this workspace. An owner or admin can turn them on in Settings.', initcap(module)
      using errcode = 'P0001', hint = 'module_off';
  end if;
end
$$;

revoke execute on function app.require_module(uuid, text) from public;

----------------------------------------------------------------------------------------------
-- Helpers
----------------------------------------------------------------------------------------------

-- A new public token: 64 hex characters from two random UUIDs.
create function app.new_document_token() returns text
  language sql volatile set search_path = ''
as $$
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
$$;

create function app.token_hash(token text) returns text
  language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(token, ''), 'UTF8')), 'hex')
$$;

revoke execute on function app.new_document_token(), app.token_hash(text) from public;

----------------------------------------------------------------------------------------------
-- Settings
----------------------------------------------------------------------------------------------

create table public.workspace_billing_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  invoice_prefix text not null default '' check (length(invoice_prefix) <= 20),
  invoice_next_number integer not null default 1 check (invoice_next_number between 1 and 999999999),
  estimate_prefix text not null default '' check (length(estimate_prefix) <= 20),
  estimate_next_number integer not null default 1 check (estimate_next_number between 1 and 999999999),
  payment_term text not null default 'net_30'
    check (payment_term in ('upon_receipt', 'net_15', 'net_30', 'net_45', 'net_60')),
  tax_name text not null default 'Tax' check (length(tax_name) between 1 and 40),
  tax_percent numeric(7, 4) check (tax_percent between 0 and 100),
  tax2_name text not null default 'Second tax' check (length(tax2_name) between 1 and 40),
  tax2_percent numeric(7, 4) check (tax2_percent between 0 and 100),
  compound_tax boolean not null default false,
  invoice_notes text not null default '' check (length(invoice_notes) <= 5000),
  estimate_notes text not null default '' check (length(estimate_notes) <= 5000),
  payment_instructions text not null default '' check (length(payment_instructions) <= 2000),
  payment_url text check (payment_url is null or (payment_url ~ '^https://[^\s]+$' and length(payment_url) <= 500)),
  address text not null default '' check (length(address) <= 500),
  tax_id text not null default '' check (length(tax_id) <= 100),
  invoice_email_subject text not null default 'Invoice {number} from {workspace}' check (length(invoice_email_subject) between 1 and 200),
  invoice_email_body text not null default E'Hello,\n\nInvoice {number} for {amount} is attached. It is due on {due_date}.\n\nView it online: {link}\n\nThank you,\n{workspace}' check (length(invoice_email_body) between 1 and 5000),
  reminder_email_subject text not null default 'Reminder: invoice {number} is past due' check (length(reminder_email_subject) between 1 and 200),
  reminder_email_body text not null default E'Hello,\n\nInvoice {number} for {amount} was due on {due_date}. {due_amount} is still open.\n\nView it online: {link}\n\nThank you,\n{workspace}' check (length(reminder_email_body) between 1 and 5000),
  thanks_email_subject text not null default 'Payment received for invoice {number}' check (length(thanks_email_subject) between 1 and 200),
  thanks_email_body text not null default E'Hello,\n\nWe received your payment for invoice {number}. Thank you.\n\n{workspace}' check (length(thanks_email_body) between 1 and 5000),
  estimate_email_subject text not null default 'Estimate {number} from {workspace}' check (length(estimate_email_subject) between 1 and 200),
  estimate_email_body text not null default E'Hello,\n\nEstimate {number} for {amount} is attached. You can accept or decline it online: {link}\n\nThank you,\n{workspace}' check (length(estimate_email_body) between 1 and 5000),
  managers_read_documents boolean not null default false,
  daily_send_limit integer not null default 50 check (daily_send_limit between 0 and 500),
  updated_at timestamptz not null default now()
);

----------------------------------------------------------------------------------------------
-- Client contacts
----------------------------------------------------------------------------------------------

create table public.client_contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  client_id uuid not null,
  name text not null default '' check (length(name) <= 200),
  email citext not null check (length(email) between 3 and 254 and email ~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$'),
  title text not null default '' check (length(title) <= 200),
  phone text not null default '' check (length(phone) <= 50),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (client_id, email),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id) on delete cascade
);

----------------------------------------------------------------------------------------------
-- Item categories
----------------------------------------------------------------------------------------------

create table public.item_categories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  for_invoices boolean not null default true,
  for_estimates boolean not null default true,
  -- The category of lines made from tracked time, and of lines made from expenses (one each).
  use_for_time boolean not null default false,
  use_for_expenses boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index item_categories_name_idx on public.item_categories (workspace_id, lower(name));
create unique index item_categories_time_idx on public.item_categories (workspace_id) where use_for_time;
create unique index item_categories_expenses_idx on public.item_categories (workspace_id) where use_for_expenses;

----------------------------------------------------------------------------------------------
-- Expense categories and expenses
----------------------------------------------------------------------------------------------

create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  -- A unit category (such as mileage): the person enters units, the amount is units x price.
  unit_name text check (unit_name is null or length(btrim(unit_name)) between 1 and 30),
  unit_price_cents numeric(16, 2) check (unit_price_cents is null or unit_price_cents between 0 and 100000000),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  check ((unit_name is null) = (unit_price_cents is null))
);
create unique index expense_categories_name_idx on public.expense_categories (workspace_id, lower(name));

----------------------------------------------------------------------------------------------
-- Invoices
----------------------------------------------------------------------------------------------

create table public.recurring_invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  client_id uuid not null,
  -- 'retainer': each run invoices the retainer's monthly fee for the month of its date.
  -- 'copy': each run copies the lines of template_invoice_id.
  mode text not null check (mode in ('retainer', 'copy')),
  project_id uuid,
  template_invoice_id uuid,
  frequency text not null check (frequency in ('monthly', 'quarterly', 'yearly', 'weeks')),
  every_weeks smallint check (every_weeks is null or every_weeks between 1 and 52),
  -- The first date; monthly dates keep its day of the month (the 31st is the last day of a
  -- shorter month).
  anchor_on date not null,
  next_on date not null,
  ends_on date,
  auto_send boolean not null default false,
  -- Recipients for automatic sending: addresses from the client's contacts, checked when saved.
  recipients jsonb not null default '[]' check (jsonb_typeof(recipients) = 'array' and jsonb_array_length(recipients) <= 10),
  active boolean not null default true,
  last_run_on date,
  last_invoice_id uuid,
  last_error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id) on delete cascade,
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete cascade,
  foreign key (workspace_id, created_by) references public.members (workspace_id, id) on delete set null (created_by),
  check ((frequency = 'weeks') = (every_weeks is not null)),
  check (mode <> 'retainer' or project_id is not null),
  check (ends_on is null or ends_on >= anchor_on)
);

create table public.estimates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  client_id uuid not null,
  -- Optional: the project the estimate is for (a change order); a manager of that project may
  -- read it when the workspace allows. Converting can also create a project.
  project_id uuid,
  number text not null check (length(btrim(number)) between 1 and 40),
  purchase_order text not null default '' check (length(purchase_order) <= 100),
  subject text not null default '' check (length(subject) <= 200),
  notes text not null default '' check (length(notes) <= 5000),
  issue_date date not null,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  tax_percent numeric(7, 4) check (tax_percent between 0 and 100),
  tax2_percent numeric(7, 4) check (tax2_percent between 0 and 100),
  discount_percent numeric(7, 4) check (discount_percent between 0 and 100),
  compound_tax boolean not null default false,
  subtotal_cents bigint not null default 0,
  discount_cents bigint not null default 0,
  tax_cents bigint not null default 0,
  tax2_cents bigint not null default 0,
  total_cents bigint not null default 0,
  state public.estimate_state not null default 'draft',
  sent_at timestamptz,
  accepted_at timestamptz,
  declined_at timestamptz,
  decided_by_name text check (decided_by_name is null or length(decided_by_name) between 1 and 120),
  decided_ip_hash text,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  view_count integer not null default 0,
  invoice_id uuid,
  public_token text not null default '',
  public_token_hash text not null default '',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete set null (project_id),
  foreign key (workspace_id, created_by) references public.members (workspace_id, id) on delete set null (created_by)
);
create unique index estimates_number_idx on public.estimates (workspace_id, lower(number));
create unique index estimates_token_idx on public.estimates (public_token_hash);
create index estimates_client_idx on public.estimates (workspace_id, client_id, issue_date desc);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  client_id uuid not null,
  number text not null check (length(btrim(number)) between 1 and 40),
  purchase_order text not null default '' check (length(purchase_order) <= 100),
  subject text not null default '' check (length(subject) <= 200),
  notes text not null default '' check (length(notes) <= 5000),
  issue_date date not null,
  due_date date not null,
  payment_term text not null default 'net_30'
    check (payment_term in ('upon_receipt', 'net_15', 'net_30', 'net_45', 'net_60', 'custom')),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  tax_percent numeric(7, 4) check (tax_percent between 0 and 100),
  tax2_percent numeric(7, 4) check (tax2_percent between 0 and 100),
  discount_percent numeric(7, 4) check (discount_percent between 0 and 100),
  compound_tax boolean not null default false,
  subtotal_cents bigint not null default 0,
  discount_cents bigint not null default 0,
  tax_cents bigint not null default 0,
  tax2_cents bigint not null default 0,
  total_cents bigint not null default 0,
  paid_cents bigint not null default 0,
  due_cents bigint not null default 0,
  state public.invoice_state not null default 'draft',
  -- How it was made: blank, from tracked time and expenses, a retainer month, a fixed fee, an
  -- estimate, or a recurring schedule.
  kind text not null default 'free_form'
    check (kind in ('free_form', 'time', 'retainer', 'fixed_fee', 'estimate', 'recurring')),
  period_start date,
  period_end date,
  estimate_id uuid,
  recurring_id uuid,
  sent_at timestamptz,
  paid_at timestamptz,
  paid_date date,
  closed_at timestamptz,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  view_count integer not null default 0,
  -- A reminder N days after the due date while open, and a thank-you on full payment; both off
  -- unless set on the invoice.
  reminder_days smallint check (reminder_days is null or reminder_days between 1 and 365),
  reminder_sent_at timestamptz,
  thank_you boolean not null default false,
  thank_you_sent_at timestamptz,
  public_token text not null default '',
  public_token_hash text not null default '',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, client_id) references public.clients (workspace_id, id),
  foreign key (workspace_id, estimate_id) references public.estimates (workspace_id, id) on delete set null (estimate_id),
  foreign key (workspace_id, recurring_id) references public.recurring_invoices (workspace_id, id) on delete set null (recurring_id),
  foreign key (workspace_id, created_by) references public.members (workspace_id, id) on delete set null (created_by),
  check (due_date >= issue_date),
  check (period_end is null or period_start is null or period_end >= period_start)
);
create unique index invoices_number_idx on public.invoices (workspace_id, lower(number));
create unique index invoices_token_idx on public.invoices (public_token_hash);
create index invoices_client_idx on public.invoices (workspace_id, client_id, issue_date desc);
create index invoices_state_idx on public.invoices (workspace_id, state, due_date);

alter table public.estimates
  add foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete set null (invoice_id);
alter table public.recurring_invoices
  add foreign key (workspace_id, template_invoice_id) references public.invoices (workspace_id, id) on delete set null (template_invoice_id),
  add foreign key (workspace_id, last_invoice_id) references public.invoices (workspace_id, id) on delete set null (last_invoice_id);

create table public.invoice_line_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  invoice_id uuid not null,
  position integer not null default 0,
  category_id uuid,
  -- The category's name when the line was saved, so a renamed or archived category leaves the
  -- document as it was sent.
  kind text not null default 'Service' check (length(kind) between 1 and 100),
  description text not null default '' check (length(description) <= 2000),
  quantity numeric(14, 4) not null default 1 check (quantity between -100000000 and 100000000),
  unit_price_cents numeric(16, 2) not null default 0 check (unit_price_cents between -100000000000 and 100000000000),
  amount_cents bigint not null default 0,
  taxed boolean not null default false,
  taxed2 boolean not null default false,
  project_id uuid,
  -- The month the line's revenue belongs to (first day). Set on lines with a project.
  revenue_month date check (revenue_month is null or extract(day from revenue_month) = 1),
  source text not null default 'manual'
    check (source in ('manual', 'time', 'expense', 'retainer', 'overage', 'fixed_fee', 'estimate')),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete cascade,
  foreign key (workspace_id, category_id) references public.item_categories (workspace_id, id) on delete set null (category_id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id) on delete set null (project_id),
  check (project_id is null or revenue_month is not null)
);
create index invoice_line_items_invoice_idx on public.invoice_line_items (invoice_id, position);
create index invoice_line_items_project_idx on public.invoice_line_items (project_id, revenue_month);

-- A time entry placed on an invoice line. One invoice per entry.
create table public.invoice_time_entries (
  entry_id uuid primary key references public.time_entries (id) on delete cascade,
  workspace_id uuid not null,
  invoice_id uuid not null,
  line_item_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete cascade,
  foreign key (workspace_id, line_item_id) references public.invoice_line_items (workspace_id, id) on delete cascade
);
create index invoice_time_entries_invoice_idx on public.invoice_time_entries (invoice_id);
create index invoice_time_entries_line_idx on public.invoice_time_entries (line_item_id);

create table public.invoice_payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  invoice_id uuid not null,
  amount_cents bigint not null check (amount_cents between 1 and 100000000000),
  paid_date date not null,
  note text not null default '' check (length(note) <= 500),
  recorded_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete cascade,
  foreign key (workspace_id, recorded_by) references public.members (workspace_id, id) on delete set null (recorded_by)
);
create index invoice_payments_invoice_idx on public.invoice_payments (invoice_id, paid_date);

create table public.estimate_line_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  estimate_id uuid not null,
  position integer not null default 0,
  category_id uuid,
  kind text not null default 'Service' check (length(kind) between 1 and 100),
  description text not null default '' check (length(description) <= 2000),
  quantity numeric(14, 4) not null default 1 check (quantity between -100000000 and 100000000),
  unit_price_cents numeric(16, 2) not null default 0 check (unit_price_cents between -100000000000 and 100000000000),
  amount_cents bigint not null default 0,
  taxed boolean not null default false,
  taxed2 boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, estimate_id) references public.estimates (workspace_id, id) on delete cascade,
  foreign key (workspace_id, category_id) references public.item_categories (workspace_id, id) on delete set null (category_id)
);
create index estimate_line_items_estimate_idx on public.estimate_line_items (estimate_id, position);

create table public.document_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invoice_id uuid,
  estimate_id uuid,
  kind text not null check (kind in ('send', 'reminder', 'thank_you')),
  -- [{name, email}], at most 10.
  recipients jsonb not null check (jsonb_typeof(recipients) = 'array' and jsonb_array_length(recipients) between 1 and 10),
  subject text not null check (length(subject) between 1 and 200),
  body text not null check (length(body) between 1 and 5000),
  attach_pdf boolean not null default true,
  send_me_a_copy boolean not null default false,
  sent_by uuid,
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed', 'partial')),
  error text check (error is null or length(error) <= 500),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete cascade,
  foreign key (workspace_id, estimate_id) references public.estimates (workspace_id, id) on delete cascade,
  foreign key (workspace_id, sent_by) references public.members (workspace_id, id) on delete set null (sent_by),
  check ((invoice_id is null) <> (estimate_id is null))
);
create index document_messages_ws_idx on public.document_messages (workspace_id, created_at desc);
create index document_messages_invoice_idx on public.document_messages (invoice_id);
create index document_messages_estimate_idx on public.document_messages (estimate_id);

create table public.document_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invoice_id uuid,
  estimate_id uuid,
  event text not null check (event in (
    'created', 'sent', 'marked_sent', 'viewed', 'payment', 'payment_deleted', 'paid', 'closed',
    'reopened', 'draft', 'reminder', 'thank_you', 'accepted', 'declined', 'converted'
  )),
  member_id uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now(),
  foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete cascade,
  foreign key (workspace_id, estimate_id) references public.estimates (workspace_id, id) on delete cascade,
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete set null (member_id),
  check ((invoice_id is null) <> (estimate_id is null))
);
create index document_events_invoice_idx on public.document_events (invoice_id, created_at);
create index document_events_estimate_idx on public.document_events (estimate_id, created_at);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  member_id uuid not null,
  project_id uuid not null,
  category_id uuid not null,
  spent_date date not null,
  -- Unit categories: units x the category's unit price when saved. Others: the amount typed.
  units numeric(12, 2) check (units is null or units between 0 and 1000000),
  unit_price_cents numeric(16, 2),
  amount_cents bigint not null check (amount_cents between 0 and 100000000000),
  notes text not null default '' check (length(notes) <= 2000),
  billable boolean not null default true,
  receipt_path text,
  receipt_name text check (receipt_name is null or length(receipt_name) <= 200),
  receipt_size integer check (receipt_size is null or receipt_size between 1 and 10485760),
  receipt_type text check (receipt_type is null or receipt_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf')),
  invoice_id uuid,
  invoice_line_item_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id) references public.workspaces (id) on delete cascade,
  foreign key (workspace_id, member_id) references public.members (workspace_id, id),
  foreign key (workspace_id, project_id) references public.projects (workspace_id, id),
  foreign key (workspace_id, category_id) references public.expense_categories (workspace_id, id),
  foreign key (workspace_id, invoice_id) references public.invoices (workspace_id, id) on delete set null (invoice_id),
  foreign key (workspace_id, invoice_line_item_id) references public.invoice_line_items (workspace_id, id) on delete set null (invoice_line_item_id),
  foreign key (workspace_id, created_by) references public.members (workspace_id, id) on delete set null (created_by),
  check ((units is null) = (unit_price_cents is null)),
  check (receipt_path is null or receipt_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp|gif|pdf)$')
);
create index expenses_member_date_idx on public.expenses (workspace_id, member_id, spent_date);
create index expenses_project_date_idx on public.expenses (project_id, spent_date);
create index expenses_invoice_idx on public.expenses (invoice_id);

-- Billed amounts: the typed amount and the invoiced amount, kept apart (see the header).
alter table public.project_billings
  add column typed_cents bigint check (typed_cents is null or typed_cents between 0 and 100000000000),
  add column invoiced_cents bigint check (invoiced_cents is null or invoiced_cents between -100000000000 and 100000000000);
update public.project_billings set typed_cents = amount_cents;
-- An invoiced amount may be negative (a credit); the stored amount then counts it as written.
alter table public.project_billings drop constraint if exists project_billings_amount_cents_check;
alter table public.project_billings
  add constraint project_billings_amount_cents_check check (amount_cents between -100000000000 and 100000000000),
  add constraint project_billings_source_check check (typed_cents is not null or invoiced_cents is not null);

----------------------------------------------------------------------------------------------
-- Role helpers
----------------------------------------------------------------------------------------------

create function app.is_billing_admin(ws uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select coalesce(app.role_in(ws) in ('owner', 'admin'), false)
$$;

-- A manager-role person reads documents only when the workspace allows it.
create function app.manager_reads_documents(ws uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select coalesce(app.role_in(ws) = 'manager', false)
     and coalesce((select s.managers_read_documents from public.workspace_billing_settings s where s.workspace_id = ws), false)
$$;

create function app.can_read_invoice(ws uuid, invoice uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select app.is_billing_admin(ws)
      or (app.manager_reads_documents(ws) and exists (
            select 1 from public.invoice_line_items l
            where l.invoice_id = invoice and l.project_id is not null and app.manages_project(l.project_id)))
$$;

create function app.can_read_estimate(ws uuid, estimate uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select app.is_billing_admin(ws)
      or (app.manager_reads_documents(ws) and exists (
            select 1 from public.estimates e
            where e.id = estimate and e.project_id is not null and app.manages_project(e.project_id)))
$$;

revoke execute on function app.is_billing_admin(uuid), app.manager_reads_documents(uuid),
  app.can_read_invoice(uuid, uuid), app.can_read_estimate(uuid, uuid) from public;
grant execute on function app.is_billing_admin(uuid), app.manager_reads_documents(uuid),
  app.can_read_invoice(uuid, uuid), app.can_read_estimate(uuid, uuid) to authenticated, service_role;

-- Whether the caller may open invoices and estimates at all: owner, admin, or a manager when the
-- workspace allows it. For the navigation; the policies decide each row.
create function public.can_read_documents(ws uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select app.is_billing_admin(ws) or app.manager_reads_documents(ws)
$$;

revoke execute on function public.can_read_documents(uuid) from public, anon;
grant execute on function public.can_read_documents(uuid) to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- Defaults for a workspace: the settings row and the default categories
----------------------------------------------------------------------------------------------

-- Creates the settings row, the item categories and the expense categories when the workspace
-- has none. Runs for each new workspace (trigger) and on first use in an existing one
-- (public.ensure_billing_setup), so no migration writes into an existing workspace.
create function app.seed_billing(ws uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  insert into public.workspace_billing_settings (workspace_id) values (ws) on conflict do nothing;
  if not exists (select 1 from public.item_categories c where c.workspace_id = ws) then
    insert into public.item_categories (workspace_id, name, use_for_time, use_for_expenses) values
      (ws, 'Service', true, false),
      (ws, 'Product', false, false),
      (ws, 'Expense', false, true);
  end if;
  if not exists (select 1 from public.expense_categories c where c.workspace_id = ws) then
    insert into public.expense_categories (workspace_id, name, unit_name, unit_price_cents) values
      (ws, 'Advertising and media', null, null),
      (ws, 'Contractors', null, null),
      (ws, 'Lodging', null, null),
      (ws, 'Meals', null, null),
      (ws, 'Mileage', 'mile', 70),
      (ws, 'Printing and supplies', null, null),
      (ws, 'Software and subscriptions', null, null),
      (ws, 'Stock images and fonts', null, null),
      (ws, 'Travel', null, null),
      (ws, 'Other', null, null);
  end if;
end
$$;

revoke execute on function app.seed_billing(uuid) from public;

create function app.seed_billing_on_workspace() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  perform app.seed_billing(new.id);
  return new;
end
$$;

revoke execute on function app.seed_billing_on_workspace() from public;

create trigger seed_billing after insert on public.workspaces
  for each row execute function app.seed_billing_on_workspace();

-- Any active member may call it; it only adds the defaults that are missing. A workspace
-- scheduled for deletion is left alone.
create function public.ensure_billing_setup(ws uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if app.role_in(ws) is null then
    raise exception 'Only a member of this workspace can do this.' using errcode = '42501';
  end if;
  if app.workspace_is_pending(ws) then return; end if;
  if exists (select 1 from public.workspace_billing_settings s where s.workspace_id = ws)
     and exists (select 1 from public.expense_categories c where c.workspace_id = ws)
     and exists (select 1 from public.item_categories c where c.workspace_id = ws) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('billing_setup:' || ws::text));
  perform app.seed_billing(ws);
end
$$;

revoke execute on function public.ensure_billing_setup(uuid) from public, anon;
grant execute on function public.ensure_billing_setup(uuid) to authenticated, service_role;

----------------------------------------------------------------------------------------------
-- Numbering
----------------------------------------------------------------------------------------------

-- The next free number for an invoice or estimate: the prefix and the counter, skipping numbers
-- already used (a person may type their own). Advances the counter. Locks the settings row.
create function app.next_document_number(ws uuid, doc text) returns text
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_prefix text;
  v_next integer;
  v_number text;
begin
  perform app.seed_billing(ws);
  if doc = 'invoice' then
    select s.invoice_prefix, s.invoice_next_number into v_prefix, v_next
      from public.workspace_billing_settings s where s.workspace_id = ws for update;
  else
    select s.estimate_prefix, s.estimate_next_number into v_prefix, v_next
      from public.workspace_billing_settings s where s.workspace_id = ws for update;
  end if;
  loop
    v_number := v_prefix || v_next::text;
    exit when doc = 'invoice' and not exists (
      select 1 from public.invoices i where i.workspace_id = ws and lower(i.number) = lower(v_number));
    exit when doc = 'estimate' and not exists (
      select 1 from public.estimates e where e.workspace_id = ws and lower(e.number) = lower(v_number));
    v_next := v_next + 1;
  end loop;
  if doc = 'invoice' then
    update public.workspace_billing_settings set invoice_next_number = v_next + 1 where workspace_id = ws;
  else
    update public.workspace_billing_settings set estimate_next_number = v_next + 1 where workspace_id = ws;
  end if;
  return v_number;
end
$$;

revoke execute on function app.next_document_number(uuid, text) from public;

----------------------------------------------------------------------------------------------
-- Totals
----------------------------------------------------------------------------------------------

-- The totals of a set of lines under one document's percents. Pure; the twin of
-- documentTotals in src/domain/invoices/totals.ts.
create function app.document_totals(
  p_subtotal numeric, p_taxed numeric, p_taxed2 numeric, p_both numeric,
  p_discount numeric, p_tax numeric, p_tax2 numeric, p_compound boolean,
  out discount_cents bigint, out tax_cents bigint, out tax2_cents bigint, out total_cents bigint)
  language plpgsql immutable set search_path = ''
as $$
declare
  d numeric := coalesce(p_discount, 0) / 100;
  t numeric := coalesce(p_tax, 0) / 100;
  t2 numeric := coalesce(p_tax2, 0) / 100;
begin
  discount_cents := round(p_subtotal * d);
  tax_cents := round(p_taxed * (1 - d) * t);
  tax2_cents := round(p_taxed2 * (1 - d) * t2 + case when p_compound then p_both * (1 - d) * t * t2 else 0 end);
  total_cents := p_subtotal - discount_cents + tax_cents + tax2_cents;
end
$$;

revoke execute on function app.document_totals(numeric, numeric, numeric, numeric, numeric, numeric, numeric, boolean) from public;
grant execute on function app.document_totals(numeric, numeric, numeric, numeric, numeric, numeric, numeric, boolean) to authenticated, service_role;

create function app.recompute_invoice(p_invoice uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v public.invoices%rowtype;
  s record;
  t record;
  v_paid bigint;
  v_last date;
  v_state public.invoice_state;
begin
  select * into v from public.invoices where id = p_invoice for update;
  if not found then return; end if;
  select coalesce(sum(l.amount_cents), 0) as sub,
         coalesce(sum(l.amount_cents) filter (where l.taxed), 0) as taxed,
         coalesce(sum(l.amount_cents) filter (where l.taxed2), 0) as taxed2,
         coalesce(sum(l.amount_cents) filter (where l.taxed and l.taxed2), 0) as both
    into s from public.invoice_line_items l where l.invoice_id = p_invoice;
  select * into t from app.document_totals(s.sub, s.taxed, s.taxed2, s.both, v.discount_percent, v.tax_percent, v.tax2_percent, v.compound_tax);
  select coalesce(sum(p.amount_cents), 0), max(p.paid_date) into v_paid, v_last
    from public.invoice_payments p where p.invoice_id = p_invoice;

  v_state := v.state;
  -- Payments move an invoice between open and paid; a draft or a written-off invoice stays.
  if v.state = 'open' and v_paid > 0 and t.total_cents - v_paid <= 0 then
    v_state := 'paid';
  elsif v.state = 'paid' and t.total_cents - v_paid > 0 then
    v_state := 'open';
  end if;

  update public.invoices i set
    subtotal_cents = s.sub,
    discount_cents = t.discount_cents,
    tax_cents = t.tax_cents,
    tax2_cents = t.tax2_cents,
    total_cents = t.total_cents,
    paid_cents = v_paid,
    due_cents = t.total_cents - v_paid,
    state = v_state,
    paid_at = case when v_state = 'paid' then coalesce(i.paid_at, now()) when v_state = 'open' then null else i.paid_at end,
    paid_date = case when v_state = 'paid' then v_last when v_state = 'open' then null else i.paid_date end
  where i.id = p_invoice
    and (i.subtotal_cents, i.discount_cents, i.tax_cents, i.tax2_cents, i.total_cents, i.paid_cents, i.due_cents, i.state, i.paid_date)
        is distinct from (s.sub, t.discount_cents, t.tax_cents, t.tax2_cents, t.total_cents, v_paid, t.total_cents - v_paid, v_state,
                          case when v_state = 'paid' then v_last when v_state = 'open' then null else i.paid_date end);
end
$$;

create function app.recompute_estimate(p_estimate uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v public.estimates%rowtype;
  s record;
  t record;
begin
  select * into v from public.estimates where id = p_estimate for update;
  if not found then return; end if;
  select coalesce(sum(l.amount_cents), 0) as sub,
         coalesce(sum(l.amount_cents) filter (where l.taxed), 0) as taxed,
         coalesce(sum(l.amount_cents) filter (where l.taxed2), 0) as taxed2,
         coalesce(sum(l.amount_cents) filter (where l.taxed and l.taxed2), 0) as both
    into s from public.estimate_line_items l where l.estimate_id = p_estimate;
  select * into t from app.document_totals(s.sub, s.taxed, s.taxed2, s.both, v.discount_percent, v.tax_percent, v.tax2_percent, v.compound_tax);
  update public.estimates e set
    subtotal_cents = s.sub, discount_cents = t.discount_cents, tax_cents = t.tax_cents,
    tax2_cents = t.tax2_cents, total_cents = t.total_cents
  where e.id = p_estimate
    and (e.subtotal_cents, e.discount_cents, e.tax_cents, e.tax2_cents, e.total_cents)
        is distinct from (s.sub, t.discount_cents, t.tax_cents, t.tax2_cents, t.total_cents);
end
$$;

revoke execute on function app.recompute_invoice(uuid), app.recompute_estimate(uuid) from public;

----------------------------------------------------------------------------------------------
-- Revenue: invoiced amounts into project_billings
----------------------------------------------------------------------------------------------

-- The fee of one project month by the revenue rule. The twin of projectMonthFee in
-- src/domain/reports/revenue.ts; tests/db/invoicing-revenue.test.ts runs both on the same cases.
create function app.project_month_fee(
  p_type public.project_type, p_invoiced bigint, p_typed bigint, p_standing bigint, p_rate_cents bigint,
  out fee_cents bigint, out source text)
  language sql immutable set search_path = ''
as $$
  select
    case
      when p_invoiced is not null then p_invoiced
      when p_typed is not null then p_typed
      when p_type = 'retainer' then p_standing
      when p_type = 'hourly' then p_rate_cents
      else null
    end,
    case
      when p_invoiced is not null then 'invoiced'
      when p_typed is not null then 'billed'
      when p_type = 'retainer' and p_standing is not null then 'standing'
      when p_type = 'hourly' and p_rate_cents is not null then 'rate'
      else 'none'
    end
$$;

revoke execute on function app.project_month_fee(public.project_type, bigint, bigint, bigint, bigint) from public;
grant execute on function app.project_month_fee(public.project_type, bigint, bigint, bigint, bigint) to authenticated, service_role;

-- The invoiced amount of a project month: each line on a sent invoice (open, paid or written
-- off) for the project and month, less the invoice's discount share, rounded per line. Taxes
-- are not revenue. Null when no sent invoice has such a line.
create function app.invoiced_cents(p_project uuid, p_month date) returns bigint
  language sql stable security definer set search_path = ''
as $$
  select sum(round(l.amount_cents * (1 - coalesce(i.discount_percent, 0) / 100)))::bigint
    from public.invoice_line_items l
    join public.invoices i on i.id = l.invoice_id
   where l.project_id = p_project and l.revenue_month = p_month and i.state <> 'draft'
$$;

-- Writes a project month's invoiced amount into project_billings: updates or adds the row, or
-- removes it when neither an invoiced nor a typed amount is left.
create function app.sync_invoiced(p_ws uuid, p_project uuid, p_month date) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_invoiced bigint;
begin
  if p_project is null or p_month is null then return; end if;
  if not exists (select 1 from public.projects p where p.id = p_project) then return; end if;
  -- With Invoices off, invoices do not count; turning it on resyncs every month.
  if not app.module_on(p_ws, 'invoices') then return; end if;
  v_invoiced := app.invoiced_cents(p_project, p_month);
  perform set_config('app.billing_sync', 'on', true);
  if v_invoiced is null then
    delete from public.project_billings b
     where b.project_id = p_project and b.month = p_month and b.typed_cents is null;
    update public.project_billings b set invoiced_cents = null
     where b.project_id = p_project and b.month = p_month and b.invoiced_cents is not null;
  else
    insert into public.project_billings (workspace_id, project_id, month, amount_cents, invoiced_cents)
    values (p_ws, p_project, p_month, v_invoiced, v_invoiced)
    on conflict (project_id, month) do update set invoiced_cents = excluded.invoiced_cents;
  end if;
  perform set_config('app.billing_sync', '', true);
end
$$;

revoke execute on function app.invoiced_cents(uuid, date), app.sync_invoiced(uuid, uuid, date) from public;

-- Every project month an invoice's lines touch.
create function app.sync_invoice_revenue(p_invoice uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select distinct l.workspace_id, l.project_id, l.revenue_month
      from public.invoice_line_items l
     where l.invoice_id = p_invoice and l.project_id is not null
  loop
    perform app.sync_invoiced(r.workspace_id, r.project_id, r.revenue_month);
  end loop;
end
$$;

revoke execute on function app.sync_invoice_revenue(uuid) from public;

-- Turning Invoices off removes invoiced amounts from project_billings (months with a typed
-- amount keep it; months with only an invoiced amount lose their row); turning it on recomputes
-- every project month a sent invoice touches. Each change of a module is in the audit log.
create function app.modules_changed() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if (new.invoices_enabled, new.estimates_enabled, new.expenses_enabled)
     is not distinct from (old.invoices_enabled, old.estimates_enabled, old.expenses_enabled) then
    return new;
  end if;
  insert into public.audit_log (workspace_id, actor_member_id, action, entity, entity_id, detail)
  values (new.id, app.member_in(new.id), 'modules', 'workspace', new.id, jsonb_build_object(
    'invoices', new.invoices_enabled, 'estimates', new.estimates_enabled, 'expenses', new.expenses_enabled));
  if new.invoices_enabled is distinct from old.invoices_enabled then
    perform set_config('app.billing_sync', 'on', true);
    if not new.invoices_enabled then
      delete from public.project_billings b where b.workspace_id = new.id and b.typed_cents is null;
      update public.project_billings b set invoiced_cents = null where b.workspace_id = new.id and b.invoiced_cents is not null;
    else
      perform set_config('app.billing_sync', '', true);
      for r in
        select distinct l.workspace_id, l.project_id, l.revenue_month
          from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id
         where l.workspace_id = new.id and l.project_id is not null and i.state <> 'draft'
      loop
        perform app.sync_invoiced(r.workspace_id, r.project_id, r.revenue_month);
      end loop;
    end if;
    perform set_config('app.billing_sync', '', true);
  end if;
  return new;
end
$$;

revoke execute on function app.modules_changed() from public;

create trigger workspaces_modules_changed after update of invoices_enabled, estimates_enabled, expenses_enabled
  on public.workspaces for each row execute function app.modules_changed();

-- Only owners and admins switch modules (the workspaces update policy already limits updates to
-- them); this keeps the check next to the columns.
create function app.guard_modules() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null
     and (new.invoices_enabled, new.estimates_enabled, new.expenses_enabled)
         is distinct from (old.invoices_enabled, old.estimates_enabled, old.expenses_enabled)
     and not coalesce(app.role_in(new.id) in ('owner', 'admin'), false) then
    raise exception 'Only an owner or admin can turn modules on or off.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke execute on function app.guard_modules() from public;

create trigger workspaces_guard_modules before update of invoices_enabled, estimates_enabled, expenses_enabled
  on public.workspaces for each row execute function app.guard_modules();

-- project_billings: a person's insert or update sets the typed amount; the stored amount is
-- the invoiced amount when there is one. Removing a typed amount from a month that also has an
-- invoiced amount keeps the row with the invoiced amount.
create function app.project_billing_amount() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.billing_sync', true), '') = 'on' then
    if tg_op = 'INSERT' then
      new.typed_cents := null;
    end if;
    new.amount_cents := coalesce(new.invoiced_cents, new.typed_cents);
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.typed_cents := new.amount_cents;
    new.invoiced_cents := null;
  else
    if new.amount_cents is distinct from old.amount_cents then
      new.typed_cents := new.amount_cents;
    else
      new.typed_cents := old.typed_cents;
    end if;
    new.invoiced_cents := old.invoiced_cents;
    new.amount_cents := coalesce(new.invoiced_cents, new.typed_cents);
  end if;
  return new;
end
$$;

revoke execute on function app.project_billing_amount() from public;

create trigger project_billings_amount before insert or update on public.project_billings
  for each row execute function app.project_billing_amount();

create function app.project_billing_keep_invoiced() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.billing_sync', true), '') = 'on'
     or coalesce(current_setting('app.deletion_op', true), '') = 'on'
     or old.invoiced_cents is null then
    return old;
  end if;
  -- The month keeps its invoiced amount; only the typed amount goes.
  perform set_config('app.billing_sync', 'on', true);
  update public.project_billings set typed_cents = null where project_id = old.project_id and month = old.month;
  perform set_config('app.billing_sync', '', true);
  return null;
end
$$;

revoke execute on function app.project_billing_keep_invoiced() from public;

create trigger project_billings_keep_invoiced before delete on public.project_billings
  for each row execute function app.project_billing_keep_invoiced();

-- A person may write only the typed amount and the note; the invoiced amount comes from invoices.
revoke insert on public.project_billings from authenticated;
grant insert (workspace_id, project_id, month, amount_cents, note, created_by) on public.project_billings to authenticated;

----------------------------------------------------------------------------------------------
-- Document triggers
----------------------------------------------------------------------------------------------

-- Not during a workspace deletion, which removes the log with everything else.
create function app.audit_document(ws uuid, entity text, entity_id uuid, action text, detail jsonb) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return; end if;
  insert into public.audit_log (workspace_id, actor_member_id, action, entity, entity_id, detail)
  values (ws, app.member_in(ws), action, entity, entity_id, coalesce(detail, '{}'::jsonb));
end
$$;

revoke execute on function app.audit_document(uuid, text, uuid, text, jsonb) from public;

-- before insert: number, token, defaults from the settings; before update: the state rules.
create function app.invoice_before() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  s public.workspace_billing_settings%rowtype;
begin
  if tg_op = 'INSERT' then
    perform app.seed_billing(new.workspace_id);
    select * into s from public.workspace_billing_settings where workspace_id = new.workspace_id;
    if new.number is null or btrim(new.number) = '' then
      new.number := app.next_document_number(new.workspace_id, 'invoice');
    end if;
    new.number := btrim(new.number);
    new.public_token := app.new_document_token();
    new.public_token_hash := app.token_hash(new.public_token);
    new.currency := s.currency;
    new.state := 'draft';
    new.sent_at := null; new.paid_at := null; new.paid_date := null; new.closed_at := null;
    new.first_viewed_at := null; new.last_viewed_at := null; new.view_count := 0;
    new.reminder_sent_at := null; new.thank_you_sent_at := null;
    new.subtotal_cents := 0; new.discount_cents := 0; new.tax_cents := 0; new.tax2_cents := 0;
    new.total_cents := 0; new.paid_cents := 0; new.due_cents := 0;
    if auth.uid() is not null then new.created_by := app.member_in(new.workspace_id); end if;
    return new;
  end if;

  new.updated_at := now();
  if new.public_token is distinct from old.public_token then
    new.public_token_hash := app.token_hash(new.public_token);
  end if;
  if new.state is distinct from old.state then
    -- Allowed moves: draft to open (sent or marked sent), open to draft (no payments), open to
    -- closed (written off), closed to open (reopened), and open and paid by payments.
    if not (
      (old.state = 'draft' and new.state = 'open')
      or (old.state = 'open' and new.state = 'draft' and old.paid_cents = 0)
      or (old.state = 'open' and new.state = 'closed')
      or (old.state = 'paid' and new.state = 'closed')
      or (old.state = 'closed' and new.state = 'open')
      or (old.state = 'open' and new.state = 'paid' and new.due_cents <= 0)
      or (old.state = 'paid' and new.state = 'open' and new.due_cents > 0)
    ) then
      raise exception 'An invoice cannot go from % to %.', old.state, new.state using errcode = 'P0001';
    end if;
    if new.state = 'open' and old.state = 'draft' then new.sent_at := coalesce(new.sent_at, now()); end if;
    if new.state = 'draft' then new.sent_at := null; end if;
    if new.state = 'closed' then new.closed_at := now(); end if;
    if old.state = 'closed' then new.closed_at := null; end if;
    if new.state = 'open' and old.state = 'closed' and new.due_cents <= 0 and new.total_cents > 0 then
      new.state := 'paid';
    end if;
  end if;
  -- A paid or written-off invoice keeps its contents.
  if old.state in ('paid', 'closed') and new.state = old.state and (
       new.client_id, new.number, new.issue_date, new.due_date, new.tax_percent, new.tax2_percent,
       new.discount_percent, new.compound_tax, new.purchase_order, new.subject, new.notes
     ) is distinct from (
       old.client_id, old.number, old.issue_date, old.due_date, old.tax_percent, old.tax2_percent,
       old.discount_percent, old.compound_tax, old.purchase_order, old.subject, old.notes
     ) then
    raise exception 'This invoice is %. Reopen it to change it.', case when old.state = 'paid' then 'paid' else 'written off' end
      using errcode = 'P0001';
  end if;
  if new.client_id is distinct from old.client_id and old.state <> 'draft' then
    raise exception 'The client of a sent invoice cannot change.' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create function app.invoice_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.document_events (workspace_id, invoice_id, event, member_id)
    values (new.workspace_id, new.id, 'created', app.member_in(new.workspace_id));
    perform app.audit_document(new.workspace_id, 'invoice', new.id, 'create', jsonb_build_object('state', 'draft'));
    return new;
  end if;
  if tg_op = 'DELETE' then
    perform app.audit_document(old.workspace_id, 'invoice', old.id, 'delete', jsonb_build_object('state', old.state));
    return old;
  end if;
  if (new.discount_percent, new.tax_percent, new.tax2_percent, new.compound_tax)
     is distinct from (old.discount_percent, old.tax_percent, old.tax2_percent, old.compound_tax) then
    perform app.recompute_invoice(new.id);
  end if;
  if new.state is distinct from old.state then
    perform app.audit_document(new.workspace_id, 'invoice', new.id, 'state', jsonb_build_object('from', old.state, 'to', new.state));
    if new.state = 'paid' then
      insert into public.document_events (workspace_id, invoice_id, event, member_id)
      values (new.workspace_id, new.id, 'paid', app.member_in(new.workspace_id));
    elsif new.state = 'closed' then
      insert into public.document_events (workspace_id, invoice_id, event, member_id)
      values (new.workspace_id, new.id, 'closed', app.member_in(new.workspace_id));
    elsif new.state = 'draft' then
      insert into public.document_events (workspace_id, invoice_id, event, member_id)
      values (new.workspace_id, new.id, 'draft', app.member_in(new.workspace_id));
    elsif new.state = 'open' and old.state = 'closed' then
      insert into public.document_events (workspace_id, invoice_id, event, member_id)
      values (new.workspace_id, new.id, 'reopened', app.member_in(new.workspace_id));
    end if;
  end if;
  -- Revenue follows whether the invoice counts (not a draft) and its discount.
  if (new.state = 'draft') is distinct from (old.state = 'draft')
     or new.discount_percent is distinct from old.discount_percent then
    perform app.sync_invoice_revenue(new.id);
  end if;
  return new;
end
$$;

revoke execute on function app.invoice_before(), app.invoice_after() from public;

create trigger invoices_before before insert or update on public.invoices
  for each row execute function app.invoice_before();
create trigger invoices_after after insert or update or delete on public.invoices
  for each row execute function app.invoice_after();

-- Deleting an invoice: a draft by an owner or admin; a sent one only by an owner or admin with
-- the confirmation (app.invoice_delete_confirmed, set by public.delete_invoice). Entries and
-- expenses on it are released (invoice_time_entries cascade; expenses.invoice_id set null), and
-- the months it counted for are recomputed after the rows are gone.
create function app.invoice_before_delete() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if old.state <> 'draft'
     and coalesce(current_setting('app.invoice_delete_confirmed', true), '') <> old.id::text
     and coalesce(current_setting('app.deletion_op', true), '') <> 'on'
     and auth.uid() is not null then
    raise exception 'Only a draft invoice can be deleted here. Use Delete invoice on the invoice page.' using errcode = 'P0001';
  end if;
  -- The project months this invoice counted for, recomputed by the statement trigger below.
  insert into app_invoice_delete_months (workspace_id, project_id, month)
  select distinct l.workspace_id, l.project_id, l.revenue_month
    from public.invoice_line_items l
   where l.invoice_id = old.id and l.project_id is not null and old.state <> 'draft';
  return old;
end
$$;

revoke execute on function app.invoice_before_delete() from public;

-- A per-transaction list of months to recompute after invoices are deleted.
create function app.invoice_delete_prepare() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  create temporary table if not exists app_invoice_delete_months (workspace_id uuid, project_id uuid, month date) on commit drop;
  return null;
end
$$;

create function app.invoice_delete_finish() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then
    delete from app_invoice_delete_months;
    return null;
  end if;
  for r in select distinct workspace_id, project_id, month from app_invoice_delete_months loop
    perform app.sync_invoiced(r.workspace_id, r.project_id, r.month);
  end loop;
  delete from app_invoice_delete_months;
  return null;
end
$$;

revoke execute on function app.invoice_delete_prepare(), app.invoice_delete_finish() from public;

create trigger invoices_delete_prepare before delete on public.invoices
  for each statement execute function app.invoice_delete_prepare();
create trigger invoices_before_delete before delete on public.invoices
  for each row execute function app.invoice_before_delete();
create trigger invoices_delete_finish after delete on public.invoices
  for each statement execute function app.invoice_delete_finish();

-- Lines: amount from quantity and price; the invoice must be a draft or open; totals and revenue
-- follow every change.
create function app.invoice_line_before() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_state public.invoice_state;
begin
  select i.state into v_state from public.invoices i
   where i.id = case when tg_op = 'DELETE' then old.invoice_id else new.invoice_id end;
  if v_state in ('paid', 'closed') and coalesce(current_setting('app.deletion_op', true), '') <> 'on' then
    raise exception 'This invoice is %. Reopen it to change its lines.', case when v_state = 'paid' then 'paid' else 'written off' end
      using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.invoice_id is distinct from old.invoice_id then
    raise exception 'A line cannot move to another invoice.' using errcode = 'P0001';
  end if;
  new.amount_cents := round(new.quantity * new.unit_price_cents);
  if new.amount_cents not between -100000000000 and 100000000000 then
    raise exception 'The amount of a line must be under $1,000,000,000.' using errcode = 'P0001';
  end if;
  if new.project_id is not null and new.revenue_month is null then
    new.revenue_month := (select date_trunc('month', coalesce(i.period_start, i.issue_date))::date from public.invoices i where i.id = new.invoice_id);
  end if;
  if new.project_id is null then new.revenue_month := null; end if;
  return new;
end
$$;

create function app.invoice_line_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform app.recompute_invoice(old.invoice_id);
    if old.project_id is not null then perform app.sync_invoiced(old.workspace_id, old.project_id, old.revenue_month); end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    if tg_op = 'INSERT' or new.invoice_id is distinct from old.invoice_id then perform app.recompute_invoice(new.invoice_id); end if;
    if new.project_id is not null then perform app.sync_invoiced(new.workspace_id, new.project_id, new.revenue_month); end if;
  end if;
  return null;
end
$$;

revoke execute on function app.invoice_line_before(), app.invoice_line_after() from public;

create trigger invoice_line_items_before before insert or update or delete on public.invoice_line_items
  for each row execute function app.invoice_line_before();
create trigger invoice_line_items_after after insert or update or delete on public.invoice_line_items
  for each row execute function app.invoice_line_after();

create function app.invoice_payment_before() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v public.invoices%rowtype;
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return old; end if;
    select * into v from public.invoices where id = old.invoice_id;
    if v.state = 'closed' then
      raise exception 'This invoice is written off. Reopen it to change its payments.' using errcode = 'P0001';
    end if;
    return old;
  end if;
  select * into v from public.invoices where id = new.invoice_id;
  if v.state not in ('open', 'paid') then
    raise exception 'Record payments on a sent invoice. Mark this invoice as sent first.' using errcode = 'P0001';
  end if;
  if new.amount_cents > v.due_cents then
    raise exception 'The payment is more than the amount due.' using errcode = 'P0001';
  end if;
  if auth.uid() is not null then new.recorded_by := app.member_in(new.workspace_id); end if;
  return new;
end
$$;

create function app.invoice_payment_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_inv uuid := case when tg_op = 'DELETE' then old.invoice_id else new.invoice_id end;
  v_ws uuid := case when tg_op = 'DELETE' then old.workspace_id else new.workspace_id end;
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return null; end if;
  perform app.recompute_invoice(v_inv);
  insert into public.document_events (workspace_id, invoice_id, event, member_id, detail)
  values (v_ws, v_inv, case when tg_op = 'DELETE' then 'payment_deleted' else 'payment' end, app.member_in(v_ws),
          jsonb_build_object('payment_id', case when tg_op = 'DELETE' then old.id else new.id end));
  perform app.audit_document(v_ws, 'invoice_payment', case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op = 'DELETE' then 'delete' else 'create' end, jsonb_build_object('invoice_id', v_inv));
  return null;
end
$$;

revoke execute on function app.invoice_payment_before(), app.invoice_payment_after() from public;

create trigger invoice_payments_before before insert or delete on public.invoice_payments
  for each row execute function app.invoice_payment_before();
create trigger invoice_payments_after after insert or delete on public.invoice_payments
  for each row execute function app.invoice_payment_after();

create function app.estimate_before() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  s public.workspace_billing_settings%rowtype;
begin
  if tg_op = 'INSERT' then
    perform app.seed_billing(new.workspace_id);
    select * into s from public.workspace_billing_settings where workspace_id = new.workspace_id;
    if new.number is null or btrim(new.number) = '' then
      new.number := app.next_document_number(new.workspace_id, 'estimate');
    end if;
    new.number := btrim(new.number);
    new.public_token := app.new_document_token();
    new.public_token_hash := app.token_hash(new.public_token);
    new.currency := s.currency;
    new.state := 'draft';
    new.sent_at := null; new.accepted_at := null; new.declined_at := null;
    new.decided_by_name := null; new.decided_ip_hash := null; new.invoice_id := null;
    new.first_viewed_at := null; new.last_viewed_at := null; new.view_count := 0;
    new.subtotal_cents := 0; new.discount_cents := 0; new.tax_cents := 0; new.tax2_cents := 0; new.total_cents := 0;
    if auth.uid() is not null then new.created_by := app.member_in(new.workspace_id); end if;
    return new;
  end if;
  new.updated_at := now();
  if new.public_token is distinct from old.public_token then
    new.public_token_hash := app.token_hash(new.public_token);
  end if;
  if new.state is distinct from old.state then
    if not (
      (old.state = 'draft' and new.state = 'sent')
      or (old.state = 'sent' and new.state in ('accepted', 'declined', 'draft'))
      or (old.state in ('accepted', 'declined') and new.state = 'sent')
    ) then
      raise exception 'An estimate cannot go from % to %.', old.state, new.state using errcode = 'P0001';
    end if;
    if new.state = 'sent' and old.state = 'draft' then new.sent_at := coalesce(new.sent_at, now()); end if;
    if new.state = 'draft' then new.sent_at := null; end if;
    if new.state = 'accepted' then new.accepted_at := now(); new.declined_at := null; end if;
    if new.state = 'declined' then new.declined_at := now(); new.accepted_at := null; end if;
    if new.state = 'sent' and old.state in ('accepted', 'declined') then
      new.accepted_at := null; new.declined_at := null; new.decided_by_name := null; new.decided_ip_hash := null;
    end if;
  end if;
  if old.state in ('accepted', 'declined') and new.state = old.state and (
       new.client_id, new.number, new.issue_date, new.tax_percent, new.tax2_percent, new.discount_percent,
       new.compound_tax, new.purchase_order, new.subject, new.notes
     ) is distinct from (
       old.client_id, old.number, old.issue_date, old.tax_percent, old.tax2_percent, old.discount_percent,
       old.compound_tax, old.purchase_order, old.subject, old.notes
     ) then
    raise exception 'This estimate is %. Return it to sent to change it.', old.state using errcode = 'P0001';
  end if;
  return new;
end
$$;

create function app.estimate_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.document_events (workspace_id, estimate_id, event, member_id)
    values (new.workspace_id, new.id, 'created', app.member_in(new.workspace_id));
    perform app.audit_document(new.workspace_id, 'estimate', new.id, 'create', jsonb_build_object('state', 'draft'));
    return new;
  end if;
  if tg_op = 'DELETE' then
    perform app.audit_document(old.workspace_id, 'estimate', old.id, 'delete', jsonb_build_object('state', old.state));
    return old;
  end if;
  if (new.discount_percent, new.tax_percent, new.tax2_percent, new.compound_tax)
     is distinct from (old.discount_percent, old.tax_percent, old.tax2_percent, old.compound_tax) then
    perform app.recompute_estimate(new.id);
  end if;
  if new.state is distinct from old.state then
    perform app.audit_document(new.workspace_id, 'estimate', new.id, 'state', jsonb_build_object('from', old.state, 'to', new.state));
    if new.state in ('accepted', 'declined') then
      insert into public.document_events (workspace_id, estimate_id, event, member_id, detail)
      values (new.workspace_id, new.id, new.state::text, app.member_in(new.workspace_id),
              case when new.decided_by_name is not null then jsonb_build_object('name', new.decided_by_name) else '{}'::jsonb end);
    elsif new.state = 'draft' then
      insert into public.document_events (workspace_id, estimate_id, event, member_id)
      values (new.workspace_id, new.id, 'draft', app.member_in(new.workspace_id));
    elsif new.state = 'sent' and old.state in ('accepted', 'declined') then
      insert into public.document_events (workspace_id, estimate_id, event, member_id)
      values (new.workspace_id, new.id, 'reopened', app.member_in(new.workspace_id));
    end if;
  end if;
  return new;
end
$$;

revoke execute on function app.estimate_before(), app.estimate_after() from public;

create trigger estimates_before before insert or update on public.estimates
  for each row execute function app.estimate_before();
create trigger estimates_after after insert or update or delete on public.estimates
  for each row execute function app.estimate_after();

create function app.estimate_line_before() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_state public.estimate_state;
begin
  select e.state into v_state from public.estimates e
   where e.id = case when tg_op = 'DELETE' then old.estimate_id else new.estimate_id end;
  if v_state in ('accepted', 'declined') and coalesce(current_setting('app.deletion_op', true), '') <> 'on' then
    raise exception 'This estimate is %. Return it to sent to change its lines.', v_state using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.estimate_id is distinct from old.estimate_id then
    raise exception 'A line cannot move to another estimate.' using errcode = 'P0001';
  end if;
  new.amount_cents := round(new.quantity * new.unit_price_cents);
  if new.amount_cents not between -100000000000 and 100000000000 then
    raise exception 'The amount of a line must be under $1,000,000,000.' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create function app.estimate_line_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return null; end if;
  perform app.recompute_estimate(case when tg_op = 'DELETE' then old.estimate_id else new.estimate_id end);
  return null;
end
$$;

revoke execute on function app.estimate_line_before(), app.estimate_line_after() from public;

create trigger estimate_line_items_before before insert or update or delete on public.estimate_line_items
  for each row execute function app.estimate_line_before();
create trigger estimate_line_items_after after insert or update or delete on public.estimate_line_items
  for each row execute function app.estimate_line_after();

----------------------------------------------------------------------------------------------
-- Billed time entries and expenses
----------------------------------------------------------------------------------------------

-- An entry on an invoice that is not a draft cannot change its date, duration, project, task,
-- person, billable flag, note or times, and cannot be deleted. Removing it from the invoice
-- (deleting its invoice_time_entries row, owners and admins) releases it. Server jobs without a
-- session, the task remap and workspace deletion pass.
create function app.block_billed_entry() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_number text;
begin
  if auth.uid() is null or app.task_remap_on()
     or coalesce(current_setting('app.deletion_op', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  select i.number into v_number
    from public.invoice_time_entries l join public.invoices i on i.id = l.invoice_id
   where l.entry_id = old.id and i.state <> 'draft' and app.module_on(old.workspace_id, 'invoices');
  if v_number is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' or (
       new.entry_date, new.minutes, new.project_id, new.task_id, new.member_id, new.billable, new.note, new.starts_at, new.ends_at
     ) is distinct from (
       old.entry_date, old.minutes, old.project_id, old.task_id, old.member_id, old.billable, old.note, old.starts_at, old.ends_at
     ) then
    raise exception 'This entry is billed on invoice %. An owner or admin can remove it from the invoice first.', v_number
      using errcode = 'P0001', hint = 'entry_invoiced';
  end if;
  return new;
end
$$;

revoke execute on function app.block_billed_entry() from public;

create trigger time_entries_block_billed before update or delete on public.time_entries
  for each row execute function app.block_billed_entry();

-- Expenses: the amount from units for a unit category; the month lock; an expense on an invoice
-- that is not a draft is locked like an entry; who may set the billable flag follows entries.
create function app.expense_before() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  c public.expense_categories%rowtype;
  v_number text;
  v_trusted boolean;
  v_internal boolean;
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    if app.month_is_locked(old.workspace_id, old.spent_date) and auth.uid() is not null
       and (tg_op = 'DELETE' or (new.spent_date, new.amount_cents, new.units, new.project_id, new.category_id, new.member_id, new.billable, new.notes)
            is distinct from (old.spent_date, old.amount_cents, old.units, old.project_id, old.category_id, old.member_id, old.billable, old.notes)) then
      raise exception using message = 'month_locked', detail = 'This month is closed.';
    end if;
    select i.number into v_number from public.invoices i
     where i.id = old.invoice_id and i.state <> 'draft' and app.module_on(old.workspace_id, 'invoices');
    if v_number is not null and auth.uid() is not null
       and (tg_op = 'DELETE' or (new.spent_date, new.amount_cents, new.units, new.project_id, new.category_id, new.member_id, new.billable, new.notes)
            is distinct from (old.spent_date, old.amount_cents, old.units, old.project_id, old.category_id, old.member_id, old.billable, old.notes)) then
      raise exception 'This expense is billed on invoice %. An owner or admin can remove it from the invoice first.', v_number
        using errcode = 'P0001', hint = 'expense_invoiced';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;

  if app.month_is_locked(new.workspace_id, new.spent_date) and auth.uid() is not null
     and (tg_op = 'INSERT' or new.spent_date is distinct from old.spent_date) then
    raise exception using message = 'month_locked', detail = 'This month is closed.';
  end if;
  if exists (select 1 from public.projects p where p.id = new.project_id and p.archived_at is not null)
     and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id) and auth.uid() is not null then
    raise exception using message = 'project_archived', detail = 'This project is archived.';
  end if;

  select * into c from public.expense_categories where id = new.category_id;
  if c.archived_at is not null and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id) then
    raise exception 'This expense category is archived. Choose another category.' using errcode = 'P0001';
  end if;
  if c.unit_name is not null then
    if new.units is null then
      raise exception 'Enter the number of %s.', c.unit_name using errcode = 'P0001';
    end if;
    -- The price is the category's when the expense is added or moved to the category, and stays.
    if tg_op = 'INSERT' or new.category_id is distinct from old.category_id or new.unit_price_cents is null then
      new.unit_price_cents := c.unit_price_cents;
    end if;
    new.amount_cents := round(new.units * new.unit_price_cents);
  else
    new.units := null;
    new.unit_price_cents := null;
  end if;

  -- Who sets the billable flag follows time entries (0048): an owner, an admin, a manager-role
  -- person who manages the project (app.manages_project checks the role and the flag), or a job
  -- without a session. Anyone else gets the default (billable, except on internal and time-off
  -- projects) on insert and on a move to another project, and cannot flip it on update.
  v_trusted := coalesce(auth.uid() is null or app.role_in(new.workspace_id) in ('owner', 'admin') or app.manages_project(new.project_id), false);
  select p.type in ('internal', 'time_off') into v_internal from public.projects p where p.id = new.project_id;
  if tg_op = 'INSERT' then
    if not v_trusted or new.billable is null then new.billable := not coalesce(v_internal, false); end if;
  elsif new.project_id is distinct from old.project_id then
    if not (v_trusted and new.billable is distinct from old.billable) then new.billable := not coalesce(v_internal, false); end if;
  elsif new.billable is distinct from old.billable and not v_trusted then
    new.billable := old.billable;
  end if;
  if coalesce(v_internal, false) then new.billable := false; end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.created_by := app.member_in(new.workspace_id); end if;
    new.invoice_id := null;
    new.invoice_line_item_id := null;
  else
    new.updated_at := now();
    if not v_trusted and new.member_id is distinct from old.member_id then
      raise exception 'Only an owner, an admin or the project''s manager can move an expense to another person.' using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;

revoke execute on function app.expense_before() from public;

create trigger expenses_before before insert or update or delete on public.expenses
  for each row execute function app.expense_before();

----------------------------------------------------------------------------------------------
-- Row-level security and privileges
----------------------------------------------------------------------------------------------

alter table public.workspace_billing_settings enable row level security;
alter table public.client_contacts enable row level security;
alter table public.item_categories enable row level security;
alter table public.expense_categories enable row level security;
alter table public.recurring_invoices enable row level security;
alter table public.estimates enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_line_items enable row level security;
alter table public.invoice_time_entries enable row level security;
alter table public.invoice_payments enable row level security;
alter table public.estimate_line_items enable row level security;
alter table public.document_messages enable row level security;
alter table public.document_events enable row level security;
alter table public.expenses enable row level security;

revoke all on public.workspace_billing_settings, public.client_contacts, public.item_categories,
  public.expense_categories, public.recurring_invoices, public.estimates, public.invoices,
  public.invoice_line_items, public.invoice_time_entries, public.invoice_payments,
  public.estimate_line_items, public.document_messages, public.document_events, public.expenses
  from anon, authenticated;
grant all on public.workspace_billing_settings, public.client_contacts, public.item_categories,
  public.expense_categories, public.recurring_invoices, public.estimates, public.invoices,
  public.invoice_line_items, public.invoice_time_entries, public.invoice_payments,
  public.estimate_line_items, public.document_messages, public.document_events, public.expenses
  to service_role;

-- Settings: owner and admin.
grant select, update on public.workspace_billing_settings to authenticated;
revoke update (workspace_id, invoice_next_number, estimate_next_number) on public.workspace_billing_settings from authenticated;
grant update (invoice_next_number, estimate_next_number) on public.workspace_billing_settings to authenticated;
create policy workspace_billing_settings_select on public.workspace_billing_settings for select to authenticated
  using (app.is_billing_admin(workspace_id));
create policy workspace_billing_settings_update on public.workspace_billing_settings for update to authenticated
  using (app.is_billing_admin(workspace_id)) with check (app.is_billing_admin(workspace_id));

-- Contacts: owner, admin and manager (as clients).
grant select, insert, delete on public.client_contacts to authenticated;
grant update (name, email, title, phone) on public.client_contacts to authenticated;
create policy client_contacts_select on public.client_contacts for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin', 'manager'));
create policy client_contacts_insert on public.client_contacts for insert to authenticated
  with check (app.role_in(workspace_id) in ('owner', 'admin', 'manager'));
create policy client_contacts_update on public.client_contacts for update to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin', 'manager'))
  with check (app.role_in(workspace_id) in ('owner', 'admin', 'manager'));
create policy client_contacts_delete on public.client_contacts for delete to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin', 'manager'));

-- Item categories: read by whoever reads documents; written by owner and admin.
grant select, insert, delete on public.item_categories to authenticated;
grant update (name, for_invoices, for_estimates, use_for_time, use_for_expenses, archived_at) on public.item_categories to authenticated;
create policy item_categories_select on public.item_categories for select to authenticated
  using (app.is_billing_admin(workspace_id) or app.manager_reads_documents(workspace_id));
create policy item_categories_write on public.item_categories for insert to authenticated
  with check (app.is_billing_admin(workspace_id));
create policy item_categories_update on public.item_categories for update to authenticated
  using (app.is_billing_admin(workspace_id)) with check (app.is_billing_admin(workspace_id));
create policy item_categories_delete on public.item_categories for delete to authenticated
  using (app.is_billing_admin(workspace_id));

-- Expense categories: every member reads (to add an expense); owner and admin write.
grant select, insert, delete on public.expense_categories to authenticated;
grant update (name, unit_name, unit_price_cents, archived_at) on public.expense_categories to authenticated;
create policy expense_categories_select on public.expense_categories for select to authenticated
  using (app.role_in(workspace_id) is not null);
create policy expense_categories_insert on public.expense_categories for insert to authenticated
  with check (app.is_billing_admin(workspace_id));
create policy expense_categories_update on public.expense_categories for update to authenticated
  using (app.is_billing_admin(workspace_id)) with check (app.is_billing_admin(workspace_id));
create policy expense_categories_delete on public.expense_categories for delete to authenticated
  using (app.is_billing_admin(workspace_id));

-- Recurring schedules: owner and admin.
grant select, insert, delete on public.recurring_invoices to authenticated;
grant update (frequency, every_weeks, anchor_on, next_on, ends_on, auto_send, recipients, active, template_invoice_id, updated_at)
  on public.recurring_invoices to authenticated;
create policy recurring_invoices_all on public.recurring_invoices for all to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices'))) with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));

-- Invoices: every column but the token, which the API role never selects.
grant select (
  id, workspace_id, client_id, number, purchase_order, subject, notes, issue_date, due_date, payment_term,
  currency, tax_percent, tax2_percent, discount_percent, compound_tax, subtotal_cents, discount_cents,
  tax_cents, tax2_cents, total_cents, paid_cents, due_cents, state, kind, period_start, period_end,
  estimate_id, recurring_id, sent_at, paid_at, paid_date, closed_at, first_viewed_at, last_viewed_at,
  view_count, reminder_days, reminder_sent_at, thank_you, thank_you_sent_at, created_by, created_at, updated_at
) on public.invoices to authenticated;
grant insert (
  workspace_id, client_id, number, purchase_order, subject, notes, issue_date, due_date, payment_term,
  tax_percent, tax2_percent, discount_percent, compound_tax, kind, period_start, period_end, estimate_id,
  recurring_id, reminder_days, thank_you
) on public.invoices to authenticated;
grant update (
  client_id, number, purchase_order, subject, notes, issue_date, due_date, payment_term, tax_percent,
  tax2_percent, discount_percent, compound_tax, period_start, period_end, state, reminder_days, thank_you
) on public.invoices to authenticated;
grant delete on public.invoices to authenticated;
create policy invoices_select on public.invoices for select to authenticated
  using (app.can_read_invoice(workspace_id, id));
create policy invoices_insert on public.invoices for insert to authenticated
  with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));
create policy invoices_update on public.invoices for update to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices'))) with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));
create policy invoices_delete on public.invoices for delete to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));

grant select, delete on public.invoice_line_items to authenticated;
grant insert (workspace_id, invoice_id, position, category_id, kind, description, quantity, unit_price_cents, taxed, taxed2, project_id, revenue_month, source)
  on public.invoice_line_items to authenticated;
grant update (position, category_id, kind, description, quantity, unit_price_cents, taxed, taxed2, project_id, revenue_month)
  on public.invoice_line_items to authenticated;
create policy invoice_line_items_select on public.invoice_line_items for select to authenticated
  using (app.can_read_invoice(workspace_id, invoice_id));
create policy invoice_line_items_insert on public.invoice_line_items for insert to authenticated
  with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));
create policy invoice_line_items_update on public.invoice_line_items for update to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices'))) with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));
create policy invoice_line_items_delete on public.invoice_line_items for delete to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));

-- Placing entries on an invoice goes through public.create_invoice_from_time and
-- public.place_on_invoice; owners and admins remove one by deleting its row.
grant select, delete on public.invoice_time_entries to authenticated;
create policy invoice_time_entries_select on public.invoice_time_entries for select to authenticated
  using (app.can_read_invoice(workspace_id, invoice_id));
create policy invoice_time_entries_delete on public.invoice_time_entries for delete to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));

grant select, delete on public.invoice_payments to authenticated;
grant insert (workspace_id, invoice_id, amount_cents, paid_date, note) on public.invoice_payments to authenticated;
create policy invoice_payments_select on public.invoice_payments for select to authenticated
  using (app.can_read_invoice(workspace_id, invoice_id));
create policy invoice_payments_insert on public.invoice_payments for insert to authenticated
  with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));
create policy invoice_payments_delete on public.invoice_payments for delete to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'invoices')));

grant select (
  id, workspace_id, client_id, project_id, number, purchase_order, subject, notes, issue_date, currency,
  tax_percent, tax2_percent, discount_percent, compound_tax, subtotal_cents, discount_cents, tax_cents,
  tax2_cents, total_cents, state, sent_at, accepted_at, declined_at, decided_by_name, first_viewed_at,
  last_viewed_at, view_count, invoice_id, created_by, created_at, updated_at
) on public.estimates to authenticated;
grant insert (
  workspace_id, client_id, project_id, number, purchase_order, subject, notes, issue_date, tax_percent,
  tax2_percent, discount_percent, compound_tax
) on public.estimates to authenticated;
grant update (
  client_id, project_id, number, purchase_order, subject, notes, issue_date, tax_percent, tax2_percent,
  discount_percent, compound_tax, state, invoice_id
) on public.estimates to authenticated;
grant delete on public.estimates to authenticated;
create policy estimates_select on public.estimates for select to authenticated
  using (app.can_read_estimate(workspace_id, id));
create policy estimates_insert on public.estimates for insert to authenticated
  with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates')));
create policy estimates_update on public.estimates for update to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates'))) with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates')));
create policy estimates_delete on public.estimates for delete to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates')));

grant select, delete on public.estimate_line_items to authenticated;
grant insert (workspace_id, estimate_id, position, category_id, kind, description, quantity, unit_price_cents, taxed, taxed2)
  on public.estimate_line_items to authenticated;
grant update (position, category_id, kind, description, quantity, unit_price_cents, taxed, taxed2)
  on public.estimate_line_items to authenticated;
create policy estimate_line_items_select on public.estimate_line_items for select to authenticated
  using (app.can_read_estimate(workspace_id, estimate_id));
create policy estimate_line_items_insert on public.estimate_line_items for insert to authenticated
  with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates')));
create policy estimate_line_items_update on public.estimate_line_items for update to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates'))) with check ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates')));
create policy estimate_line_items_delete on public.estimate_line_items for delete to authenticated
  using ((app.is_billing_admin(workspace_id) and app.module_on(workspace_id, 'estimates')));

-- Messages and events: read with their document; written by the server functions only.
grant select on public.document_messages, public.document_events to authenticated;
create policy document_messages_select on public.document_messages for select to authenticated
  using (case when invoice_id is not null then app.can_read_invoice(workspace_id, invoice_id)
              else app.can_read_estimate(workspace_id, estimate_id) end);
create policy document_events_select on public.document_events for select to authenticated
  using (case when invoice_id is not null then app.can_read_invoice(workspace_id, invoice_id)
              else app.can_read_estimate(workspace_id, estimate_id) end);

-- Expenses: a person's own; a manager's projects; owner and admin all. The receipt and the
-- invoice columns are written by the server only.
grant select, delete on public.expenses to authenticated;
grant insert (workspace_id, member_id, project_id, category_id, spent_date, units, amount_cents, notes, billable)
  on public.expenses to authenticated;
grant update (member_id, project_id, category_id, spent_date, units, amount_cents, notes, billable)
  on public.expenses to authenticated;
create policy expenses_select on public.expenses for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or member_id = app.member_in(workspace_id)
    or app.manages_project(project_id)
  );
create policy expenses_insert on public.expenses for insert to authenticated
  with check (
    app.module_on(workspace_id, 'expenses') and (
      app.role_in(workspace_id) in ('owner', 'admin')
      or (member_id = app.member_in(workspace_id) and app.can_log_to(project_id))
      or app.manages_project(project_id)
    )
  );
create policy expenses_update on public.expenses for update to authenticated
  using (
    app.module_on(workspace_id, 'expenses') and (
      app.role_in(workspace_id) in ('owner', 'admin')
      or member_id = app.member_in(workspace_id)
      or app.manages_project(project_id)
    )
  )
  with check (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (member_id = app.member_in(workspace_id) and app.can_log_to(project_id))
    or app.manages_project(project_id)
  );
create policy expenses_delete on public.expenses for delete to authenticated
  using (
    app.module_on(workspace_id, 'expenses') and (
      app.role_in(workspace_id) in ('owner', 'admin')
      or member_id = app.member_in(workspace_id)
      or app.manages_project(project_id)
    )
  );

----------------------------------------------------------------------------------------------
-- Guards on every new table: the workspace-move guard and the read-only trigger of a workspace
-- scheduled for deletion (the deletion test checks both on each workspace table).
----------------------------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'workspace_billing_settings', 'client_contacts', 'item_categories', 'expense_categories',
    'recurring_invoices', 'estimates', 'invoices', 'invoice_line_items', 'invoice_time_entries',
    'invoice_payments', 'estimate_line_items', 'document_messages', 'document_events', 'expenses'
  ] loop
    execute format(
      'create trigger block_workspace_move before update of workspace_id on public.%I
         for each row execute function app.block_workspace_move()', t);
    execute format(
      'create trigger block_pending_deletion before insert or update or delete on public.%I
         for each row execute function app.block_pending_deletion()', t);
  end loop;
end;
$$;

----------------------------------------------------------------------------------------------
-- Functions the server calls
----------------------------------------------------------------------------------------------

-- Places entries and expenses on an invoice in one step. p_entries: [{entry_id, line_item_id}];
-- p_expenses: [{expense_id, line_item_id}]. Each must be billable, not on another invoice, in
-- the invoice's workspace, and on a project of the invoice's client; the line must belong to
-- the invoice. Owner and admin. Returns the number placed.
create function public.place_on_invoice(p_invoice uuid, p_entries jsonb, p_expenses jsonb) returns integer
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v public.invoices%rowtype;
  v_count integer := 0;
  v_n integer;
begin
  select * into v from public.invoices where id = p_invoice;
  if not found or not app.is_billing_admin(v.workspace_id) then
    raise exception 'Only an owner or admin can change invoices.' using errcode = '42501';
  end if;
  perform app.require_module(v.workspace_id, 'invoices');
  if v.state in ('paid', 'closed') then
    raise exception 'This invoice is %. Reopen it to change it.', v.state using errcode = 'P0001';
  end if;

  insert into public.invoice_time_entries (entry_id, workspace_id, invoice_id, line_item_id)
  select (x ->> 'entry_id')::uuid, v.workspace_id, v.id, (x ->> 'line_item_id')::uuid
    from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) x
    join public.time_entries e on e.id = (x ->> 'entry_id')::uuid and e.workspace_id = v.workspace_id and e.billable
    join public.projects p on p.id = e.project_id and p.client_id = v.client_id
    join public.invoice_line_items l on l.id = (x ->> 'line_item_id')::uuid and l.invoice_id = v.id;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(coalesce(p_entries, '[]'::jsonb)) then
    raise exception 'Some of these entries are not billable, belong to another client or are on another invoice. Reload and try again.'
      using errcode = 'P0001';
  end if;
  v_count := v_n;

  update public.expenses x set invoice_id = v.id, invoice_line_item_id = (j ->> 'line_item_id')::uuid
    from jsonb_array_elements(coalesce(p_expenses, '[]'::jsonb)) j, public.projects p, public.invoice_line_items l
   where x.id = (j ->> 'expense_id')::uuid and x.workspace_id = v.workspace_id and x.billable
     and x.invoice_id is null and p.id = x.project_id and p.client_id = v.client_id
     and l.id = (j ->> 'line_item_id')::uuid and l.invoice_id = v.id;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(coalesce(p_expenses, '[]'::jsonb)) then
    raise exception 'Some of these expenses are not billable, belong to another client or are on another invoice. Reload and try again.'
      using errcode = 'P0001';
  end if;
  return v_count + v_n;
end
$$;

-- Creates an invoice with its lines, and places entries and expenses on those lines, in one
-- transaction. Runs as the caller, so the policies decide (owner or admin, Invoices on).
-- p: {client_id, number, issue_date, due_date, payment_term, purchase_order, subject, notes,
--     tax_percent, tax2_percent, discount_percent, compound_tax, kind, period_start, period_end,
--     estimate_id, recurring_id, reminder_days, thank_you,
--     lines: [{category_id, kind, description, quantity, unit_price_cents, taxed, taxed2,
--              project_id, revenue_month, source, entry_ids: [], expense_ids: []}]}
create function public.create_invoice(p_ws uuid, p jsonb) returns uuid
  language plpgsql volatile security invoker set search_path = ''
as $$
declare
  v_id uuid;
  v_line uuid;
  l jsonb;
  i integer := 0;
  v_entries jsonb := '[]'::jsonb;
  v_expenses jsonb := '[]'::jsonb;
begin
  perform app.require_module(p_ws, 'invoices');
  insert into public.invoices (
    workspace_id, client_id, number, issue_date, due_date, payment_term, purchase_order, subject, notes,
    tax_percent, tax2_percent, discount_percent, compound_tax, kind, period_start, period_end, estimate_id,
    recurring_id, reminder_days, thank_you)
  values (
    p_ws, (p ->> 'client_id')::uuid, coalesce(p ->> 'number', ''), (p ->> 'issue_date')::date, (p ->> 'due_date')::date,
    coalesce(p ->> 'payment_term', 'net_30'), coalesce(p ->> 'purchase_order', ''), coalesce(p ->> 'subject', ''),
    coalesce(p ->> 'notes', ''), (p ->> 'tax_percent')::numeric, (p ->> 'tax2_percent')::numeric,
    (p ->> 'discount_percent')::numeric, coalesce((p ->> 'compound_tax')::boolean, false),
    coalesce(p ->> 'kind', 'free_form'), (p ->> 'period_start')::date, (p ->> 'period_end')::date,
    (p ->> 'estimate_id')::uuid, (p ->> 'recurring_id')::uuid, (p ->> 'reminder_days')::smallint,
    coalesce((p ->> 'thank_you')::boolean, false))
  returning id into v_id;

  for l in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) loop
    insert into public.invoice_line_items (
      workspace_id, invoice_id, position, category_id, kind, description, quantity, unit_price_cents,
      taxed, taxed2, project_id, revenue_month, source)
    values (
      p_ws, v_id, i, (l ->> 'category_id')::uuid, coalesce(nullif(l ->> 'kind', ''), 'Service'),
      coalesce(l ->> 'description', ''), coalesce((l ->> 'quantity')::numeric, 1),
      coalesce((l ->> 'unit_price_cents')::numeric, 0), coalesce((l ->> 'taxed')::boolean, false),
      coalesce((l ->> 'taxed2')::boolean, false), (l ->> 'project_id')::uuid, (l ->> 'revenue_month')::date,
      coalesce(l ->> 'source', 'manual'))
    returning id into v_line;
    v_entries := v_entries || coalesce((select jsonb_agg(jsonb_build_object('entry_id', e, 'line_item_id', v_line))
      from jsonb_array_elements_text(coalesce(l -> 'entry_ids', '[]'::jsonb)) e), '[]'::jsonb);
    v_expenses := v_expenses || coalesce((select jsonb_agg(jsonb_build_object('expense_id', x, 'line_item_id', v_line))
      from jsonb_array_elements_text(coalesce(l -> 'expense_ids', '[]'::jsonb)) x), '[]'::jsonb);
    i := i + 1;
  end loop;
  if jsonb_array_length(v_entries) > 0 or jsonb_array_length(v_expenses) > 0 then
    perform public.place_on_invoice(v_id, v_entries, v_expenses);
  end if;
  return v_id;
end
$$;

-- Replaces a document's lines with p_lines in one transaction: lines with an id are updated,
-- lines without one are added, and lines left out are deleted (their entries are released).
-- Positions follow the order given. Runs as the caller.
create function public.save_document_lines(p_kind text, p_id uuid, p_lines jsonb) returns void
  language plpgsql volatile security invoker set search_path = ''
as $$
declare
  l jsonb;
  i integer := 0;
  v_ws uuid;
  v_keep uuid[];
begin
  if p_kind = 'invoice' then
    select workspace_id into v_ws from public.invoices where id = p_id;
  else
    select workspace_id into v_ws from public.estimates where id = p_id;
  end if;
  if v_ws is null then
    raise exception 'That record no longer exists. Reload the page.' using errcode = 'P0001';
  end if;
  perform app.require_module(v_ws, p_kind || 's');
  if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) > 200 then
    raise exception 'An invoice or estimate can have at most 200 lines.' using errcode = 'P0001';
  end if;
  select coalesce(array_agg((x ->> 'id')::uuid), '{}') into v_keep
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where x ->> 'id' is not null;
  if p_kind = 'invoice' then
    delete from public.invoice_line_items where invoice_id = p_id and not (id = any (v_keep));
  else
    delete from public.estimate_line_items where estimate_id = p_id and not (id = any (v_keep));
  end if;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    if p_kind = 'invoice' then
      if l ->> 'id' is not null then
        update public.invoice_line_items set position = i, category_id = (l ->> 'category_id')::uuid,
          kind = coalesce(nullif(l ->> 'kind', ''), 'Service'), description = coalesce(l ->> 'description', ''),
          quantity = (l ->> 'quantity')::numeric, unit_price_cents = (l ->> 'unit_price_cents')::numeric,
          taxed = coalesce((l ->> 'taxed')::boolean, false), taxed2 = coalesce((l ->> 'taxed2')::boolean, false),
          project_id = (l ->> 'project_id')::uuid,
          revenue_month = case when l ->> 'project_id' is null then null else coalesce((l ->> 'revenue_month')::date, revenue_month) end
        where id = (l ->> 'id')::uuid and invoice_id = p_id
          and (position, category_id, kind, description, quantity, unit_price_cents, taxed, taxed2, project_id, revenue_month)
              is distinct from (i, (l ->> 'category_id')::uuid, coalesce(nullif(l ->> 'kind', ''), 'Service'), coalesce(l ->> 'description', ''),
                (l ->> 'quantity')::numeric, (l ->> 'unit_price_cents')::numeric, coalesce((l ->> 'taxed')::boolean, false),
                coalesce((l ->> 'taxed2')::boolean, false), (l ->> 'project_id')::uuid,
                case when l ->> 'project_id' is null then null else coalesce((l ->> 'revenue_month')::date, revenue_month) end);
      else
        insert into public.invoice_line_items (workspace_id, invoice_id, position, category_id, kind, description, quantity,
          unit_price_cents, taxed, taxed2, project_id, revenue_month, source)
        values (v_ws, p_id, i, (l ->> 'category_id')::uuid, coalesce(nullif(l ->> 'kind', ''), 'Service'),
          coalesce(l ->> 'description', ''), (l ->> 'quantity')::numeric, (l ->> 'unit_price_cents')::numeric,
          coalesce((l ->> 'taxed')::boolean, false), coalesce((l ->> 'taxed2')::boolean, false),
          (l ->> 'project_id')::uuid, (l ->> 'revenue_month')::date, 'manual');
      end if;
    else
      if l ->> 'id' is not null then
        update public.estimate_line_items set position = i, category_id = (l ->> 'category_id')::uuid,
          kind = coalesce(nullif(l ->> 'kind', ''), 'Service'), description = coalesce(l ->> 'description', ''),
          quantity = (l ->> 'quantity')::numeric, unit_price_cents = (l ->> 'unit_price_cents')::numeric,
          taxed = coalesce((l ->> 'taxed')::boolean, false), taxed2 = coalesce((l ->> 'taxed2')::boolean, false)
        where id = (l ->> 'id')::uuid and estimate_id = p_id;
      else
        insert into public.estimate_line_items (workspace_id, estimate_id, position, category_id, kind, description,
          quantity, unit_price_cents, taxed, taxed2)
        values (v_ws, p_id, i, (l ->> 'category_id')::uuid, coalesce(nullif(l ->> 'kind', ''), 'Service'),
          coalesce(l ->> 'description', ''), (l ->> 'quantity')::numeric, (l ->> 'unit_price_cents')::numeric,
          coalesce((l ->> 'taxed')::boolean, false), coalesce((l ->> 'taxed2')::boolean, false));
      end if;
    end if;
    i := i + 1;
  end loop;
end
$$;

-- Turns an accepted estimate into a draft invoice with the same lines, and links them. Runs as
-- the caller: owner or admin, with Invoices and Estimates on.
create function public.convert_estimate(p_estimate uuid, p_issue_date date, p_due_date date, p_project uuid default null) returns uuid
  language plpgsql volatile security invoker set search_path = ''
as $$
declare
  e record;
  v_id uuid;
begin
  select * into e from public.estimates where id = p_estimate;
  if not found then
    raise exception 'That estimate no longer exists. Reload the page.' using errcode = 'P0001';
  end if;
  perform app.require_module(e.workspace_id, 'invoices');
  perform app.require_module(e.workspace_id, 'estimates');
  if e.state <> 'accepted' then
    raise exception 'Only an accepted estimate can become an invoice.' using errcode = 'P0001';
  end if;
  if e.invoice_id is not null then
    raise exception 'This estimate already has an invoice.' using errcode = 'P0001';
  end if;
  insert into public.invoices (workspace_id, client_id, number, issue_date, due_date, payment_term, purchase_order,
    subject, notes, tax_percent, tax2_percent, discount_percent, compound_tax, kind, estimate_id)
  values (e.workspace_id, e.client_id, '', p_issue_date, p_due_date, 'custom', e.purchase_order, e.subject, e.notes,
    e.tax_percent, e.tax2_percent, e.discount_percent, e.compound_tax, 'estimate', e.id)
  returning id into v_id;
  insert into public.invoice_line_items (workspace_id, invoice_id, position, category_id, kind, description, quantity,
    unit_price_cents, taxed, taxed2, project_id, revenue_month, source)
  select l.workspace_id, v_id, l.position, l.category_id, l.kind, l.description, l.quantity, l.unit_price_cents,
    l.taxed, l.taxed2, coalesce(p_project, e.project_id), case when coalesce(p_project, e.project_id) is not null then date_trunc('month', p_issue_date)::date end,
    'estimate'
    from public.estimate_line_items l where l.estimate_id = e.id;
  update public.estimates set invoice_id = v_id where id = e.id;
  insert into public.document_events (workspace_id, estimate_id, event, member_id, detail)
  values (e.workspace_id, e.id, 'converted', app.member_in(e.workspace_id), jsonb_build_object('invoice_id', v_id));
  return v_id;
end
$$;

-- Billable time on no invoice for an invoice from tracked time: each entry with its stored
-- billable rate, task and person. Runs as the caller (time_entry_money is owner and admin only).
create function public.uninvoiced_entries(p_ws uuid, p_projects uuid[], p_from date, p_to date)
  returns table (id uuid, project_id uuid, project_name text, task_name text, member_name text,
                 entry_date date, minutes integer, rate_cents integer, note text)
  language sql stable security invoker set search_path = ''
as $$
  select e.id, e.project_id, p.name, t.name, coalesce(nullif(m.name, ''), 'Removed person'), e.entry_date, e.minutes,
    tm.billable_rate_cents, e.note
    from public.time_entries e
    join public.projects p on p.id = e.project_id
    join public.tasks t on t.id = e.task_id
    join public.members m on m.id = e.member_id
    join public.time_entry_money tm on tm.entry_id = e.id
   where e.workspace_id = p_ws and e.project_id = any (p_projects) and e.billable
     and e.entry_date between p_from and p_to
     and not exists (select 1 from public.invoice_time_entries l where l.entry_id = e.id)
   order by e.entry_date, e.created_at
$$;

create function public.uninvoiced_expenses(p_ws uuid, p_projects uuid[], p_from date, p_to date)
  returns table (id uuid, project_id uuid, project_name text, category_name text, member_name text,
                 spent_date date, amount_cents bigint, notes text)
  language sql stable security invoker set search_path = ''
as $$
  select x.id, x.project_id, p.name, c.name, coalesce(nullif(m.name, ''), 'Removed person'), x.spent_date, x.amount_cents, x.notes
    from public.expenses x
    join public.projects p on p.id = x.project_id
    join public.expense_categories c on c.id = x.category_id
    join public.members m on m.id = x.member_id
   where x.workspace_id = p_ws and x.project_id = any (p_projects) and x.billable and x.invoice_id is null
     and x.spent_date between p_from and p_to and app.module_on(p_ws, 'expenses')
   order by x.spent_date, x.created_at
$$;

-- Removes one expense from its invoice. Owner and admin.
create function public.remove_expense_from_invoice(p_expense uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
begin
  select x.workspace_id into v_ws from public.expenses x where x.id = p_expense;
  if v_ws is null or not app.is_billing_admin(v_ws) then
    raise exception 'Only an owner or admin can change invoices.' using errcode = '42501';
  end if;
  perform app.require_module(v_ws, 'invoices');
  update public.expenses set invoice_id = null, invoice_line_item_id = null where id = p_expense;
end
$$;

-- Deletes an invoice. A draft: owner or admin. A sent invoice: owner or admin who typed its
-- number to confirm. Entries and expenses on it are released.
create function public.delete_invoice(p_invoice uuid, p_confirm text default null) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v public.invoices%rowtype;
begin
  select * into v from public.invoices where id = p_invoice;
  if not found or not app.is_billing_admin(v.workspace_id) then
    raise exception 'Only an owner or admin can delete invoices.' using errcode = '42501';
  end if;
  perform app.require_module(v.workspace_id, 'invoices');
  if v.state <> 'draft' and lower(btrim(coalesce(p_confirm, ''))) <> lower(v.number) then
    raise exception 'Type the invoice number to delete a sent invoice.' using errcode = 'P0001';
  end if;
  update public.expenses set invoice_id = null, invoice_line_item_id = null where invoice_id = v.id;
  perform set_config('app.invoice_delete_confirmed', v.id::text, true);
  delete from public.invoices where id = v.id;
  perform set_config('app.invoice_delete_confirmed', '', true);
end
$$;

-- The public link token of a document, for owners and admins (Copy link, sending).
create function public.document_token(p_kind text, p_id uuid) returns text
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_token text;
begin
  if p_kind = 'invoice' then
    select i.workspace_id, i.public_token into v_ws, v_token from public.invoices i where i.id = p_id;
  elsif p_kind = 'estimate' then
    select e.workspace_id, e.public_token into v_ws, v_token from public.estimates e where e.id = p_id;
  end if;
  if v_ws is null or not app.is_billing_admin(v_ws) then
    raise exception 'Only an owner or admin can share this.' using errcode = '42501';
  end if;
  perform app.require_module(v_ws, p_kind || 's');
  return v_token;
end
$$;

-- A new token: the old link stops working. Owner and admin.
create function public.rotate_document_token(p_kind text, p_id uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
begin
  if p_kind = 'invoice' then
    select i.workspace_id into v_ws from public.invoices i where i.id = p_id;
  else
    select e.workspace_id into v_ws from public.estimates e where e.id = p_id;
  end if;
  if v_ws is null or not app.is_billing_admin(v_ws) then
    raise exception 'Only an owner or admin can change this.' using errcode = '42501';
  end if;
  perform app.require_module(v_ws, p_kind || 's');
  if p_kind = 'invoice' then
    update public.invoices set public_token = app.new_document_token() where id = p_id;
  else
    update public.estimates set public_token = app.new_document_token() where id = p_id;
  end if;
end
$$;

-- Marks a draft invoice or estimate as sent without an email (it went another way).
create function public.mark_document_sent(p_kind text, p_id uuid) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
begin
  if p_kind = 'invoice' then
    select i.workspace_id into v_ws from public.invoices i where i.id = p_id and i.state = 'draft';
  else
    select e.workspace_id into v_ws from public.estimates e where e.id = p_id and e.state = 'draft';
  end if;
  if v_ws is null then
    raise exception 'Only a draft can be marked as sent.' using errcode = 'P0001';
  end if;
  if not app.is_billing_admin(v_ws) then
    raise exception 'Only an owner or admin can change this.' using errcode = '42501';
  end if;
  perform app.require_module(v_ws, p_kind || 's');
  if p_kind = 'invoice' then
    update public.invoices set state = 'open' where id = p_id;
    insert into public.document_events (workspace_id, invoice_id, event, member_id) values (v_ws, p_id, 'marked_sent', app.member_in(v_ws));
  else
    update public.estimates set state = 'sent' where id = p_id;
    insert into public.document_events (workspace_id, estimate_id, event, member_id) values (v_ws, p_id, 'marked_sent', app.member_in(v_ws));
  end if;
end
$$;

-- The installation's daily limit on document emails, in recipients over 24 hours, kept where
-- the API role cannot read or write it. The server copies DOCUMENT_EMAILS_PER_DAY into it with
-- public.sync_document_send_limit (service role) before its jobs run; 300 until then.
alter table app.install_settings add column document_emails_per_day integer not null default 300
  check (document_emails_per_day between 0 and 100000);

create function public.sync_document_send_limit(p_limit integer) returns void
  language sql volatile security definer set search_path = ''
as $$
  update app.install_settings set document_emails_per_day = greatest(0, least(coalesce(p_limit, 300), 100000)) where id
$$;

revoke execute on function public.sync_document_send_limit(integer) from public, anon, authenticated;

-- The checks every send shares: the document is in this workspace and in a state that can be
-- sent this way, the recipients are 1 to 10 plain addresses, each a saved contact of the
-- document's client or marked {"typed": true} by the person sending, subject and body within
-- their lengths, and both daily limits hold. Returns 'ok' or the refusal. Callers hold the lock.
create function app.check_document_send(
  p_ws uuid, p_kind text, p_id uuid, p_message_kind text, p_recipients jsonb, p_subject text, p_body text,
  p_extra integer
) returns text
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_state text;
  v_client uuid;
  v_count integer;
  v_limit integer;
  r jsonb;
begin
  if p_kind = 'invoice' then
    select i.state::text, i.client_id into v_state, v_client from public.invoices i where i.id = p_id and i.workspace_id = p_ws;
  elsif p_kind = 'estimate' then
    select e.state::text, e.client_id into v_state, v_client from public.estimates e where e.id = p_id and e.workspace_id = p_ws;
  end if;
  if v_state is null then return 'missing'; end if;
  if not coalesce(
       (p_kind = 'invoice' and p_message_kind = 'send' and v_state in ('draft', 'open'))
    or (p_kind = 'invoice' and p_message_kind = 'reminder' and v_state = 'open')
    or (p_kind = 'invoice' and p_message_kind = 'thank_you' and v_state = 'paid')
    or (p_kind = 'estimate' and p_message_kind = 'send' and v_state in ('draft', 'sent')), false) then
    return 'state';
  end if;
  if p_recipients is null or jsonb_typeof(p_recipients) <> 'array'
     or jsonb_array_length(p_recipients) not between 1 and 10 then
    return 'recipients';
  end if;
  for r in select * from jsonb_array_elements(p_recipients) loop
    if jsonb_typeof(r) <> 'object' or jsonb_typeof(r -> 'email') <> 'string'
       or length(r ->> 'email') not between 3 and 254
       or (r ->> 'email') !~ '^[^@\s<>",;()\[\]\\]+@[^@\s<>",;()\[\]\\]+\.[^@\s<>",;()\[\]\\]+$'
       or length(coalesce(r ->> 'name', '')) > 120 then
      return 'recipients';
    end if;
    if not coalesce((r ->> 'typed')::boolean, false) and not exists (
      select 1 from public.client_contacts c where c.client_id = v_client and lower(c.email::text) = lower(r ->> 'email')) then
      return 'recipients';
    end if;
  end loop;
  if p_subject is null or length(p_subject) not between 1 and 200 or p_body is null or length(p_body) not between 1 and 5000 then
    return 'text';
  end if;
  v_count := jsonb_array_length(p_recipients) + coalesce(p_extra, 0);
  select coalesce(s.daily_send_limit, 50) into v_limit from public.workspace_billing_settings s where s.workspace_id = p_ws;
  if (select coalesce(sum(jsonb_array_length(m.recipients) + case when m.send_me_a_copy then 1 else 0 end), 0)
        from public.document_messages m
       where m.workspace_id = p_ws and m.status <> 'failed' and m.created_at > now() - interval '24 hours') + v_count > coalesce(v_limit, 50) then
    return 'workspace';
  end if;
  if (select coalesce(sum(jsonb_array_length(m.recipients) + case when m.send_me_a_copy then 1 else 0 end), 0)
        from public.document_messages m
       where m.status <> 'failed' and m.created_at > now() - interval '24 hours') + v_count
     > coalesce((select s.document_emails_per_day from app.install_settings s where s.id), 300) then
    return 'installation';
  end if;
  return 'ok';
end
$$;

revoke execute on function app.check_document_send(uuid, text, uuid, text, jsonb, text, text, integer) from public;

-- Reserves a send for the signed-in person: owner or admin of the document's workspace, with the
-- module on; every other check is app.check_document_send, under one lock. Records the message
-- as 'sending' and returns its id, or a refusal: 'missing', 'state', 'recipients', 'text',
-- 'workspace' or 'installation'. No limit, workspace or member comes from the caller.
create function public.reserve_document_send(
  p_kind text, p_id uuid, p_message_kind text, p_recipients jsonb, p_subject text, p_body text,
  p_attach_pdf boolean, p_send_me_a_copy boolean
) returns table (id uuid, refusal text)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_check text;
  v_id uuid;
begin
  if p_kind = 'invoice' then
    select i.workspace_id into v_ws from public.invoices i where i.id = p_id;
  elsif p_kind = 'estimate' then
    select e.workspace_id into v_ws from public.estimates e where e.id = p_id;
  end if;
  if v_ws is null or not app.is_billing_admin(v_ws) then
    raise exception 'Only an owner or admin can send this.' using errcode = '42501';
  end if;
  perform app.require_module(v_ws, p_kind || 's');
  if p_message_kind not in ('send', 'reminder', 'thank_you') then
    return query select null::uuid, 'state'::text;
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('document_messages'));
  v_check := app.check_document_send(v_ws, p_kind, p_id, p_message_kind, p_recipients, p_subject, p_body,
    case when coalesce(p_send_me_a_copy, false) then 1 else 0 end);
  if v_check <> 'ok' then
    return query select null::uuid, v_check;
    return;
  end if;
  insert into public.document_messages (workspace_id, invoice_id, estimate_id, kind, recipients, subject, body, attach_pdf, send_me_a_copy, sent_by)
  values (v_ws, case when p_kind = 'invoice' then p_id end, case when p_kind = 'estimate' then p_id end,
          p_message_kind,
          (select jsonb_agg(jsonb_build_object('name', coalesce(x ->> 'name', ''), 'email', x ->> 'email')) from jsonb_array_elements(p_recipients) x),
          p_subject, p_body, coalesce(p_attach_pdf, true), coalesce(p_send_me_a_copy, false), app.member_in(v_ws))
  returning document_messages.id into v_id;
  return query select v_id, null::text;
end
$$;

-- The same for the daily job (reminders, thank-you notes, recurring sends), which has no
-- session; the job sends only to the client's saved contacts. Service role only.
create function public.reserve_document_send_job(
  p_kind text, p_id uuid, p_message_kind text, p_recipients jsonb, p_subject text, p_body text
) returns table (id uuid, refusal text)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_check text;
  v_id uuid;
begin
  if p_kind = 'invoice' then
    select i.workspace_id into v_ws from public.invoices i where i.id = p_id;
  elsif p_kind = 'estimate' then
    select e.workspace_id into v_ws from public.estimates e where e.id = p_id;
  end if;
  if v_ws is null then
    return query select null::uuid, 'missing'::text;
    return;
  end if;
  if not app.module_on(v_ws, p_kind || 's') then
    return query select null::uuid, 'module_off'::text;
    return;
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_recipients, '[]'::jsonb)) x where coalesce((x ->> 'typed')::boolean, false)) then
    return query select null::uuid, 'recipients'::text;
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('document_messages'));
  v_check := app.check_document_send(v_ws, p_kind, p_id, p_message_kind, p_recipients, p_subject, p_body, 0);
  if v_check <> 'ok' then
    return query select null::uuid, v_check;
    return;
  end if;
  insert into public.document_messages (workspace_id, invoice_id, estimate_id, kind, recipients, subject, body, attach_pdf)
  values (v_ws, case when p_kind = 'invoice' then p_id end, case when p_kind = 'estimate' then p_id end,
          p_message_kind,
          (select jsonb_agg(jsonb_build_object('name', coalesce(x ->> 'name', ''), 'email', x ->> 'email')) from jsonb_array_elements(p_recipients) x),
          p_subject, p_body, true)
  returning document_messages.id into v_id;
  return query select v_id, null::text;
end
$$;

-- After the provider answered: the message's status, and for a sent message the document's
-- state and timeline. Service role only (the server checked the caller when it reserved).
create function public.finish_document_send(p_message uuid, p_status text, p_error text) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  m public.document_messages%rowtype;
begin
  update public.document_messages set status = p_status, error = left(p_error, 500)
   where id = p_message returning * into m;
  if not found or p_status not in ('sent', 'partial') then return; end if;
  if m.invoice_id is not null then
    if m.kind = 'send' then
      update public.invoices set state = 'open' where id = m.invoice_id and state = 'draft';
    elsif m.kind = 'reminder' then
      update public.invoices set reminder_sent_at = now() where id = m.invoice_id;
    elsif m.kind = 'thank_you' then
      update public.invoices set thank_you_sent_at = now() where id = m.invoice_id;
    end if;
    insert into public.document_events (workspace_id, invoice_id, event, member_id, detail)
    values (m.workspace_id, m.invoice_id, case m.kind when 'send' then 'sent' else m.kind end, m.sent_by,
            jsonb_build_object('message_id', m.id, 'recipients', jsonb_array_length(m.recipients)));
  else
    update public.estimates set state = 'sent' where id = m.estimate_id and state = 'draft';
    insert into public.document_events (workspace_id, estimate_id, event, member_id, detail)
    values (m.workspace_id, m.estimate_id, 'sent', m.sent_by,
            jsonb_build_object('message_id', m.id, 'recipients', jsonb_array_length(m.recipients)));
  end if;
end
$$;

-- The public pages. Each looks a document up by the hash of its token and returns it with its
-- lines and the workspace's header, and nothing else; a view is counted unless p_count is
-- false (the PDF download). Service role only; the route rate-limits by address.
create function public.public_document(p_kind text, p_token text, p_count boolean default true) returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_hash text := app.token_hash(p_token);
  v_doc jsonb;
  v_ws uuid;
  v_id uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  if p_kind = 'invoice' then
    select i.workspace_id, i.id into v_ws, v_id from public.invoices i
     where i.public_token_hash = v_hash and i.state <> 'draft';
  else
    select e.workspace_id, e.id into v_ws, v_id from public.estimates e
     where e.public_token_hash = v_hash and e.state <> 'draft';
  end if;
  if v_id is null or app.workspace_is_pending(v_ws) or not app.module_on(v_ws, p_kind || 's') then return null; end if;

  if p_count then
    if p_kind = 'invoice' then
      update public.invoices set view_count = view_count + 1, last_viewed_at = now(),
             first_viewed_at = coalesce(first_viewed_at, now()) where id = v_id;
      if (select view_count from public.invoices where id = v_id) = 1 then
        insert into public.document_events (workspace_id, invoice_id, event) values (v_ws, v_id, 'viewed');
      end if;
    else
      update public.estimates set view_count = view_count + 1, last_viewed_at = now(),
             first_viewed_at = coalesce(first_viewed_at, now()) where id = v_id;
      if (select view_count from public.estimates where id = v_id) = 1 then
        insert into public.document_events (workspace_id, estimate_id, event) values (v_ws, v_id, 'viewed');
      end if;
    end if;
  end if;
  return public.document_payload(p_kind, v_id);
end
$$;

-- A document as the PDF, the public page and the email show it: the header from the settings,
-- the client and its address lines, the lines and totals. No cost, rate source or margin is in
-- any table it reads. Service role only.
create function public.document_payload(p_kind text, p_id uuid) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
declare
  v_doc jsonb;
  v_ws uuid;
  v_client uuid;
begin
  if p_kind = 'invoice' then
    select i.workspace_id, i.client_id,
      jsonb_build_object(
        'kind', 'invoice', 'id', i.id, 'number', i.number, 'purchase_order', i.purchase_order,
        'subject', i.subject, 'notes', i.notes, 'issue_date', i.issue_date, 'due_date', i.due_date,
        'payment_term', i.payment_term, 'currency', i.currency, 'tax_percent', i.tax_percent,
        'tax2_percent', i.tax2_percent, 'discount_percent', i.discount_percent,
        'subtotal_cents', i.subtotal_cents, 'discount_cents', i.discount_cents, 'tax_cents', i.tax_cents,
        'tax2_cents', i.tax2_cents, 'total_cents', i.total_cents, 'paid_cents', i.paid_cents,
        'due_cents', i.due_cents, 'state', i.state, 'period_start', i.period_start, 'period_end', i.period_end,
        'sent_at', i.sent_at, 'paid_date', i.paid_date, 'token', i.public_token,
        'lines', coalesce((select jsonb_agg(jsonb_build_object(
            'kind', l.kind, 'description', l.description, 'quantity', l.quantity,
            'unit_price_cents', l.unit_price_cents, 'amount_cents', l.amount_cents,
            'taxed', l.taxed, 'taxed2', l.taxed2) order by l.position, l.created_at)
          from public.invoice_line_items l where l.invoice_id = i.id), '[]'::jsonb),
        'payments', coalesce((select jsonb_agg(jsonb_build_object('amount_cents', p.amount_cents, 'paid_date', p.paid_date) order by p.paid_date)
          from public.invoice_payments p where p.invoice_id = i.id), '[]'::jsonb))
      into v_ws, v_client, v_doc
      from public.invoices i where i.id = p_id;
  else
    select e.workspace_id, e.client_id,
      jsonb_build_object(
        'kind', 'estimate', 'id', e.id, 'number', e.number, 'purchase_order', e.purchase_order,
        'subject', e.subject, 'notes', e.notes, 'issue_date', e.issue_date, 'currency', e.currency,
        'tax_percent', e.tax_percent, 'tax2_percent', e.tax2_percent, 'discount_percent', e.discount_percent,
        'subtotal_cents', e.subtotal_cents, 'discount_cents', e.discount_cents, 'tax_cents', e.tax_cents,
        'tax2_cents', e.tax2_cents, 'total_cents', e.total_cents, 'state', e.state,
        'sent_at', e.sent_at, 'accepted_at', e.accepted_at, 'declined_at', e.declined_at,
        'decided_by_name', e.decided_by_name, 'token', e.public_token,
        'lines', coalesce((select jsonb_agg(jsonb_build_object(
            'kind', l.kind, 'description', l.description, 'quantity', l.quantity,
            'unit_price_cents', l.unit_price_cents, 'amount_cents', l.amount_cents,
            'taxed', l.taxed, 'taxed2', l.taxed2) order by l.position, l.created_at)
          from public.estimate_line_items l where l.estimate_id = e.id), '[]'::jsonb))
      into v_ws, v_client, v_doc
      from public.estimates e where e.id = p_id;
  end if;
  if v_doc is null then return null; end if;
  return v_doc || jsonb_build_object(
    'workspace', (select jsonb_build_object('id', w.id, 'name', w.name, 'logo_path', w.logo_path) from public.workspaces w where w.id = v_ws),
    'settings', (select jsonb_build_object(
        'address', s.address, 'tax_id', s.tax_id, 'tax_name', s.tax_name, 'tax2_name', s.tax2_name,
        'payment_instructions', s.payment_instructions, 'payment_url', s.payment_url)
      from public.workspace_billing_settings s where s.workspace_id = v_ws),
    'client', (select jsonb_build_object('id', c.id, 'name', c.name, 'logo_path', c.logo_path) from public.clients c where c.id = v_client));
end
$$;

-- The client's decision on an estimate from the public page: only from 'sent', once. The name is
-- what they typed; the address is stored as a salted hash. Service role only.
create function public.decide_estimate(p_token text, p_decision text, p_name text, p_ip text) returns text
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v public.estimates%rowtype;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' or p_decision not in ('accepted', 'declined') then
    return 'invalid';
  end if;
  select * into v from public.estimates e where e.public_token_hash = app.token_hash(p_token) for update;
  if not found or v.state = 'draft' or app.workspace_is_pending(v.workspace_id) or not app.module_on(v.workspace_id, 'estimates') then return 'invalid'; end if;
  if v.state <> 'sent' then return 'decided'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120 then return 'name'; end if;
  update public.estimates set state = p_decision::public.estimate_state, decided_by_name = btrim(p_name),
         decided_ip_hash = app.salted_hash('estimate-ip:' || coalesce(p_ip, ''))
   where id = v.id;
  return p_decision;
end
$$;

-- Records a reminder or thank-you as due for the daily job: open invoices past their due date by
-- their reminder days, and paid invoices with a thank-you that was not sent. Service role only.
create function public.due_invoice_messages(p_today date)
  returns table (workspace_id uuid, invoice_id uuid, kind text)
  language sql stable security definer set search_path = ''
as $$
  select i.workspace_id, i.id, 'reminder'
    from public.invoices i
   where i.state = 'open' and i.reminder_days is not null and i.reminder_sent_at is null
     and i.due_date + i.reminder_days <= p_today and app.module_on(i.workspace_id, 'invoices')
  union all
  select i.workspace_id, i.id, 'thank_you'
    from public.invoices i
   where i.state = 'paid' and i.thank_you and i.thank_you_sent_at is null and i.sent_at is not null
     and i.paid_at > now() - interval '7 days' and app.module_on(i.workspace_id, 'invoices')
$$;

-- Billable time and expenses on no invoice, by project, for the Uninvoiced view; sums only, under
-- the caller's row-level security (time_entry_money is owner and admin only, so a manager gets
-- hours and null money). Retainer months with time and no sent invoice line, and fixed fees not
-- yet invoiced, are computed by the server from these and the invoiced amounts.
create function public.uninvoiced_by_project(p_ws uuid, p_to date)
  returns table (
    project_id uuid, entry_minutes bigint, entry_cent_minutes bigint, first_on date, last_on date,
    months date[], expense_cents bigint, expense_count bigint
  )
  language sql stable security invoker set search_path = ''
as $$
  with ent as (
    select e.project_id, e.entry_date, e.minutes, tm.billable_rate_cents as rate
      from public.time_entries e
      left join public.time_entry_money tm on tm.entry_id = e.id
     where e.workspace_id = p_ws and e.billable and e.entry_date <= p_to and app.module_on(p_ws, 'invoices')
       and not exists (select 1 from public.invoice_time_entries l where l.entry_id = e.id)
  ),
  t as (
    select ent.project_id, sum(ent.minutes)::bigint as minutes,
      case when bool_and(ent.rate is not null) then sum(ent.minutes::bigint * ent.rate)::bigint end as cent_minutes,
      min(ent.entry_date) as first_on, max(ent.entry_date) as last_on,
      array_agg(distinct date_trunc('month', ent.entry_date)::date) as months
    from ent group by 1
  ),
  x as (
    select x.project_id, sum(x.amount_cents)::bigint as cents, count(*)::bigint as n,
      min(x.spent_date) as first_on, max(x.spent_date) as last_on
      from public.expenses x
     where x.workspace_id = p_ws and x.billable and x.invoice_id is null and x.spent_date <= p_to
       and app.module_on(p_ws, 'invoices') and app.module_on(p_ws, 'expenses')
     group by 1
  )
  select coalesce(t.project_id, x.project_id), coalesce(t.minutes, 0), t.cent_minutes,
    least(t.first_on, x.first_on), greatest(t.last_on, x.last_on), coalesce(t.months, '{}'),
    coalesce(x.cents, 0), coalesce(x.n, 0)
  from t full join x on x.project_id = t.project_id
$$;

-- The invoice marks of entries the caller can read: which entries are billed, on which invoice
-- number and state. A member sees the number of the invoice their own entry is on, nothing else.
create function public.entry_invoice_marks(p_ws uuid, p_entries uuid[])
  returns table (entry_id uuid, invoice_id uuid, number text, state public.invoice_state)
  language sql stable security definer set search_path = ''
as $$
  select l.entry_id, case when app.can_read_invoice(p_ws, i.id) then i.id end, i.number, i.state
    from public.invoice_time_entries l
    join public.invoices i on i.id = l.invoice_id
    join public.time_entries e on e.id = l.entry_id
   where l.workspace_id = p_ws and l.entry_id = any (p_entries) and app.module_on(p_ws, 'invoices')
     and (app.role_in(p_ws) in ('owner', 'admin') or e.member_id = app.member_in(p_ws) or app.manages_project(e.project_id))
$$;

-- An expense's invoice number for anyone who can read the expense.
create function public.expense_invoice_marks(p_ws uuid, p_expenses uuid[])
  returns table (expense_id uuid, invoice_id uuid, number text, state public.invoice_state)
  language sql stable security definer set search_path = ''
as $$
  select x.id, case when app.can_read_invoice(p_ws, i.id) then i.id end, i.number, i.state
    from public.expenses x
    join public.invoices i on i.id = x.invoice_id
   where x.workspace_id = p_ws and x.id = any (p_expenses) and app.module_on(p_ws, 'invoices')
     and (app.role_in(p_ws) in ('owner', 'admin') or x.member_id = app.member_in(p_ws) or app.manages_project(x.project_id))
$$;

revoke execute on function
  public.place_on_invoice(uuid, jsonb, jsonb),
  public.create_invoice(uuid, jsonb),
  public.save_document_lines(text, uuid, jsonb),
  public.convert_estimate(uuid, date, date, uuid),
  public.remove_expense_from_invoice(uuid),
  public.delete_invoice(uuid, text),
  public.document_token(text, uuid),
  public.rotate_document_token(text, uuid),
  public.mark_document_sent(text, uuid),
  public.reserve_document_send(text, uuid, text, jsonb, text, text, boolean, boolean),
  public.reserve_document_send_job(text, uuid, text, jsonb, text, text),
  public.finish_document_send(uuid, text, text),
  public.public_document(text, text, boolean),
  public.document_payload(text, uuid),
  public.decide_estimate(text, text, text, text),
  public.due_invoice_messages(date),
  public.uninvoiced_by_project(uuid, date),
  public.uninvoiced_entries(uuid, uuid[], date, date),
  public.uninvoiced_expenses(uuid, uuid[], date, date),
  public.entry_invoice_marks(uuid, uuid[]),
  public.expense_invoice_marks(uuid, uuid[])
from public, anon;
grant execute on function
  public.place_on_invoice(uuid, jsonb, jsonb),
  public.create_invoice(uuid, jsonb),
  public.save_document_lines(text, uuid, jsonb),
  public.convert_estimate(uuid, date, date, uuid),
  public.remove_expense_from_invoice(uuid),
  public.delete_invoice(uuid, text),
  public.document_token(text, uuid),
  public.rotate_document_token(text, uuid),
  public.mark_document_sent(text, uuid),
  public.reserve_document_send(text, uuid, text, jsonb, text, text, boolean, boolean),
  public.uninvoiced_by_project(uuid, date),
  public.uninvoiced_entries(uuid, uuid[], date, date),
  public.uninvoiced_expenses(uuid, uuid[], date, date),
  public.entry_invoice_marks(uuid, uuid[]),
  public.expense_invoice_marks(uuid, uuid[])
to authenticated, service_role;
revoke execute on function
  public.sync_document_send_limit(integer),
  public.reserve_document_send_job(text, uuid, text, jsonb, text, text),
  public.finish_document_send(uuid, text, text),
  public.public_document(text, text, boolean),
  public.document_payload(text, uuid),
  public.decide_estimate(text, text, text, text),
  public.due_invoice_messages(date)
from authenticated;
grant execute on function
  public.sync_document_send_limit(integer),
  public.reserve_document_send_job(text, uuid, text, jsonb, text, text),
  public.finish_document_send(uuid, text, text),
  public.public_document(text, text, boolean),
  public.document_payload(text, uuid),
  public.decide_estimate(text, text, text, text),
  public.due_invoice_messages(date)
to service_role;

----------------------------------------------------------------------------------------------
-- Storage: receipts, private, 10 MB, images and PDF, no SVG. PGlite (tests) has no storage
-- schema, so the insert runs only where storage.buckets exists. Objects are read through signed
-- URLs the server makes after checking the person may read the expense.
----------------------------------------------------------------------------------------------

do $$
begin
  if to_regclass('storage.buckets') is not null then
    execute $sql$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('receipts', 'receipts', false, 10485760, array[
        'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'
      ])
      on conflict (id) do nothing
    $sql$;
  end if;
end
$$;
