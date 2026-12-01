-- Invitation email limits, held in the database so parallel requests cannot pass them.
--
-- public.reserve_invitation_send(...) counts and inserts in one transaction under one advisory
-- lock for the installation, and returns the new 'sending' row's id, or a refusal:
--   'not_allowed'   this workspace may not send invitation emails: the installation lets anyone
--                   create a workspace and no owner of this workspace is on the allowed creators
--                   list (app.workspace_creators), and the sender is not an installation admin
--   'person'        an email went to this person in the last p_person_minutes
--   'workspace'     p_workspace_limit emails from this workspace in the last 24 hours
--   'inviter'       p_inviter_limit emails from this inviting person (by sign-in address) in 24 hours
--   'installation'  p_install_limit emails from the whole installation in 24 hours
-- The server sends only after it got a row id back. Service role only.
--
-- invitation_sends.sent_by_email: the inviting person's sign-in address, shown in the email and
-- counted for the per-inviter limit (installation admins included).
--
-- public.install_invitation_counts(): emails sent per workspace per day for the last 14 days,
-- counts only, for the Installation page. Installation admins only.

alter table public.invitation_sends add column sent_by_email citext;
create index invitation_sends_sender_idx on public.invitation_sends (sent_by_email, created_at desc);
create index invitation_sends_created_idx on public.invitation_sends (created_at desc);

create function public.reserve_invitation_send(
  p_ws uuid,
  p_member uuid,
  p_email text,
  p_sent_by uuid,
  p_sent_by_email text,
  p_key text,
  p_installation_admin boolean,
  p_person_minutes int,
  p_workspace_limit int,
  p_inviter_limit int,
  p_install_limit int
) returns table (id uuid, refusal text)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_since timestamptz := now() - interval '24 hours';
  v_reached text[] := array['sending', 'sent', 'failed', 'rate_limited', 'quota'];
  v_id uuid;
begin
  -- One lock for the installation: every count below and the insert see the same rows.
  perform pg_advisory_xact_lock(hashtext('invitation_sends'));

  if not coalesce(p_installation_admin, false)
     and coalesce((select s.workspace_creation from app.install_settings s where s.id), 'open') <> 'invite'
     and not exists (
       select 1 from public.members m
       join app.workspace_creators c on lower(c.email::text) = lower(m.email::text)
       where m.workspace_id = p_ws and m.role = 'owner' and m.archived_at is null
     ) then
    return query select null::uuid, 'not_allowed'::text;
    return;
  end if;

  if exists (
    select 1 from public.invitation_sends s
    where s.member_id = p_member and s.status = any (v_reached)
      and s.created_at > now() - make_interval(mins => p_person_minutes)
  ) then
    return query select null::uuid, 'person'::text;
    return;
  end if;
  if (select count(*) from public.invitation_sends s
      where s.workspace_id = p_ws and s.status = any (v_reached) and s.created_at > v_since) >= p_workspace_limit then
    return query select null::uuid, 'workspace'::text;
    return;
  end if;
  if p_sent_by_email is not null and (select count(*) from public.invitation_sends s
      where lower(s.sent_by_email::text) = lower(p_sent_by_email) and s.status = any (v_reached) and s.created_at > v_since) >= p_inviter_limit then
    return query select null::uuid, 'inviter'::text;
    return;
  end if;
  if (select count(*) from public.invitation_sends s
      where s.status = any (v_reached) and s.created_at > v_since) >= p_install_limit then
    return query select null::uuid, 'installation'::text;
    return;
  end if;

  insert into public.invitation_sends (workspace_id, member_id, email, sent_by, sent_by_email, status, idempotency_key)
  values (p_ws, p_member, p_email, p_sent_by, p_sent_by_email, 'sending', p_key)
  returning invitation_sends.id into v_id;
  return query select v_id, null::text;
end
$$;

create function public.install_invitation_counts()
  returns table (workspace_id uuid, workspace_name text, day date, emails bigint)
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_install_admin();
  return query
    select w.id, w.name, (s.created_at at time zone 'UTC')::date, count(*)
      from public.invitation_sends s
      join public.workspaces w on w.id = s.workspace_id
     where s.status in ('sending', 'sent') and s.created_at > now() - interval '14 days'
     group by 1, 2, 3
     order by 3 desc, 2;
end
$$;

revoke execute on function public.reserve_invitation_send(uuid, uuid, text, uuid, text, text, boolean, int, int, int, int) from public, anon, authenticated;
grant execute on function public.reserve_invitation_send(uuid, uuid, text, uuid, text, text, boolean, int, int, int, int) to service_role;
revoke execute on function public.install_invitation_counts() from public, anon;
grant execute on function public.install_invitation_counts() to authenticated, service_role;
