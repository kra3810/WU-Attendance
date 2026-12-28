/* generated incrementally from the currently deployed function definition */
-- Incremental attendance writes. Snapshot revisions continue to synchronize master data,
-- but attendance_logs are now written only by apply_attendance_batch().

do $migration$
declare
  v_definition text;
  v_start integer;
  v_end integer;
begin
  v_definition := pg_get_functiondef('public.sync_attendance_snapshot()'::regprocedure);

  v_start := strpos(v_definition, '  insert into public.attendance_logs (');
  v_end := strpos(v_definition, '  insert into public.default_slots', v_start);
  if v_start = 0 or v_end = 0 then
    raise exception 'Could not find attendance upsert block in sync_attendance_snapshot()';
  end if;
  v_definition :=
    substring(v_definition from 1 for v_start - 1)
    || '  -- Attendance rows are written through apply_attendance_batch().' || E'\n\n'
    || substring(v_definition from v_end);

  v_start := strpos(v_definition, '  delete from public.attendance_logs target');
  v_end := strpos(v_definition, '  delete from public.unit_schedules target', v_start);
  if v_start = 0 or v_end = 0 then
    raise exception 'Could not find attendance delete block in sync_attendance_snapshot()';
  end if;
  v_definition :=
    substring(v_definition from 1 for v_start - 1)
    || '  -- Attendance rows are never deleted by master-data snapshot synchronization.' || E'\n\n'
    || substring(v_definition from v_end);

  execute v_definition;
end;
$migration$;

create table if not exists public.app_sync_state (
  sync_key text primary key,
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);
insert into public.app_sync_state(sync_key, revision)
select 'global', coalesce(max(revision), 0) from public.state_revisions
on conflict (sync_key) do nothing;
alter table public.app_sync_state enable row level security;
revoke all on table public.app_sync_state from public, anon, authenticated;

create table if not exists public.app_sync_history (
  id text primary key,
  event_at timestamptz not null,
  payload jsonb not null
);
create index if not exists idx_app_sync_history_event_at
  on public.app_sync_history(event_at desc);
alter table public.app_sync_history enable row level security;
revoke all on table public.app_sync_history from public, anon, authenticated;

create or replace function public.bump_app_sync_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.app_sync_state
  set revision = revision + 1, updated_at = now()
  where sync_key = 'global';
  return new;
end;
$$;
revoke all on function public.bump_app_sync_revision() from public, anon, authenticated;
drop trigger if exists trg_state_revisions_bump_sync_revision on public.state_revisions;
create trigger trg_state_revisions_bump_sync_revision
after insert on public.state_revisions
for each row execute function public.bump_app_sync_revision();

create or replace function public.attendance_time_ranges_overlap(p_left text, p_right text)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select exists (
    select 1
    from regexp_matches(coalesce(p_left, ''), '([0-2][0-9]):([0-5][0-9])\s*[-–]\s*([0-2][0-9]):([0-5][0-9])', 'g') as l(parts)
    cross join regexp_matches(coalesce(p_right, ''), '([0-2][0-9]):([0-5][0-9])\s*[-–]\s*([0-2][0-9]):([0-5][0-9])', 'g') as r(parts)
    where
      (l.parts[1]::integer * 60 + l.parts[2]::integer) <
      (r.parts[3]::integer * 60 + r.parts[4]::integer)
      and
      (r.parts[1]::integer * 60 + r.parts[2]::integer) <
      (l.parts[3]::integer * 60 + l.parts[4]::integer)
  );
$$;
revoke all on function public.attendance_time_ranges_overlap(text, text) from public, anon, authenticated;

