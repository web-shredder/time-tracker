-- Fixes to three functions of 0053 that run for a signed-in person.
--
-- public.create_invoice and public.save_document_lines run as the caller and call
-- app.require_module, which the API role could not execute; every invoice from tracked time,
-- every new invoice with lines and every line save was refused. public.convert_estimate read
-- columns of estimates that the API role may not select (the public token) and wrote a timeline
-- row the API role may not insert. It now runs as definer and checks the caller itself: an
-- owner or admin of the estimate's workspace, with Invoices and Estimates on.

grant execute on function app.require_module(uuid, text) to authenticated, service_role;

create or replace function public.convert_estimate(p_estimate uuid, p_issue_date date, p_due_date date, p_project uuid default null) returns uuid
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ws uuid;
  v_client uuid;
  v_state public.estimate_state;
  v_invoice uuid;
  v_project uuid;
  v_id uuid;
begin
  select e.workspace_id, e.client_id, e.state, e.invoice_id, e.project_id
    into v_ws, v_client, v_state, v_invoice, v_project
    from public.estimates e where e.id = p_estimate;
  if v_ws is null then
    raise exception 'That estimate no longer exists. Reload the page.' using errcode = 'P0001';
  end if;
  if not app.is_billing_admin(v_ws) then
    raise exception 'Only an owner or admin can turn an estimate into an invoice.' using errcode = '42501';
  end if;
  perform app.require_module(v_ws, 'invoices');
  perform app.require_module(v_ws, 'estimates');
  if v_state <> 'accepted' then
    raise exception 'Only an accepted estimate can become an invoice.' using errcode = 'P0001';
  end if;
  if v_invoice is not null then
    raise exception 'This estimate already has an invoice.' using errcode = 'P0001';
  end if;
  if p_issue_date is null or p_due_date is null or p_due_date < p_issue_date then
    raise exception 'Choose an issue date and a due date on or after it.' using errcode = 'P0001';
  end if;
  v_project := coalesce(p_project, v_project);
  if v_project is not null and not exists (
    select 1 from public.projects p where p.id = v_project and p.workspace_id = v_ws and p.client_id = v_client
  ) then
    raise exception 'Choose a project of this client.' using errcode = 'P0001';
  end if;

  insert into public.invoices (workspace_id, client_id, number, issue_date, due_date, payment_term, purchase_order,
    subject, notes, tax_percent, tax2_percent, discount_percent, compound_tax, kind, estimate_id, created_by)
  select e.workspace_id, e.client_id, '', p_issue_date, p_due_date, 'custom', e.purchase_order, e.subject, e.notes,
    e.tax_percent, e.tax2_percent, e.discount_percent, e.compound_tax, 'estimate', e.id, app.member_in(v_ws)
    from public.estimates e where e.id = p_estimate
  returning id into v_id;
  insert into public.invoice_line_items (workspace_id, invoice_id, position, category_id, kind, description, quantity,
    unit_price_cents, taxed, taxed2, project_id, revenue_month, source)
  select l.workspace_id, v_id, l.position, l.category_id, l.kind, l.description, l.quantity, l.unit_price_cents,
    l.taxed, l.taxed2, v_project, case when v_project is not null then date_trunc('month', p_issue_date)::date end, 'estimate'
    from public.estimate_line_items l where l.estimate_id = p_estimate;
  update public.estimates set invoice_id = v_id, project_id = coalesce(project_id, v_project) where id = p_estimate;
  insert into public.document_events (workspace_id, estimate_id, event, member_id, detail)
  values (v_ws, p_estimate, 'converted', app.member_in(v_ws), jsonb_build_object('invoice_id', v_id));
  return v_id;
end
$$;

revoke execute on function public.convert_estimate(uuid, date, date, uuid) from public, anon;
grant execute on function public.convert_estimate(uuid, date, date, uuid) to authenticated, service_role;
