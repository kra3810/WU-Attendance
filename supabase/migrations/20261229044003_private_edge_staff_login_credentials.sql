create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;
grant usage on schema app_private to service_role;

create table if not exists app_private.staff_credentials (
  username text primary key,
  role text not null unique check (role in ('admin', 'checker')),
  password_hash text not null,
  updated_at timestamptz not null default now()
);
alter table app_private.staff_credentials enable row level security;
revoke all on table app_private.staff_credentials from public, anon, authenticated, service_role;
grant select on table app_private.staff_credentials to service_role;

-- Provision username/password hashes out-of-band; never commit credential hashes.

create or replace function public.verify_app_staff_login(
  p_username text,
  p_password text,
  p_role text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_valid boolean := false;
begin
  select exists (
    select 1
    from app_private.staff_credentials c
    where c.username = lower(trim(coalesce(p_username, '')))
      and c.role = lower(trim(coalesce(p_role, '')))
      and extensions.crypt(coalesce(p_password, ''), c.password_hash) = c.password_hash
  ) into v_valid;
  return v_valid;
end;
$$;
revoke all on function public.verify_app_staff_login(text, text, text) from public, anon, authenticated;
grant execute on function public.verify_app_staff_login(text, text, text) to service_role;
