-- Column widths a person set on a table, per table and per person, so they follow the person
-- across devices.
--
-- member_table_prefs: one row per (member, table). widths maps a column key to its width in
-- pixels, such as {"client": 220, "hours": 132}. A person reads, writes and deletes only the
-- rows of their own active memberships; nobody else, owners included, reads them.

create table public.member_table_prefs (
  member_id uuid not null references public.members (id) on delete cascade,
  table_key text not null check (table_key ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  widths jsonb not null default '{}' check (jsonb_typeof(widths) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (member_id, table_key)
);

alter table public.member_table_prefs enable row level security;

-- True when member is one of the caller's own active memberships.
create function app.is_own_member(member uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.id = member and m.user_id = auth.uid() and m.archived_at is null
  )
$$;
revoke execute on function app.is_own_member(uuid) from public;
grant execute on function app.is_own_member(uuid) to authenticated, service_role;

create policy member_table_prefs_select on public.member_table_prefs
  for select to authenticated using ((select app.is_own_member(member_id)));
create policy member_table_prefs_insert on public.member_table_prefs
  for insert to authenticated with check ((select app.is_own_member(member_id)));
create policy member_table_prefs_update on public.member_table_prefs
  for update to authenticated
  using ((select app.is_own_member(member_id)))
  with check ((select app.is_own_member(member_id)));
create policy member_table_prefs_delete on public.member_table_prefs
  for delete to authenticated using ((select app.is_own_member(member_id)));

revoke all on public.member_table_prefs from anon, authenticated;
grant select, insert, update, delete on public.member_table_prefs to authenticated;
grant all on public.member_table_prefs to service_role;
