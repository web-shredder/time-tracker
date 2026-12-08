-- A person's own order for their workspaces. The first one is their default: it opens after they
-- sign in, and the Switch workspace menu and the Workspaces page list them in this order.
--
-- member_prefs.workspace_position: the place of this membership's workspace in the person's order,
-- 1 first. Null until the person sets an order; workspaces without a place come after the placed
-- ones, by name (src/domain/workspaces/order.ts). The row is the person's own (member_prefs
-- policies, 0023), so nobody else reads or changes it.
--
-- public.set_workspace_order(slugs): saves the caller's order in one statement. Each slug must be
-- a workspace the caller is an active member of. A membership left out of the list loses its place.
-- The function runs with the caller's rights, so row-level security decides each write.

alter table public.member_prefs
  add column workspace_position integer check (workspace_position is null or workspace_position > 0);

create function public.set_workspace_order(slugs text[]) returns void
  language plpgsql volatile set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_count int := coalesce(cardinality(slugs), 0);
  v_found int;
begin
  if v_user is null then
    raise exception 'Sign in to change the order of your workspaces.' using errcode = '42501';
  end if;
  if v_count = 0 or v_count > 500 then
    raise exception 'Choose at least one workspace.' using errcode = '22023';
  end if;
  if (select count(distinct s) from unnest(slugs) as s) <> v_count then
    raise exception 'A workspace is in the list twice. Reload the page.' using errcode = '22023';
  end if;
  select count(*) into v_found
    from public.members m
    join public.workspaces w on w.id = m.workspace_id
    where m.user_id = v_user and m.archived_at is null and w.slug::text = any (slugs);
  if v_found <> v_count then
    raise exception 'You are no longer in one of these workspaces. Reload the page.' using errcode = '22023';
  end if;

  update public.member_prefs p
    set workspace_position = null, updated_at = now()
    from public.members m
    join public.workspaces w on w.id = m.workspace_id
    where p.member_id = m.id
      and m.user_id = v_user
      and p.workspace_position is not null
      and not (w.slug::text = any (slugs));

  insert into public.member_prefs as p (member_id, workspace_position)
    select m.id, o.place::int
    from unnest(slugs) with ordinality as o (slug, place)
    join public.workspaces w on w.slug::text = o.slug
    join public.members m on m.workspace_id = w.id and m.user_id = v_user and m.archived_at is null
    on conflict (member_id) do update
      set workspace_position = excluded.workspace_position, updated_at = now();
end;
$$;

revoke execute on function public.set_workspace_order(text[]) from public, anon;
grant execute on function public.set_workspace_order(text[]) to authenticated;
