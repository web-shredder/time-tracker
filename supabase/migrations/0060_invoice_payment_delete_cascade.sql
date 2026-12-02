-- Deleting an invoice that has payments: the delete cascades to its payments, whose trigger then
-- recomputed the invoice and wrote a "payment deleted" history row for an invoice that was being
-- deleted, which broke the foreign key and refused the delete. The trigger now does nothing for
-- a payment whose invoice is gone.

create or replace function app.invoice_payment_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_inv uuid := case when tg_op = 'DELETE' then old.invoice_id else new.invoice_id end;
  v_ws uuid := case when tg_op = 'DELETE' then old.workspace_id else new.workspace_id end;
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return null; end if;
  if not exists (select 1 from public.invoices i where i.id = v_inv) then return null; end if;
  perform app.recompute_invoice(v_inv);
  insert into public.document_events (workspace_id, invoice_id, event, member_id, detail)
  values (v_ws, v_inv, case when tg_op = 'DELETE' then 'payment_deleted' else 'payment' end, app.member_in(v_ws),
          jsonb_build_object('payment_id', case when tg_op = 'DELETE' then old.id else new.id end));
  perform app.audit_document(v_ws, 'invoice_payment', case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op = 'DELETE' then 'delete' else 'create' end, jsonb_build_object('invoice_id', v_inv));
  return null;
end
$$;

revoke execute on function app.invoice_payment_after() from public;

-- The same guard for a line whose invoice is being deleted: nothing to recompute.
create or replace function app.invoice_line_after() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') then
    if exists (select 1 from public.invoices i where i.id = old.invoice_id) then perform app.recompute_invoice(old.invoice_id); end if;
    if old.project_id is not null then perform app.sync_invoiced(old.workspace_id, old.project_id, old.revenue_month); end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    if tg_op = 'INSERT' or new.invoice_id is distinct from old.invoice_id then perform app.recompute_invoice(new.invoice_id); end if;
    if new.project_id is not null then perform app.sync_invoiced(new.workspace_id, new.project_id, new.revenue_month); end if;
  end if;
  return null;
end
$$;

revoke execute on function app.invoice_line_after() from public;
