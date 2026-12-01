-- Invitation emails: one row per invitation email the app tried to send, so the Team screen can
-- show "Invitation sent <date>" and the server can hold the send limits (one per invited person
-- per 10 minutes, 20 per workspace per 24 hours, src/server/invitations/send.ts).
--
-- Rows are written only by the server with the service role, after the server action has checked
-- that the caller is an owner or admin of the workspace (or an installation admin creating a
-- workspace for someone). Owners, admins and managers read them (the Team screen); members and
-- people outside the workspace read nothing, and no signed-in role can insert, change or delete.
--
-- status: 'sending' before the provider call (a row left there was sent or not, and is not
-- retried), then 'sent', 'failed', 'rate_limited' or 'quota' (the provider refused for now), or
-- 'no_provider' when the installation has no email set up (nothing was sent).

create table public.invitation_sends (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  member_id uuid not null,
  email citext not null,
  -- The member who sent it, or null for an installation admin and after that member is removed.
  sent_by uuid references public.members (id) on delete set null,
  status text not null check (status in ('sending', 'sent', 'failed', 'rate_limited', 'quota', 'no_provider')),
  idempotency_key text not null,
  message_id text,
  error text,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, member_id) references public.members (workspace_id, id) on delete cascade
);

create index invitation_sends_member_idx on public.invitation_sends (member_id, created_at desc);
create index invitation_sends_workspace_idx on public.invitation_sends (workspace_id, created_at desc);

alter table public.invitation_sends enable row level security;

create policy invitation_sends_select on public.invitation_sends
  for select to authenticated
  using (app.role_in(workspace_id) in ('owner', 'admin', 'manager'));

revoke all on public.invitation_sends from anon, authenticated;
grant select on public.invitation_sends to authenticated;
grant all on public.invitation_sends to service_role;