create or replace function public.apply_attendance_batch(
  p_entries jsonb,
  p_deleted_ids text[],
  p_unit_code text,
  p_actor text,
  p_history jsonb
)
returns table(revision bigint, upserted integer, deleted integer, history_added integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_group record;
  v_revision bigint;
  v_upserted integer := 0;
  v_deleted integer := 0;
  v_history_added integer := 0;
begin
  if jsonb_typeof(coalesce(p_entries, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_entries, '[]'::jsonb)) > 2000 then
    raise exception using errcode = '22023', message = 'Invalid attendance batch size';
  end if;
  if jsonb_typeof(coalesce(p_history, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_history, '[]'::jsonb)) > 500 then
    raise exception using errcode = '22023', message = 'Invalid attendance history batch';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as x(
      id text, "date" date, "unitCode" text, "studentId" text,
      category text, "timeText" text, minutes integer, "manualPoints" numeric,
      "scoreReason" text, "createdBy" text
    )
    where nullif(x.id, '') is null or x."date" is null
       or nullif(x."unitCode", '') is null or nullif(x."studentId", '') is null
  ) then
    raise exception using errcode = '22023', message = 'Attendance entry is missing required fields';
  end if;

  if p_unit_code is not null and exists (
    select 1
    from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as x(
      id text, "date" date, "unitCode" text, "studentId" text
    )
    where x."unitCode" <> p_unit_code
  ) then
    raise exception using errcode = '42501', message = 'Unit cannot write attendance for another unit';
  end if;

  if p_unit_code is not null and exists (
    select 1 from public.attendance_logs old
    where old.id = any(coalesce(p_deleted_ids, array[]::text[]))
      and old.unit_code <> p_unit_code
  ) then
    raise exception using errcode = '42501', message = 'Unit cannot delete attendance for another unit';
  end if;

  for v_group in
    select distinct x."studentId" as student_id, x."date" as work_date
    from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as x(
      "studentId" text, "date" date
    )
    order by x."studentId", x."date"
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_group.student_id || ':' || v_group.work_date::text, 0));
  end loop;

  if exists (
    select 1
    from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as x(
      id text, "date" date, "studentId" text, "timeText" text, minutes integer
    )
    join public.attendance_logs old
      on old.student_id = x."studentId"
     and old.work_date = x."date"
     and old.id <> x.id
     and old.id <> all(coalesce(p_deleted_ids, array[]::text[]))
    where coalesce(x.minutes, 0) > 0
      and old.minutes > 0
      and public.attendance_time_ranges_overlap(coalesce(x."timeText", ''), old.time_text)
  ) then
    raise exception using errcode = '23P01', message = 'Attendance time overlaps an existing record';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as x(
      id text, "date" date, "studentId" text, "timeText" text, minutes integer
    )
    join jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as y(
      id text, "date" date, "studentId" text, "timeText" text, minutes integer
    )
      on y."studentId" = x."studentId"
     and y."date" = x."date"
     and y.id > x.id
    where coalesce(x.minutes, 0) > 0
      and coalesce(y.minutes, 0) > 0
      and public.attendance_time_ranges_overlap(coalesce(x."timeText", ''), coalesce(y."timeText", ''))
  ) then
    raise exception using errcode = '23P01', message = 'Attendance entries in this batch overlap';
  end if;

  delete from public.attendance_logs
  where id = any(coalesce(p_deleted_ids, array[]::text[]))
    and (p_unit_code is null or unit_code = p_unit_code);
  get diagnostics v_deleted = row_count;

  insert into public.attendance_logs (
    id, work_date, unit_code, student_id, category, time_text, minutes,
    manual_points, score_reason, created_by
  )
  select
    x.id, x."date", x."unitCode", x."studentId",
    coalesce(x.category, ''), coalesce(x."timeText", ''),
    coalesce(x.minutes, 0), x."manualPoints",
    coalesce(x."scoreReason", ''), coalesce(nullif(x."createdBy", ''), p_actor, '')
  from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as x(
    id text, "date" date, "unitCode" text, "studentId" text,
    category text, "timeText" text, minutes integer, "manualPoints" numeric,
    "scoreReason" text, "createdBy" text
  )
  on conflict (id) do update set
    work_date = excluded.work_date,
    unit_code = excluded.unit_code,
    student_id = excluded.student_id,
    category = excluded.category,
    time_text = excluded.time_text,
    minutes = excluded.minutes,
    manual_points = excluded.manual_points,
    score_reason = excluded.score_reason,
    updated_at = now();
  get diagnostics v_upserted = row_count;

  if p_unit_code is null and jsonb_array_length(coalesce(p_history, '[]'::jsonb)) > 0 then
    insert into public.app_sync_history(id, event_at, payload)
    select item.value ->> 'id', (item.value ->> 'at')::timestamptz, item.value
    from jsonb_array_elements(p_history) as item(value)
    where nullif(item.value ->> 'id', '') is not null
      and nullif(item.value ->> 'at', '') is not null
    on conflict (id) do nothing;
    get diagnostics v_history_added = row_count;

    delete from public.app_sync_history
    where id in (
      select id from public.app_sync_history
      order by event_at desc
      offset 500
    );
  end if;

  if v_upserted > 0 or v_deleted > 0 or v_history_added > 0 then
    update public.app_sync_state
    set revision = revision + 1, updated_at = now()
    where sync_key = 'global'
    returning app_sync_state.revision into v_revision;
  else
    select s.revision into v_revision
    from public.app_sync_state s where s.sync_key = 'global';
  end if;

  return query select coalesce(v_revision, 0), v_upserted, v_deleted, v_history_added;
