-- 002_sync_snapshot_to_relational.sql
-- Keep the current web client's revision-based API, while maintaining
-- queryable relational tables in the same transaction as every snapshot insert.

create or replace function public.sync_attendance_snapshot()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_unit jsonb;
  v_password text;
begin
  if jsonb_typeof(new.payload -> 'sports') is distinct from 'array'
     or jsonb_typeof(new.payload -> 'depts') is distinct from 'array'
     or jsonb_typeof(new.payload -> 'students') is distinct from 'array'
     or jsonb_typeof(new.payload -> 'logs') is distinct from 'array' then
    raise exception 'Attendance snapshot has an invalid data shape';
  end if;

  -- Units: combine sports and departments into one master table.
  insert into public.units (
    code, type, name, date_mode, start_date, end_date, work_dates, work_date_notes
  )
  select
    unit.value ->> 'code',
    unit.unit_type,
    coalesce(unit.value ->> 'name', ''),
    case when unit.value ->> 'dateMode' = 'custom' then 'custom' else 'range' end,
    nullif(unit.value ->> 'startDate', '')::date,
    nullif(unit.value ->> 'endDate', '')::date,
    case
      when jsonb_typeof(unit.value -> 'workDates') = 'array' then
        array(select d from jsonb_array_elements_text(unit.value -> 'workDates') as d)
      else
        array(
          select part
          from regexp_split_to_table(coalesce(unit.value ->> 'workDates', ''), '[,;[:space:]]+') as part
          where part <> ''
        )
    end,
    coalesce(unit.value -> 'workDateNotes', '{}'::jsonb)
  from (
    select 'sport'::text as unit_type, item.value
    from jsonb_array_elements(new.payload -> 'sports') as item(value)
    union all
    select 'dept'::text as unit_type, item.value
    from jsonb_array_elements(new.payload -> 'depts') as item(value)
  ) as unit
  where nullif(unit.value ->> 'code', '') is not null
  on conflict (code) do update set
    type = excluded.type,
    name = excluded.name,
    date_mode = excluded.date_mode,
    start_date = excluded.start_date,
    end_date = excluded.end_date,
    work_dates = excluded.work_dates,
    work_date_notes = excluded.work_date_notes;

  -- Keep unit passwords out of the normalized credential table as hashes.
  -- The legacy snapshot still contains demo passwords for the current test login.
  for v_unit in
    select item.value
    from (
      select value from jsonb_array_elements(new.payload -> 'sports')
      union all
      select value from jsonb_array_elements(new.payload -> 'depts')
    ) as item
  loop
    v_password := v_unit ->> 'password';
    if nullif(v_password, '') is not null then
      insert into public.unit_credentials (unit_code, password_hash)
      values (
        v_unit ->> 'code',
        extensions.crypt(v_password, extensions.gen_salt('bf'))
      )
      on conflict (unit_code) do update
        set password_hash = excluded.password_hash,
            updated_at = now()
        where extensions.crypt(v_password, unit_credentials.password_hash)
              is distinct from unit_credentials.password_hash;
    end if;
  end loop;

  -- Students.
  insert into public.students (
    id, name, faculty, unit_code, enrolled_sport, eligible,
    merit_category, date_source, work_plan
  )
  select
    student.value ->> 'id',
    coalesce(student.value ->> 'name', ''),
    coalesce(student.value ->> 'faculty', '-'),
    nullif(student.value ->> 'unitCode', ''),
    coalesce(student.value ->> 'enrolledSport', ''),
    coalesce(nullif(student.value ->> 'eligible', '')::boolean, true),
    coalesce(student.value ->> 'meritCategory', ''),
    coalesce(student.value ->> 'dateSource', 'unit'),
    case
      when jsonb_typeof(student.value -> 'workPlan') = 'object'
        then student.value -> 'workPlan'
      else '{}'::jsonb
    end
  from jsonb_array_elements(new.payload -> 'students') as student(value)
  where nullif(student.value ->> 'id', '') is not null
  on conflict (id) do update set
    name = excluded.name,
    faculty = excluded.faculty,
    unit_code = excluded.unit_code,
    enrolled_sport = excluded.enrolled_sport,
    eligible = excluded.eligible,
    merit_category = excluded.merit_category,
    date_source = excluded.date_source,
    work_plan = excluded.work_plan;

  -- Unit schedule overrides.
  insert into public.unit_schedules (unit_code, work_date, is_open, slots)
  select
    schedule.unit_code,
    nullif(entry.value ->> 'date', '')::date,
    coalesce(nullif(entry.value ->> 'open', '')::boolean, true),
    case when jsonb_typeof(entry.value -> 'slots') = 'array'
      then entry.value -> 'slots' else '[]'::jsonb end
  from jsonb_each(coalesce(new.payload -> 'unitSchedules', '{}'::jsonb))
    as schedule(unit_code, entries)
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(schedule.entries) = 'array'
      then schedule.entries else '[]'::jsonb end
  ) as entry(value)
  where nullif(entry.value ->> 'date', '') is not null
  on conflict (unit_code, work_date) do update set
    is_open = excluded.is_open,
    slots = excluded.slots,
    updated_at = now();

  -- Notes by unit and date.
  insert into public.daily_notes (unit_code, work_date, note)
  select
    notes.unit_code,
    nullif(note_row.work_date, '')::date,
    coalesce(note_row.note_value #>> '{}', '')
  from jsonb_each(coalesce(new.payload -> 'dailyNotes', '{}'::jsonb))
    as notes(unit_code, entries)
  cross join lateral jsonb_each(
    case when jsonb_typeof(notes.entries) = 'object'
      then notes.entries else '{}'::jsonb end
  ) as note_row(work_date, note_value)
  where nullif(note_row.work_date, '') is not null
  on conflict (unit_code, work_date) do update set
    note = excluded.note,
    updated_at = now();

  -- Attendance logs.
  insert into public.attendance_logs (
    id, work_date, unit_code, student_id, category, time_text,
    minutes, manual_points, score_reason, created_by
  )
  select
    log.value ->> 'id',
    nullif(log.value ->> 'date', '')::date,
    log.value ->> 'unitCode',
    log.value ->> 'studentId',
    coalesce(log.value ->> 'category', ''),
    coalesce(log.value ->> 'timeText', ''),
    coalesce(nullif(log.value ->> 'minutes', '')::integer, 0),
    nullif(log.value ->> 'manualPoints', '')::numeric,
    coalesce(log.value ->> 'scoreReason', ''),
    coalesce(log.value ->> 'createdBy', '')
  from jsonb_array_elements(new.payload -> 'logs') as log(value)
  where nullif(log.value ->> 'id', '') is not null
  on conflict (id) do update set
    work_date = excluded.work_date,
    unit_code = excluded.unit_code,
    student_id = excluded.student_id,
    category = excluded.category,
    time_text = excluded.time_text,
    minutes = excluded.minutes,
    manual_points = excluded.manual_points,
    score_reason = excluded.score_reason,
    created_by = excluded.created_by,
    updated_at = now();

  -- Default time slots and application settings.
  insert into public.default_slots (id, label, start_time, end_time, sort_order)
  select
    slot.value ->> 'id',
    coalesce(slot.value ->> 'label', ''),
    coalesce(slot.value ->> 'start', ''),
    coalesce(slot.value ->> 'end', ''),
    slot.ordinality::integer - 1
  from jsonb_array_elements(coalesce(new.payload -> 'defaultSlots', '[]'::jsonb))
    with ordinality as slot(value, ordinality)
  where nullif(slot.value ->> 'id', '') is not null
  on conflict (id) do update set
    label = excluded.label,
    start_time = excluded.start_time,
    end_time = excluded.end_time,
    sort_order = excluded.sort_order;

  insert into public.app_settings (key, value)
  select setting.key, setting.value
  from jsonb_each(coalesce(new.payload -> 'settings', '{}'::jsonb))
    as setting(key, value)
  on conflict (key) do update set
    value = excluded.value,
    updated_at = now();

  -- Contact letters.
  insert into public.contact_letters (
    id, unit_code, unit_type, student_id, student_name,
    message, sent_at, status
  )
  select
    letter.value ->> 'id',
    coalesce(letter.value ->> 'unitCode', ''),
    coalesce(letter.value ->> 'unitType', ''),
    coalesce(letter.value ->> 'studentId', ''),
    coalesce(letter.value ->> 'studentName', ''),
    coalesce(letter.value ->> 'message', ''),
    coalesce(nullif(letter.value ->> 'sentAt', '')::timestamptz, now()),
    coalesce(letter.value ->> 'status', 'open')
  from jsonb_array_elements(coalesce(new.payload -> 'letters', '[]'::jsonb))
    as letter(value)
  where nullif(letter.value ->> 'id', '') is not null
  on conflict (id) do update set
    unit_code = excluded.unit_code,
    unit_type = excluded.unit_type,
    student_id = excluded.student_id,
    student_name = excluded.student_name,
    message = excluded.message,
    sent_at = excluded.sent_at,
    status = excluded.status;

  -- Audit history is materialized separately for filtering/reporting.
  insert into public.history_events (id, at, actor, changes)
  select
    event.value ->> 'id',
    coalesce(nullif(event.value ->> 'at', '')::timestamptz, now()),
    coalesce(event.value ->> 'actor', 'ระบบ'),
    case when jsonb_typeof(event.value -> 'changes') = 'array'
      then event.value -> 'changes' else '[]'::jsonb end
  from jsonb_array_elements(coalesce(new.history, '[]'::jsonb)) as event(value)
  where nullif(event.value ->> 'id', '') is not null
  on conflict (id) do update set
    at = excluded.at,
    actor = excluded.actor,
    changes = excluded.changes;

  -- Remove rows deleted from the current full-state snapshot.
  delete from public.attendance_logs target
  where not exists (
    select 1
    from jsonb_array_elements(new.payload -> 'logs') as item(value)
    where item.value ->> 'id' = target.id
  );

  delete from public.students target
  where not exists (
    select 1
    from jsonb_array_elements(new.payload -> 'students') as item(value)
    where item.value ->> 'id' = target.id
  );

  delete from public.unit_schedules target
  where not exists (
    select 1
    from jsonb_each(coalesce(new.payload -> 'unitSchedules', '{}'::jsonb))
      as schedule(unit_code, entries)
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(schedule.entries) = 'array'
        then schedule.entries else '[]'::jsonb end
    ) as item(value)
    where schedule.unit_code = target.unit_code
      and item.value ->> 'date' = target.work_date::text
  );

  delete from public.daily_notes target
  where not exists (
    select 1
    from jsonb_each(coalesce(new.payload -> 'dailyNotes', '{}'::jsonb))
      as notes(unit_code, entries)
    cross join lateral jsonb_each(
      case when jsonb_typeof(notes.entries) = 'object'
        then notes.entries else '{}'::jsonb end
    ) as item(work_date, note_value)
    where notes.unit_code = target.unit_code
      and item.work_date = target.work_date::text
  );

  delete from public.unit_credentials target
  where not exists (
    select 1 from public.units unit
    where unit.code = target.unit_code
  );

  delete from public.units target
  where not exists (
    select 1
    from (
      select value ->> 'code' as code
      from jsonb_array_elements(new.payload -> 'sports')
      union all
      select value ->> 'code' as code
      from jsonb_array_elements(new.payload -> 'depts')
    ) as current_units
    where current_units.code = target.code
  );

  delete from public.default_slots target
  where not exists (
    select 1
    from jsonb_array_elements(coalesce(new.payload -> 'defaultSlots', '[]'::jsonb)) as item(value)
    where item.value ->> 'id' = target.id
  );

  delete from public.app_settings target
  where not (coalesce(new.payload -> 'settings', '{}'::jsonb) ? target.key);

  delete from public.contact_letters target
  where not exists (
    select 1
    from jsonb_array_elements(coalesce(new.payload -> 'letters', '[]'::jsonb)) as item(value)
    where item.value ->> 'id' = target.id
  );

  delete from public.history_events target
  where not exists (
    select 1
    from jsonb_array_elements(coalesce(new.history, '[]'::jsonb)) as item(value)
    where item.value ->> 'id' = target.id
  );

  return new;
end;
$$;

drop trigger if exists trg_sync_attendance_snapshot on public.state_revisions;
create trigger trg_sync_attendance_snapshot
after insert on public.state_revisions
for each row execute function public.sync_attendance_snapshot();
