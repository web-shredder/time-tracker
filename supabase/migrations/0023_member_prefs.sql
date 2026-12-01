-- A person's own settings that follow them across devices, one row per membership.
--
-- member_prefs.timer_window_auto: open the timer window when the person starts a timer by a
-- click in the tab (default off). A person reads and writes only the rows of their own active
-- memberships (app.is_own_member, 0019); nobody else, owners included, reads them.

create table public.member_prefs (
  member_id uuid primary key references public.members (id) on delete cascade,
  timer_window_auto boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.member_prefs enable row level security;

create policy member_prefs_select on public.member_prefs
  for select to authenticated using ((select app.is_own_member(member_id)));
create policy member_prefs_insert on public.member_prefs
  for insert to authenticated with check ((select app.is_own_member(member_id)));
create policy member_prefs_update on public.member_prefs
  for update to authenticated
  using ((select app.is_own_member(member_id)))
  with check ((select app.is_own_member(member_id)));
create policy member_prefs_delete on public.member_prefs
  for delete to authenticated using ((select app.is_own_member(member_id)));

revoke all on public.member_prefs from anon, authenticated;
grant select, insert, update, delete on public.member_prefs to authenticated;
grant all on public.member_prefs to service_role;
