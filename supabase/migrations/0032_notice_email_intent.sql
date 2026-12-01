-- Notice email: record the intent before sending, so a send whose result was never recorded is
-- not sent a second time.
--
-- Resend keys each request by its Idempotency-Key for 24 hours. If a send succeeded but writing
-- 'sent' failed, a retry after those 24 hours would email the same notice again. Now the job:
--   1. claims the recipient row: email_status 'sending', email_idempotency_key, email_at = now,
--      only when the row is still untried or pending (so two runs cannot both claim it);
--   2. sends with that key;
--   3. records the result ('sent', 'pending', 'failed', ...).
-- A row left in 'sending' for more than 10 minutes means step 3 never happened, and nobody can
-- tell whether the email went out. The next run marks it 'unconfirmed' and does not send it again
-- and does not ask the provider. Settings shows owners and admins how many are unconfirmed.
--
-- public.notice_email_unconfirmed(ws): that count, for owner and admin.

alter table public.notice_reads drop constraint notice_reads_email_status_check;
alter table public.notice_reads
  add constraint notice_reads_email_status_check
    check (email_status in ('sending', 'sent', 'pending', 'failed', 'unconfirmed', 'no_provider', 'no_address', 'skipped')),
  add column email_idempotency_key text check (length(email_idempotency_key) <= 200);

create index notice_reads_email_open_idx on public.notice_reads (workspace_id, email_status)
  where email_status in ('sending', 'unconfirmed');

create function public.notice_email_unconfirmed(p_ws uuid) returns integer
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if app.role_in(p_ws) is null or app.role_in(p_ws) not in ('owner', 'admin') then
    raise exception 'Only owners and admins can see notice email delivery.' using errcode = '42501';
  end if;
  return (
    select count(*)::int from public.notice_reads r
    where r.workspace_id = p_ws and r.email_status = 'unconfirmed'
  );
end
$$;
revoke execute on function public.notice_email_unconfirmed(uuid) from public;
grant execute on function public.notice_email_unconfirmed(uuid) to authenticated, service_role;
