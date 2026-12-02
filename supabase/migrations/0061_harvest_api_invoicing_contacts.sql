-- The Harvest-compatible API (/api/v2, docs/api/README.md): client contacts, from the invoicing
-- work (public.client_contacts, 0053).
--
-- 1. Contacts get integer ids: the api_ids policy reads a contact row while the contact itself is
--    readable, a trigger on public.client_contacts keeps api_ids current, and existing contacts
--    are numbered. The kind 'contact' is allowed by 0059.
-- 2. public.hv_contacts(p_ws): the workspace's contacts as the caller may read them (security
--    invoker, so client_contacts' own policy applies: owners, admins and managers).

-- 1. Contact ids ---------------------------------------------------------------------------------

drop policy api_ids_select on public.api_ids;
create policy api_ids_select on public.api_ids for select to authenticated
  using (
    app.member_in(workspace_id) is not null
    and case kind
      when 'user' then exists (select 1 from public.members x where x.id = ref)
      when 'client' then exists (select 1 from public.clients x where x.id = ref)
      when 'project' then exists (select 1 from public.projects x where x.id = ref)
      when 'task' then exists (select 1 from public.tasks x where x.id = ref)
      when 'time_entry' then exists (select 1 from public.time_entries x where x.id = ref)
        or exists (select 1 from public.timers x where x.api_ref = ref)
      when 'task_assignment' then exists (select 1 from public.project_tasks x where x.project_id = ref and x.task_id = ref2)
      when 'user_assignment' then exists (select 1 from public.project_members x where x.project_id = ref and x.member_id = ref2)
      when 'role' then exists (select 1 from public.teams x where x.id = ref)
      when 'billable_rate' then exists (select 1 from public.member_rates x where x.id = ref)
      when 'contact' then exists (select 1 from public.client_contacts x where x.id = ref)
      else false
    end
  );

create trigger api_ids_sync after insert or update or delete on public.client_contacts
  for each row execute function app.api_ids_sync('contact');

insert into public.api_ids (workspace_id, kind, ref, ref2, int_id, created_at, updated_at)
select c.workspace_id, 'contact', c.id, '00000000-0000-0000-0000-000000000000'::uuid,
       row_number() over (partition by c.workspace_id order by c.created_at, c.id),
       c.created_at, c.created_at
  from public.client_contacts c
 where not exists (select 1 from public.api_ids i where i.workspace_id = c.workspace_id and i.kind = 'contact' and i.ref = c.id);

insert into public.api_id_counters (workspace_id, kind, last_id)
select workspace_id, 'contact', max(int_id) from public.api_ids where kind = 'contact' group by workspace_id
on conflict (workspace_id, kind) do update set last_id = greatest(public.api_id_counters.last_id, excluded.last_id);

-- 2. hv_contacts -------------------------------------------------------------------------------

create function public.hv_contacts(p_ws uuid)
  returns table (
    id uuid, int_id bigint, client_id uuid, client_int bigint, client_name text,
    name text, email text, title text, phone text, created_at timestamptz, updated_at timestamptz
  )
  language sql stable security invoker set search_path = ''
as $$
  select k.id, app.hv_id(p_ws, 'contact', k.id), k.client_id, app.hv_id(p_ws, 'client', c.id), c.name,
         k.name, k.email::text, k.title, k.phone, k.created_at, coalesce(app.hv_touched(p_ws, 'contact', k.id), k.created_at)
    from public.client_contacts k
    join public.clients c on c.id = k.client_id
   where k.workspace_id = p_ws
$$;
revoke execute on function public.hv_contacts(uuid) from public, anon;
grant execute on function public.hv_contacts(uuid) to authenticated;

