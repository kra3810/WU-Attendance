create or replace function public.set_unit_password(p_unit_code text, p_password text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare v_code text;
begin
  if length(coalesce(p_password, '')) < 12 or length(p_password) > 128 then
    return false;
  end if;
  insert into public.unit_credentials(unit_code, password_hash, must_change_password, updated_at)
  select u.code, extensions.crypt(p_password, extensions.gen_salt('bf', 12)), true, now()
  from public.units u
  where upper(u.code) = upper(trim(p_unit_code))
  on conflict (unit_code) do update
    set password_hash = excluded.password_hash,
        must_change_password = true,
        updated_at = now()
  returning unit_code into v_code;
  return v_code is not null;
end;
$$;

revoke all on function public.set_unit_password(text, text) from public, anon, authenticated;
grant execute on function public.set_unit_password(text, text) to service_role;
