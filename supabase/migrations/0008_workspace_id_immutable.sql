-- A row never moves between workspaces. Without this, a person who is an
-- admin of two workspaces could move a linked member row (or any other row)
-- from one workspace into the other.
create or replace function app.block_workspace_move() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.workspace_id is distinct from old.workspace_id then
    raise exception 'A row cannot move to another workspace.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

do $$
declare
  t record;
begin
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'workspace_id'
       and tb.table_type = 'BASE TABLE'
  loop
    execute format('drop trigger if exists block_workspace_move on public.%I', t.table_name);
    execute format(
      'create trigger block_workspace_move before update of workspace_id on public.%I
         for each row execute function app.block_workspace_move()', t.table_name);
  end loop;
end;
$$;
