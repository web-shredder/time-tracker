-- Email delivery state per notice recipient (notice_reads), for the Resend provider.
--
-- email_status:
--   null         not tried yet
--   sent         the provider accepted it; email_message_id holds its id
--   pending      a quota or rate limit stopped it; the next daily run tries again, until
--                3 days after email_first_try_at, then it becomes failed
--   failed       the provider refused it, or it stayed pending for 3 days
--   no_provider  no provider was configured when the job ran
--   no_address   the member row has no email address
--   skipped      the recipient is no longer an active member
-- email_error holds the provider's reason for pending and failed. email_at is the last attempt.

alter table public.notice_reads drop constraint notice_reads_email_status_check;
alter table public.notice_reads
  add constraint notice_reads_email_status_check
    check (email_status in ('sent', 'pending', 'failed', 'no_provider', 'no_address', 'skipped')),
  add column email_message_id text check (length(email_message_id) <= 200),
  add column email_error text check (length(email_error) <= 500),
  add column email_first_try_at timestamptz;

create index notice_reads_email_pending_idx on public.notice_reads (workspace_id, email_status)
  where email_status is null or email_status = 'pending';
