-- Harvest import fit: entries over 24 hours.
--
-- Harvest accepts an entry of any length, and some legacy entries record several days of work
-- on one date (25 to 58 hours). time_entries allowed 1 to 1440 minutes, so the import had to
-- drop those hours. An imported entry (source 'import' with a Harvest id) may now hold up to
-- one week, 10080 minutes. Entries people enter are still limited to one day.

alter table public.time_entries drop constraint time_entries_minutes_check;

alter table public.time_entries add constraint time_entries_minutes_check check (
  minutes between 1 and 1440
  or (source = 'import' and harvest_id is not null and minutes between 1 and 10080)
);
