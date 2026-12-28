-- Student credential lifecycle: one-time initial password, forced rotation,
-- and server-only verification/update functions.
drop function public.verify_student_login(text, text);
create function public.verify_student_login(p_student_id text, p_password text)
returns table(student_id text, must_change_password boolean)
language plpgsql security invoker set search_path = ''
as $$
declare v_hash text; v_change boolean;
begin
  if coalesce(length(p_password), 0) < 1 or length(p_password) > 128 then return; end if;
  select c.password_hash, c.must_change_password into v_hash, v_change
    from public.student_credentials c where c.student_id = trim(p_student_id);
  if v_hash is null or extensions.crypt(p_password, v_hash) <> v_hash then return; end if;
  return query select s.id, v_change from public.students s where s.id = trim(p_student_id);
end;
$$;

create or replace function public.set_student_password(p_student_id text, p_password text)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  if length(coalesce(p_password, '')) < 10 or length(p_password) > 128 then return false; end if;
  if not exists (select 1 from public.students where id = trim(p_student_id)) then return false; end if;
  insert into public.student_credentials(student_id, password_hash, password_changed_at, must_change_password)
  values (trim(p_student_id), extensions.crypt(p_password, extensions.gen_salt('bf', 12)), now(), true)
  on conflict (student_id) do update
    set password_hash = excluded.password_hash,
        password_changed_at = excluded.password_changed_at,
        must_change_password = true;
  return true;
end;
$$;

create or replace function public.change_student_password(
  p_student_id text, p_current_password text, p_new_password text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare v_hash text;
begin
  if length(coalesce(p_new_password, '')) < 10 or length(p_new_password) > 128 then return false; end if;
  select password_hash into v_hash from public.student_credentials where student_id = trim(p_student_id);
  if v_hash is null or extensions.crypt(p_current_password, v_hash) <> v_hash then return false; end if;
  update public.student_credentials
    set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 12)),
        password_changed_at = now(), must_change_password = false
    where student_id = trim(p_student_id);
  return true;
end;
$$;

revoke all on function public.verify_student_login(text, text) from public, anon, authenticated;
revoke all on function public.set_student_password(text, text) from public, anon, authenticated;
revoke all on function public.change_student_password(text, text, text) from public, anon, authenticated;
grant execute on function public.verify_student_login(text, text) to service_role;
grant execute on function public.set_student_password(text, text) to service_role;
grant execute on function public.change_student_password(text, text, text) to service_role;
