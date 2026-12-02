-- The Harvest-compatible API (/api/v2, docs/api/README.md): limits shared across instances, and
-- the 'contact' kind of api_ids.
--
-- 1. api_ids (0052) takes the kind 'contact'. The contact ids themselves, their trigger and the
--    policy that reads them are in 0061, which needs the client contacts of the invoicing work.
-- 2. Shared rate limits. public.api_rate_take counts one request of a token in the current window
--    of each limit (100 in 15 seconds; 100 in 15 minutes for reports) across every server
--    instance, and answers how many seconds to wait when a limit is reached. Only the service
--    role runs it; keys are a prefix of the token's SHA-256 hash, never the token.

-- 1. The contact kind ----------------------------------------------------------------------------

alter table public.api_ids drop constraint api_ids_kind_check;
alter table public.api_ids add constraint api_ids_kind_check
  check (kind in ('user', 'client', 'project', 'task', 'time_entry', 'task_assignment', 'user_assignment', 'role', 'billable_rate', 'contact'));

-- 2. Shared rate limits --------------------------------------------------------------------------

create table public.api_rate_counts (
  key text not null check (length(key) between 1 and 80),
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (key, window_start)
);
alter table public.api_rate_counts enable row level security;
revoke all on public.api_rate_counts from public, anon, authenticated;
grant all on public.api_rate_counts to service_role;

-- Counts one request for p_key in the current 15-second window, and in the current 15-minute
-- window when p_report. Returns 0 when the request is within both limits, else the seconds until
-- the window that is full ends. A refused request is counted too, as Harvest counts it. Rows of
-- the key's ended windows are deleted as it goes, so the table holds at most two rows a key.
create function public.api_rate_take(p_key text, p_report boolean, p_limit int default 100)
  returns int
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_short timestamptz := to_timestamp(floor(extract(epoch from v_now) / 15) * 15);
  v_long timestamptz := to_timestamp(floor(extract(epoch from v_now) / 900) * 900);
  v_hits int;
  v_wait int := 0;
begin
  delete from public.api_rate_counts r where r.key = p_key and r.window_start < v_short;
  insert into public.api_rate_counts as r (key, window_start, hits) values (p_key, v_short, 1)
    on conflict (key, window_start) do update set hits = r.hits + 1
    returning r.hits into v_hits;
  if v_hits > p_limit then
    v_wait := ceil(extract(epoch from (v_short + interval '15 seconds' - v_now)))::int;
  end if;
  if p_report then
    delete from public.api_rate_counts r where r.key = p_key || ':r' and r.window_start < v_long;
    insert into public.api_rate_counts as r (key, window_start, hits) values (p_key || ':r', v_long, 1)
      on conflict (key, window_start) do update set hits = r.hits + 1
      returning r.hits into v_hits;
    if v_hits > p_limit then
      v_wait := greatest(v_wait, ceil(extract(epoch from (v_long + interval '15 minutes' - v_now)))::int);
    end if;
  end if;
  return greatest(v_wait, 0);
end
$$;
revoke execute on function public.api_rate_take(text, boolean, int) from public, anon, authenticated;
grant execute on function public.api_rate_take(text, boolean, int) to service_role;
