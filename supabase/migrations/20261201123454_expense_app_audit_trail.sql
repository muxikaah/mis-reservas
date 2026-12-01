-- Immutable audit trail for shared expense app state.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists public.expense_app_audit_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  actor_id uuid,
  actor_email text,
  event_type text not null check (event_type in ('transaction_created','transaction_updated','transaction_deleted','settings_changed')),
  transaction_id text,
  summary text not null default '',
  changed_fields text[] not null default '{}',
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);

create index if not exists expense_app_audit_log_owner_created_idx
  on public.expense_app_audit_log (owner_id, created_at desc);

alter table public.expense_app_audit_log enable row level security;
revoke all on public.expense_app_audit_log from anon, authenticated;
grant select on public.expense_app_audit_log to authenticated;
drop policy if exists expense_app_audit_log_read_members on public.expense_app_audit_log;
create policy expense_app_audit_log_read_members
  on public.expense_app_audit_log for select to authenticated
  using (
    exists (
      select 1 from public.expense_app_shared_state s
      where s.id = true
        and s.owner_id = expense_app_audit_log.owner_id
        and ((select auth.uid()) = s.owner_id or (select auth.uid()) = s.member_id)
    )
  );

create or replace function private.capture_expense_app_audit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_actor uuid := auth.uid();
  v_email text := auth.jwt() ->> 'email';
  v_new jsonb;
  v_old jsonb;
  v_before_settings jsonb;
  v_after_settings jsonb;
  v_before_pockets jsonb;
  v_after_pockets jsonb;
  v_fields text[];
begin
  if v_actor is null or (v_actor is distinct from new.owner_id and v_actor is distinct from new.member_id) then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    for v_new in
      select e.value
      from jsonb_array_elements(coalesce(new.app_state -> 'transactions', '[]'::jsonb)) e(value)
      where nullif(e.value ->> 'id', '') is not null
    loop
      select e.value into v_old
      from jsonb_array_elements(coalesce(old.app_state -> 'transactions', '[]'::jsonb)) e(value)
      where e.value ->> 'id' = v_new ->> 'id'
      limit 1;

      if v_old is null then
        select coalesce(array_agg(k.key order by k.key), array[]::text[]) into v_fields
        from jsonb_object_keys(v_new) as k(key);
        insert into public.expense_app_audit_log
          (owner_id, actor_id, actor_email, event_type, transaction_id, summary, changed_fields, after_data)
        values
          (new.owner_id, v_actor, v_email, 'transaction_created', v_new ->> 'id',
           coalesce(v_new ->> 'description', v_new ->> 'category', 'Movimiento'), v_fields, v_new);
      elsif v_old is distinct from v_new then
        select coalesce(array_agg(k.key order by k.key), array[]::text[]) into v_fields
        from jsonb_object_keys(v_old || v_new) as k(key)
        where v_old -> k.key is distinct from v_new -> k.key;
        insert into public.expense_app_audit_log
          (owner_id, actor_id, actor_email, event_type, transaction_id, summary, changed_fields, before_data, after_data)
        values
          (new.owner_id, v_actor, v_email, 'transaction_updated', v_new ->> 'id',
           coalesce(v_new ->> 'description', v_new ->> 'category', 'Movimiento'), v_fields, v_old, v_new);
      end if;
      v_old := null;
    end loop;

    for v_old in
      select e.value
      from jsonb_array_elements(coalesce(old.app_state -> 'transactions', '[]'::jsonb)) e(value)
      where nullif(e.value ->> 'id', '') is not null
    loop
      if not exists (
        select 1 from jsonb_array_elements(coalesce(new.app_state -> 'transactions', '[]'::jsonb)) e(value)
        where e.value ->> 'id' = v_old ->> 'id'
      ) then
        select coalesce(array_agg(k.key order by k.key), array[]::text[]) into v_fields
        from jsonb_object_keys(v_old) as k(key);
        insert into public.expense_app_audit_log
          (owner_id, actor_id, actor_email, event_type, transaction_id, summary, changed_fields, before_data)
        values
          (new.owner_id, v_actor, v_email, 'transaction_deleted', v_old ->> 'id',
           coalesce(v_old ->> 'description', v_old ->> 'category', 'Movimiento'), v_fields, v_old);
      end if;
    end loop;

    v_before_settings := coalesce(old.app_state, '{}'::jsonb) - 'transactions' - 'pockets';
    v_after_settings := coalesce(new.app_state, '{}'::jsonb) - 'transactions' - 'pockets';
    if v_before_settings is distinct from v_after_settings then
      select coalesce(array_agg(k.key order by k.key), array[]::text[]) into v_fields
      from jsonb_object_keys(v_before_settings || v_after_settings) as k(key)
      where v_before_settings -> k.key is distinct from v_after_settings -> k.key;
      insert into public.expense_app_audit_log
        (owner_id, actor_id, actor_email, event_type, summary, changed_fields, before_data, after_data)
      values
        (new.owner_id, v_actor, v_email, 'settings_changed',
         'Opciones actualizadas: ' || array_to_string(v_fields, ', '), v_fields, v_before_settings, v_after_settings);
    end if;

    select coalesce(jsonb_agg(e.value - 'balance'), '[]'::jsonb) into v_before_pockets
    from jsonb_array_elements(coalesce(old.app_state -> 'pockets', '[]'::jsonb)) e(value);
    select coalesce(jsonb_agg(e.value - 'balance'), '[]'::jsonb) into v_after_pockets
    from jsonb_array_elements(coalesce(new.app_state -> 'pockets', '[]'::jsonb)) e(value);
    if v_before_pockets is distinct from v_after_pockets then
      insert into public.expense_app_audit_log
        (owner_id, actor_id, actor_email, event_type, summary, changed_fields, before_data, after_data)
      values
        (new.owner_id, v_actor, v_email, 'settings_changed',
         'Reservas actualizadas', array['reservas']::text[], v_before_pockets, v_after_pockets);
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.capture_expense_app_audit() from public, anon, authenticated;
drop trigger if exists expense_app_shared_state_audit on public.expense_app_shared_state;
create trigger expense_app_shared_state_audit
  after update on public.expense_app_shared_state
  for each row execute function private.capture_expense_app_audit();
