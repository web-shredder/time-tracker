-- Deleting an invoice ran app.invoice_delete_finish, which emptied its scratch table with a DELETE
-- that had no WHERE clause. Supabase refuses such statements on API connections (safeupdate), so
-- every invoice delete through the app failed there. Same function, with an explicit WHERE.

create or replace function app.invoice_delete_finish() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if coalesce(current_setting('app.deletion_op', true), '') = 'on' then
    delete from app_invoice_delete_months where true;
    return null;
  end if;
  for r in select distinct workspace_id, project_id, month from app_invoice_delete_months loop
    perform app.sync_invoiced(r.workspace_id, r.project_id, r.month);
  end loop;
  delete from app_invoice_delete_months where true;
  return null;
end
$$;

revoke execute on function app.invoice_delete_finish() from public;
