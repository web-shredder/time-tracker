-- The assistant: a monthly spend limit per workspace, a usage row per request, and 'assistant' as
-- an entry source.
--
-- 1. workspaces.assistant_monthly_limit_cents: the most the assistant may spend in a calendar
--    month (in the workspace's time zone). Owner and admin change it through the existing
--    workspaces_update policy.
-- 2. assistant_usage: one row per agent answer and one per routing call. A person reads their
--    own rows; owner and admin read the workspace's rows. Nobody writes through the API: the
--    server writes with the service client.
-- 3. The limit is a reservation, so requests started at the same moment cannot together pass
--    it. Before calling a model the server calls public.assistant_reserve, which takes a
--    per-workspace advisory lock and inserts a pending row holding the most one request can
--    spend, only when the month's settled spend plus the fresh pending reservations plus this
--    one stay at or under the limit; otherwise it inserts nothing and returns null. When the
--    answer ends, fails or is stopped, public.assistant_settle replaces the reservation with the
--    real token counts and spend (zero when nothing was used). A pending row counts at its full
--    reservation until it is settled. So that a crashed request cannot block a workspace for
--    good, each reservation first settles the workspace's pending rows older than 15 minutes
--    at their reserved amount (the worst case), inside the same lock.
--    public.assistant_month_spend(ws): the month's spend and the limit, for owner and admin.
-- 4. entry_source gets 'assistant', so an entry written after a person confirms the
--    assistant's proposal records where it came from.

alter type public.entry_source add value if not exists 'assistant';

alter table public.workspaces
  add column assistant_monthly_limit_cents integer not null default 5000;

alter table public.workspaces
  add constraint workspaces_assistant_limit_check
  check (assistant_monthly_limit_cents between 0 and 10000000);

create table public.assistant_usage (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  member_id uuid references public.members (id) on delete set null,
  -- 'request' while a reservation is pending; the agent once settled.
  agent text not null check (agent in ('request', 'router', 'log', 'ask')),
  model text not null default '',
  status text not null default 'settled' check (status in ('pending', 'settled')),
  -- The most the request may spend, held while pending; 0 once settled.
  reserved_cents numeric(12, 4) not null default 0 check (reserved_cents >= 0),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  cached_input_tokens integer not null default 0 check (cached_input_tokens >= 0),
  spend_cents numeric(12, 4) not null default 0 check (spend_cents >= 0),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);

create index assistant_usage_workspace_created on public.assistant_usage (workspace_id, created_at);
create index assistant_usage_member_created on public.assistant_usage (member_id, created_at);

alter table public.assistant_usage enable row level security;

revoke all on public.assistant_usage from anon, authenticated;
grant select on public.assistant_usage to authenticated;
grant all on public.assistant_usage to service_role;

-- A person reads their own rows; owner and admin read every row in the workspace.
create policy assistant_usage_select on public.assistant_usage for select to authenticated
  using (
    app.role_in(workspace_id) in ('owner', 'admin')
    or (member_id is not null and member_id = app.member_in(workspace_id))
  );

-- No insert, update or delete policy: with row-level security on, the API refuses those
-- writes for every signed-in person.

create trigger block_workspace_move before update of workspace_id on public.assistant_usage
  for each row execute function app.block_workspace_move();

-- The first instant of the current calendar month in the workspace's time zone.
create function app.assistant_month_start(ws uuid) returns timestamptz
  language sql stable security definer set search_path = ''
as $$
  select (date_trunc('month', now() at time zone w.timezone)) at time zone w.timezone
  from public.workspaces w where w.id = ws
$$;

-- This month's settled spend plus every reservation still pending, in cents.
create function app.assistant_month_committed(ws uuid) returns numeric
  language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(case when u.status = 'settled' then u.spend_cents else u.reserved_cents end), 0)
  from public.assistant_usage u
  where u.workspace_id = ws and u.created_at >= app.assistant_month_start(ws)
$$;

revoke execute on function app.assistant_month_start(uuid), app.assistant_month_committed(uuid) from public;
grant execute on function app.assistant_month_start(uuid), app.assistant_month_committed(uuid)
  to authenticated, service_role;

-- Reserves p_cents for one request of p_member, or returns null when that would take the month
-- past the workspace's limit. The advisory lock makes concurrent reservations in one workspace
-- take turns, so each sees the others' pending rows.
create function public.assistant_reserve(p_ws uuid, p_member uuid, p_cents numeric) returns uuid
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  limit_cents integer;
  reserved_id uuid;
begin
  if p_cents is null or p_cents < 0 or p_cents > 100000 then
    raise exception 'The reservation must be from 0 to 100000 cents.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.members m
    where m.id = p_member and m.workspace_id = p_ws and m.archived_at is null
  ) then
    raise exception 'That person is not an active member of this workspace.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('assistant_reserve:' || p_ws::text, 0));
  -- A request that never settled (its server crashed) is charged its full reservation.
  update public.assistant_usage u
  set status = 'settled', spend_cents = u.reserved_cents, reserved_cents = 0, settled_at = now()
  where u.workspace_id = p_ws and u.status = 'pending' and u.created_at < now() - interval '15 minutes';
  select w.assistant_monthly_limit_cents into limit_cents from public.workspaces w where w.id = p_ws;
  if app.assistant_month_committed(p_ws) + p_cents > limit_cents then
    return null;
  end if;
  insert into public.assistant_usage (workspace_id, member_id, agent, status, reserved_cents)
  values (p_ws, p_member, 'request', 'pending', p_cents)
  returning id into reserved_id;
  return reserved_id;
end;
$$;

-- Replaces a pending reservation with what the request used. Settling twice changes nothing.
create function public.assistant_settle(
  p_id uuid,
  p_agent text,
  p_model text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_cached_input_tokens integer,
  p_spend_cents numeric
) returns boolean
  language sql volatile security definer set search_path = ''
as $$
  update public.assistant_usage
  set agent = p_agent,
      model = p_model,
      status = 'settled',
      reserved_cents = 0,
      input_tokens = greatest(p_input_tokens, 0),
      output_tokens = greatest(p_output_tokens, 0),
      cached_input_tokens = greatest(p_cached_input_tokens, 0),
      spend_cents = greatest(p_spend_cents, 0),
      settled_at = now()
  where id = p_id and status = 'pending'
  returning true
$$;

-- This month's spend and the limit, for owner and admin. Pending reservations count, so the
-- figure matches what the limit check sees.
create function public.assistant_month_spend(p_ws uuid)
  returns table (spent_cents numeric, limit_cents integer)
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if app.role_in(p_ws) is null or app.role_in(p_ws) not in ('owner', 'admin') then
    raise exception 'Only owners and admins can see assistant spend.' using errcode = '42501';
  end if;
  return query
    select app.assistant_month_committed(p_ws), w.assistant_monthly_limit_cents
    from public.workspaces w where w.id = p_ws;
end;
$$;

-- Reserve and settle are for the server's service client only; a signed-in person cannot call them.
revoke execute on function
  public.assistant_reserve(uuid, uuid, numeric),
  public.assistant_settle(uuid, text, text, integer, integer, integer, numeric)
from public, anon, authenticated;
grant execute on function
  public.assistant_reserve(uuid, uuid, numeric),
  public.assistant_settle(uuid, text, text, integer, integer, integer, numeric)
to service_role;

revoke execute on function public.assistant_month_spend(uuid) from public, anon;
grant execute on function public.assistant_month_spend(uuid) to authenticated, service_role;
