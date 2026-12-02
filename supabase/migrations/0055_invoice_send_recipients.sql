-- Automatic sends go only to addresses an owner or admin chose.
--
-- 0053 let the daily job send recurring invoices, reminders and thank-you notes to the client's
-- saved contacts, and managers can edit contacts, so a manager could steer an automatic email to
-- an address no owner or admin picked. Now:
--   * a recurring send goes to the addresses stored on its schedule (picked by an owner or admin
--     when the schedule was saved), and only for an invoice that schedule made;
--   * a reminder or thank-you note goes to the addresses of the invoice's last successful send by
--     an owner or admin, or by its schedule;
--   * contacts play no part in either: editing a contact changes no scheduled destination;
--   * when no chosen address is left, nothing is sent, and owners and admins get a notice in the
--     bell (kind 'invoice_not_sent', in-app only, linked to the invoice).
--
-- public.reserve_document_send_job is replaced (service role only, new signature).

alter table public.notices
  add column invoice_id uuid references public.invoices (id) on delete cascade,
  alter column project_id drop not null;
alter table public.notices drop constraint notices_kind_check;
alter table public.notices
  add constraint notices_kind_check check (
    kind in (
      'contract_notice_deadline', 'contract_ending', 'contract_expired', 'contract_auto_renewed',
      'project_budget_80', 'project_over_budget', 'project_end_date', 'invoice_not_sent'
    )
  ),
  add constraint notices_invoice_kind check ((kind = 'invoice_not_sent') = (invoice_id is not null)),
  add constraint notices_project_kinds check (kind = 'invoice_not_sent' or project_id is not null);
create unique index notices_invoice_key on public.notices (invoice_id, kind, due_on) where kind = 'invoice_not_sent';

-- The addresses an automatic send of this kind may use for this invoice, lowercased.
create function app.chosen_recipients(p_invoice uuid, p_message_kind text) returns text[]
  language sql stable security definer set search_path = ''
as $$
  select case
    when p_message_kind = 'send' then (
      select coalesce(array_agg(lower(r ->> 'email')), '{}')
        from public.invoices i
        join public.recurring_invoices s on s.id = i.recurring_id and s.workspace_id = i.workspace_id
        cross join lateral jsonb_array_elements(s.recipients) r
       where i.id = p_invoice)
    else (
      select coalesce(array_agg(lower(r ->> 'email')), '{}')
        from (
          select m.recipients
            from public.document_messages m
            join public.invoices i on i.id = m.invoice_id
            left join public.members sender on sender.id = m.sent_by
           where m.invoice_id = p_invoice and m.kind = 'send' and m.status in ('sent', 'partial')
             and (sender.role in ('owner', 'admin') or (m.sent_by is null and i.recurring_id is not null))
           order by m.created_at desc
           limit 1
        ) last
        cross join lateral jsonb_array_elements(last.recipients) r)
  end
$$;

revoke execute on function app.chosen_recipients(uuid, text) from public;

drop function public.reserve_document_send_job(text, uuid, text, jsonb, text, text);

-- The daily job's reservation: invoices only, the module on, every recipient among the chosen
-- addresses (app.chosen_recipients), then the shared checks and limits. Returns the message id,
-- or a refusal: 'missing', 'module_off', 'not_chosen', 'state', 'recipients', 'text',
-- 'workspace' or 'installation'. Service role only.
create function public.reserve_document_send_job(
  p_invoice uuid, p_message_kind text, p_recipients jsonb, p_subject text, p_body text
) returns table (id uuid, refusal text)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_chosen text[];
  v_check text;
  v_id uuid;
  r jsonb;
begin
  select i.workspace_id into v_ws from public.invoices i where i.id = p_invoice;
  if v_ws is null then
    return query select null::uuid, 'missing'::text;
    return;
  end if;
  if not app.module_on(v_ws, 'invoices') then
    return query select null::uuid, 'module_off'::text;
    return;
  end if;
  if p_recipients is null or jsonb_typeof(p_recipients) <> 'array' or jsonb_array_length(p_recipients) = 0 then
    return query select null::uuid, 'recipients'::text;
    return;
  end if;
  v_chosen := app.chosen_recipients(p_invoice, p_message_kind);
  for r in select * from jsonb_array_elements(p_recipients) loop
    if jsonb_typeof(r) <> 'object' or not (lower(coalesce(r ->> 'email', '')) = any (v_chosen)) then
      return query select null::uuid, 'not_chosen'::text;
      return;
    end if;
  end loop;
  perform pg_advisory_xact_lock(hashtext('document_messages'));
  -- The addresses were chosen by an owner or admin, so the contact check does not apply.
  v_check := app.check_document_send(v_ws, 'invoice', p_invoice, p_message_kind,
    (select jsonb_agg(jsonb_build_object('name', coalesce(x ->> 'name', ''), 'email', x ->> 'email', 'typed', true)) from jsonb_array_elements(p_recipients) x),
    p_subject, p_body, 0);
  if v_check <> 'ok' then
    return query select null::uuid, v_check;
    return;
  end if;
  insert into public.document_messages (workspace_id, invoice_id, kind, recipients, subject, body, attach_pdf)
  values (v_ws, p_invoice, p_message_kind,
          (select jsonb_agg(jsonb_build_object('name', coalesce(x ->> 'name', ''), 'email', x ->> 'email')) from jsonb_array_elements(p_recipients) x),
          p_subject, p_body, p_message_kind <> 'thank_you')
  returning document_messages.id into v_id;
  return query select v_id, null::text;
end
$$;

-- The addresses the job may use, for the job to read. Service role only.
create function public.invoice_chosen_recipients(p_invoice uuid, p_message_kind text) returns text[]
  language sql stable security definer set search_path = ''
as $$
  select app.chosen_recipients(p_invoice, p_message_kind)
$$;

-- A notice to the workspace's active owners and admins that an automatic email was not sent,
-- once per invoice, reason and day. In-app only. Service role only.
create function public.raise_invoice_notice(p_invoice uuid, p_title text, p_body text, p_on date) returns void
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_project uuid;
  v_number text;
  v_id uuid;
begin
  select i.workspace_id, i.number, (select l.project_id from public.invoice_line_items l where l.invoice_id = i.id and l.project_id is not null order by l.position limit 1)
    into v_ws, v_number, v_project
    from public.invoices i where i.id = p_invoice;
  if v_ws is null then return; end if;
  insert into public.notices (workspace_id, kind, project_id, invoice_id, due_on, title, body)
  values (v_ws, 'invoice_not_sent', v_project, p_invoice, p_on, left(p_title || ': invoice ' || v_number, 200), left(coalesce(p_body, ''), 1000))
  on conflict (invoice_id, kind, due_on) where kind = 'invoice_not_sent' do nothing
  returning id into v_id;
  if v_id is null then return; end if;
  insert into public.notice_reads (notice_id, member_id, workspace_id, email_status)
  select v_id, m.id, v_ws, 'skipped'
    from public.members m
   where m.workspace_id = v_ws and m.archived_at is null and m.removed_at is null and m.role in ('owner', 'admin');
end
$$;

revoke execute on function
  public.reserve_document_send_job(uuid, text, jsonb, text, text),
  public.invoice_chosen_recipients(uuid, text),
  public.raise_invoice_notice(uuid, text, text, date)
from public, anon, authenticated;
grant execute on function
  public.reserve_document_send_job(uuid, text, jsonb, text, text),
  public.invoice_chosen_recipients(uuid, text),
  public.raise_invoice_notice(uuid, text, text, date)
to service_role;
