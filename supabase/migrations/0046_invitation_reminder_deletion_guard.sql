-- invitation_sends (0043) and reminder_sends (0044) carry workspace_id, so a workspace scheduled
-- for deletion is read-only for them too, as for every other workspace table (0040): the same
-- block_pending_deletion trigger, which the deletion test checks on each such table.

create trigger block_pending_deletion before insert or update or delete on public.invitation_sends
  for each row execute function app.block_pending_deletion();
create trigger block_pending_deletion before insert or update or delete on public.reminder_sends
  for each row execute function app.block_pending_deletion();
