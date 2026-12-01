create table if not exists public.expense_app_device_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 5)
);
alter table public.expense_app_device_codes enable row level security;
revoke all on table public.expense_app_device_codes from public, anon, authenticated;

create table if not exists public.expense_app_device_rate_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null,
  attempts integer not null default 0
);
alter table public.expense_app_device_rate_limits enable row level security;
revoke all on table public.expense_app_device_rate_limits from public, anon, authenticated;

create or replace function public.expense_app_create_device_code(
  p_user_id uuid,
  p_code_hash text,
  p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_code_hash is null or length(p_code_hash) <> 64
     or p_expires_at <= pg_catalog.now()
     or p_expires_at > pg_catalog.now() + interval '6 minutes' then
    return false;
  end if;

  delete from public.expense_app_device_codes
  where user_id = p_user_id or expires_at <= pg_catalog.now();

  insert into public.expense_app_device_codes(code_hash, user_id, expires_at)
  values (p_code_hash, p_user_id, p_expires_at);

  delete from public.expense_app_device_rate_limits
  where window_started_at < pg_catalog.now() - interval '1 day';

  return true;
end;
$$;
revoke all on function public.expense_app_create_device_code(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.expense_app_create_device_code(uuid, text, timestamptz) to service_role;

create or replace function public.expense_app_redeem_device_code(
  p_code_hash text,
  p_ip_hash text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_rate_attempts integer;
  v_user_id uuid;
begin
  if p_code_hash is null or length(p_code_hash) <> 64
     or p_ip_hash is null or length(p_ip_hash) <> 64 then
    return null;
  end if;

  insert into public.expense_app_device_rate_limits(ip_hash, window_started_at, attempts)
  values (p_ip_hash, v_now, 1)
  on conflict (ip_hash) do update
    set window_started_at = case
          when public.expense_app_device_rate_limits.window_started_at <= v_now - interval '15 minutes'
          then v_now else public.expense_app_device_rate_limits.window_started_at end,
        attempts = case
          when public.expense_app_device_rate_limits.window_started_at <= v_now - interval '15 minutes'
          then 1 else public.expense_app_device_rate_limits.attempts + 1 end
  returning attempts into v_rate_attempts;

  if v_rate_attempts > 8 then
    return null;
  end if;

  update public.expense_app_device_codes
  set used_at = v_now, attempts = attempts + 1
  where code_hash = p_code_hash
    and used_at is null
    and expires_at > v_now
    and attempts < 5
  returning user_id into v_user_id;

  return v_user_id;
end;
$$;
revoke all on function public.expense_app_redeem_device_code(text, text) from public, anon, authenticated;
grant execute on function public.expense_app_redeem_device_code(text, text) to service_role;