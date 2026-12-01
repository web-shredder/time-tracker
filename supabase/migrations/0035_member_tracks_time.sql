-- Tracks time: a per-person setting, on by default. A person with it off (an owner or admin who
-- never logs time) is left out of capacity and utilization (Capacity report, Agency health,
-- Team health) and of the missing-time list; any entries they do log still count as hours.
-- Owners and admins change it on the Team screen under the members_update policy (0002), which
-- already keeps an admin off an owner's row. The capacity math reads it in TypeScript
-- (CapacityAdjustments in src/domain/reports/capacity.ts).

alter table public.members add column tracks_time boolean not null default true;
