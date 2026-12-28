-- Attendance security hardening and server-side credential verification.
-- Supabase CLI is not installed in the active workspace; this migration is
-- applied through the connected Supabase management tool and mirrored locally.

-- Passwords must never be present in the browser-readable revision payload.
update public.state_revisions r
set payload = jsonb_set(
  jsonb_set(
    r.payload,
    '{sports}',
    coalesce((
      select jsonb_agg(item.value - 'password' order by item.ordinality)
      from jsonb_array_elements(coalesce(r.payload->'sports', '[]'::jsonb))
        with ordinality as item(value, ordinality)
    ), '[]'::jsonb),
    true
  ),
  '{depts}',
  coalesce((
    select jsonb_agg(item.value - 'password' order by item.ordinality)
    from jsonb_array_elements(coalesce(r.payload->'depts', '[]'::jsonb))
      with ordinality as item(value, ordinality)
  ), '[]'::jsonb),
  true
)
where jsonb_typeof(r.payload->'sports') = 'array'
   or jsonb_typeof(r.payload->'depts') = 'array';

-- Direct Data API access is not part of this app's architecture.
revoke all on table public.state_revisions from anon, authenticated;

-- Event-trigger function is invoked by PostgreSQL's DDL event machinery,
-- not by API clients. Remove its default PUBLIC RPC execute privilege.
revoke all on function public.rls_auto_enable() from public, anon, authenticated;

-- Student passwords are provisioned by an administrator; student ID alone
-- is not an authentication factor.
create table if not exists public.student_credentials (
  student_id text primary key references public.students(id) on update cascade on delete cascade,
  password_hash text not null,
  password_changed_at timestamptz not null default now()
);
alter table public.student_credentials enable row level security;
revoke all on table public.student_credentials from anon, authenticated;
grant all on table public.student_credentials to service_role;

-- Existing unit hashes use bcrypt. Force a password change after first login,
-- then transparently upgrade old bcrypt cost-6 hashes to cost 12.
alter table public.unit_credentials
  add column if not exists must_change_password boolean not null default true;

create or replace function public.verify_unit_login(p_unit_code text, p_password text)
returns table(unit_code text, unit_type text, unit_name text, must_change_password boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_hash text;
  v_requires_change boolean;
begin
  if coalesce(length(p_password), 0) < 1 or length(p_password) > 128 then
    return;
  end if;

  select c.password_hash, c.must_change_password
    into v_hash, v_requires_change
  from public.unit_credentials c
  where upper(c.unit_code) = upper(trim(p_unit_code));

  if v_hash is null or extensions.crypt(p_password, v_hash) <> v_hash then
    return;
  end if;

  if substring(v_hash from 5 for 2)::integer < 12 then
    update public.unit_credentials
      set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 12)),
          updated_at = now()
      where upper(public.unit_credentials.unit_code) = upper(trim(p_unit_code));
  end if;

  return query
    select u.code, u.type, u.name, v_requires_change
    from public.units u
    where upper(u.code) = upper(trim(p_unit_code));
end;
$$;

create or replace function public.verify_student_login(p_student_id text, p_password text)
returns table(student_id text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_hash text;
begin
  if coalesce(length(p_password), 0) < 1 or length(p_password) > 128 then
    return;
  end if;

  select c.password_hash into v_hash
  from public.student_credentials c
  where c.student_id = trim(p_student_id);

  if v_hash is null or extensions.crypt(p_password, v_hash) <> v_hash then
    return;
  end if;

  return query select s.id from public.students s where s.id = trim(p_student_id);
end;
$$;

create or replace function public.set_student_password(p_student_id text, p_password text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if length(coalesce(p_password, '')) < 10 or length(p_password) > 128 then
    return false;
  end if;
  if not exists (select 1 from public.students where id = trim(p_student_id)) then
    return false;
  end if;

  insert into public.student_credentials(student_id, password_hash, password_changed_at)
  values (trim(p_student_id), extensions.crypt(p_password, extensions.gen_salt('bf', 12)), now())
  on conflict (student_id) do update
    set password_hash = excluded.password_hash,
        password_changed_at = excluded.password_changed_at;
  return true;
end;
$$;

create or replace function public.change_unit_password(
  p_unit_code text, p_current_password text, p_new_password text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_hash text;
begin
  if length(coalesce(p_new_password, '')) < 10 or length(p_new_password) > 128 then
    return false;
  end if;

  select password_hash into v_hash
  from public.unit_credentials
  where upper(unit_code) = upper(trim(p_unit_code));

  if v_hash is null or extensions.crypt(p_current_password, v_hash) <> v_hash then
    return false;
  end if;

  update public.unit_credentials
    set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 12)),
        must_change_password = false,
        updated_at = now()
    where upper(unit_code) = upper(trim(p_unit_code));
  return true;
end;
$$;

revoke all on function public.verify_unit_login(text, text) from public, anon, authenticated;
revoke all on function public.verify_student_login(text, text) from public, anon, authenticated;
revoke all on function public.set_student_password(text, text) from public, anon, authenticated;
revoke all on function public.change_unit_password(text, text, text) from public, anon, authenticated;
grant execute on function public.verify_unit_login(text, text) to service_role;
grant execute on function public.verify_student_login(text, text) to service_role;
grant execute on function public.set_student_password(text, text) to service_role;
grant execute on function public.change_unit_password(text, text, text) to service_role;

-- Cover foreign keys flagged by Supabase Performance Advisor.
create index if not exists idx_activity_selections_student
  on public.assignment_activity_selections(student_id);
create index if not exists idx_activity_selections_unit
  on public.assignment_activity_selections(unit_code);
create index if not exists idx_event_schedule_entries_unit
  on public.event_schedule_entries(unit_code);
create index if not exists idx_student_assignments_student
  on public.student_assignments(student_id);
create index if not exists idx_unit_benefits_unit
  on public.unit_benefits(unit_code);
create index if not exists idx_unit_staffing_targets_unit
  on public.unit_staffing_targets(unit_code);
create index if not exists idx_data_import_batches_event
  on public.data_import_batches(event_id);