end;
$$;
revoke all on function public.apply_attendance_batch(jsonb, text[], text, text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_attendance_batch(jsonb, text[], text, text, jsonb) to service_role;

alter table public.unit_credentials
  alter column must_change_password set default false;
update public.unit_credentials set must_change_password = false
where must_change_password is distinct from false;

create or replace function public.change_unit_password(
  p_unit_code text, p_current_password text, p_new_password text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare v_hash text;
begin
  if length(coalesce(p_new_password, '')) < 4 or length(p_new_password) > 128 then return false; end if;
  select password_hash into v_hash from public.unit_credentials
  where upper(unit_code) = upper(trim(p_unit_code));
  if v_hash is null or extensions.crypt(p_current_password, v_hash) <> v_hash then return false; end if;
  update public.unit_credentials
    set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 12)),
        must_change_password = false, updated_at = now()
    where upper(unit_code) = upper(trim(p_unit_code));
  return true;
end;
$$;
revoke all on function public.change_unit_password(text, text, text) from public, anon, authenticated;
grant execute on function public.change_unit_password(text, text, text) to service_role;

create or replace function public.set_unit_password(p_unit_code text, p_password text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare v_code text;
begin
  if length(coalesce(p_password, '')) < 4 or length(p_password) > 128 then return false; end if;
  insert into public.unit_credentials(unit_code, password_hash, must_change_password, updated_at)
  select u.code, extensions.crypt(p_password, extensions.gen_salt('bf', 12)), false, now()
  from public.units u where upper(u.code) = upper(trim(p_unit_code))
  on conflict (unit_code) do update
    set password_hash = excluded.password_hash, must_change_password = false, updated_at = now()
  returning unit_code into v_code;
  return v_code is not null;
end;
$$;
revoke all on function public.set_unit_password(text, text) from public, anon, authenticated;
grant execute on function public.set_unit_password(text, text) to service_role;

create or replace function public.ensure_default_unit_credentials()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.unit_credentials(unit_code, password_hash, must_change_password, updated_at)
  values (new.code, extensions.crypt('1234', extensions.gen_salt('bf', 12)), false, now())
  on conflict (unit_code) do nothing;
  return new;
end;
$$;
revoke all on function public.ensure_default_unit_credentials() from public, anon, authenticated;
drop trigger if exists trg_units_default_credentials on public.units;
create trigger trg_units_default_credentials
after insert on public.units
for each row execute function public.ensure_default_unit_credentials();
