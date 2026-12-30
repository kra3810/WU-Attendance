-- Supabase PostgreSQL Schema for Walailak University Attendance System
-- Run this file in Supabase Dashboard > SQL Editor.
-- Safe to run multiple times (idempotent).

-- =====================================================================
-- 0. Helper trigger for updated_at timestamps
-- =====================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- =====================================================================
-- 1. Drop-in Sync Table (Option B: immediate switch for server.mjs)
--    Compatible with public/shared-client.js & public/shared-merge.mjs
-- =====================================================================
create table if not exists public.state_revisions (
  revision   bigint primary key check (revision >= 1),
  saved_at   timestamptz not null default now(),
  payload    jsonb not null,
  history    jsonb not null default '[]'::jsonb,
  -- Snapshot without plannedActivities; the API reads this instead of the full payload.
  payload_core jsonb generated always as (payload - 'plannedActivities'::text) stored
);

create index if not exists idx_state_revisions_saved_at
  on public.state_revisions (saved_at desc);

alter table public.state_revisions enable row level security;
-- Deny all direct browser/anon access by default.
-- server.mjs accesses this table strictly with SUPABASE_SERVICE_ROLE_KEY.

-- =====================================================================
-- 2. Normalized Relational Schema (Option A: production queries,
--    reporting, Realtime, and role-based RLS)
-- =====================================================================

-- Units (sports + departments)
create table if not exists public.units (
  code            text primary key,
  type            text not null check (type in ('sport', 'dept')),
  name            text not null,
  date_mode       text not null default 'range' check (date_mode in ('range', 'custom')),
  start_date      date,
  end_date        date,
  work_dates      text[] not null default '{}',
  work_date_notes jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

drop trigger if exists trg_units_updated_at on public.units;
create trigger trg_units_updated_at
  before update on public.units
  for each row execute function public.set_updated_at();

-- Keep authentication secrets separated from public unit profile data.
-- Migrate away from plaintext passwords to Supabase Auth or bcrypt/argon2 hashes before production.
create table if not exists public.unit_credentials (
  unit_code       text primary key references public.units (code) on delete cascade,
  password_hash   text not null,
  updated_at      timestamptz not null default now()
);

-- Per-unit per-day schedule overrides & open/closed state
create table if not exists public.unit_schedules (
  unit_code   text not null references public.units (code) on delete cascade,
  work_date   date not null,
  is_open     boolean not null default true,
  slots       jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now(),
  primary key (unit_code, work_date)
);

-- Daily notes / descriptions per unit & date
create table if not exists public.daily_notes (
  unit_code   text not null references public.units (code) on delete cascade,
  work_date   date not null,
  note        text not null default '',
  updated_at  timestamptz not null default now(),
  primary key (unit_code, work_date)
);

-- Students
create table if not exists public.students (
  id              text primary key,
  name            text not null,
  faculty         text not null default '-',
  unit_code       text references public.units (code) on update cascade on delete set null,
  enrolled_sport  text not null default '',
  eligible        boolean not null default true,
  merit_category  text not null default '',
  date_source     text not null default 'unit',
  work_plan       jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists idx_students_unit_code
  on public.students (unit_code);

drop trigger if exists trg_students_updated_at on public.students;
create trigger trg_students_updated_at
  before update on public.students
  for each row execute function public.set_updated_at();

-- Attendance & manual merit score logs
create table if not exists public.attendance_logs (
  id             text primary key,
  work_date      date not null,
  unit_code      text not null references public.units (code) on update cascade on delete restrict,
  student_id     text not null references public.students (id) on update cascade on delete cascade,
  category       text not null,
  time_text      text not null default '',
  minutes        integer not null default 0 check (minutes >= 0),
  manual_points  numeric(6, 2),
  score_reason   text not null default '',
  created_by     text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists idx_attendance_logs_unit_date
  on public.attendance_logs (unit_code, work_date desc);

create index if not exists idx_attendance_logs_student_date
  on public.attendance_logs (student_id, work_date desc);

-- Prevent duplicate manual score records for the same student + unit + date
create unique index if not exists idx_attendance_logs_unique_manual
  on public.attendance_logs (student_id, unit_code, work_date)
  where manual_points is not null;

drop trigger if exists trg_attendance_logs_updated_at on public.attendance_logs;
create trigger trg_attendance_logs_updated_at
  before update on public.attendance_logs
  for each row execute function public.set_updated_at();

-- Default time slots
create table if not exists public.default_slots (
  id          text primary key,
  label       text not null,
  start_time  text not null,
  end_time    text not null,
  sort_order  integer not null default 0
);

-- Application settings (dailyMax, categoryCaps, etc.)
create table if not exists public.app_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);

-- Contact letters to admin (matches frontend letter payload exactly)
create table if not exists public.contact_letters (
  id            text primary key,
  unit_code     text not null default '',
  unit_type     text not null default '',
  student_id    text not null default '',
  student_name  text not null default '',
  message       text not null,
  sent_at       timestamptz not null default now(),
  status        text not null default 'open',
  created_at    timestamptz not null default now()
);

create index if not exists idx_contact_letters_sent_at
  on public.contact_letters (sent_at desc);

-- Audit / change history events
create table if not exists public.history_events (
  id          text primary key,
  at          timestamptz not null default now(),
  actor       text not null default 'ระบบ',
  changes     jsonb not null default '[]'::jsonb
);

create index if not exists idx_history_events_at
  on public.history_events (at desc);

-- =====================================================================
-- 3. Row Level Security (RLS)
--    Locked down by default so anon/public cannot read or modify student data.
--    Add Supabase Auth policies when connecting direct client queries.
-- =====================================================================
alter table public.units enable row level security;
alter table public.unit_credentials enable row level security;
alter table public.unit_schedules enable row level security;
alter table public.daily_notes enable row level security;
alter table public.students enable row level security;
alter table public.attendance_logs enable row level security;
alter table public.default_slots enable row level security;
alter table public.app_settings enable row level security;
alter table public.contact_letters enable row level security;
alter table public.history_events enable row level security;

-- Example future Auth policies (uncomment and tailor to your JWT claims / user_roles table):
-- create policy "admin_full_access_students" on public.students
--   for all to authenticated
--   using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
--   with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
--
-- create policy "student_read_own_logs" on public.attendance_logs
--   for select to authenticated
--   using (student_id = (auth.jwt() -> 'app_metadata' ->> 'student_id'));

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

-- 20261228_event_data_model.sql
-- Event-aware normalized data model for Tumpang Games 52.
-- The existing state_revisions API remains the compatibility and sync boundary.

create table if not exists public.events (
  id text primary key,
  code text not null unique,
  name text not null,
  start_date date,
  end_date date,
  venue text not null default '',
  timezone text not null default 'Asia/Bangkok',
  description text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date)
);

drop trigger if exists trg_events_updated_at on public.events;
create trigger trg_events_updated_at
  before update on public.events
  for each row execute function public.set_updated_at();

alter table public.units
  add column if not exists event_id text references public.events(id) on delete cascade,
  add column if not exists committee_name text not null default '',
  add column if not exists venue text not null default '',
  add column if not exists coordinator_name text not null default '',
  add column if not exists coordinator_phone text not null default '',
  add column if not exists requested_students integer not null default 0 check (requested_students >= 0),
  add column if not exists self_recruited integer not null default 0 check (self_recruited >= 0),
  add column if not exists central_recruited integer not null default 0 check (central_recruited >= 0),
  add column if not exists unallocated_recruited integer not null default 0 check (unallocated_recruited >= 0),
  add column if not exists recruitment_source text not null default 'unclassified',
  add column if not exists updated_on date,
  add column if not exists expected_days integer,
  add column if not exists expected_hours_per_day numeric(5,2),
  add column if not exists course_score_max numeric(6,2),
  add column if not exists source_workbook text not null default '',
  add column if not exists source_sheet text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists sort_order integer not null default 0;

create index if not exists idx_units_event_type
  on public.units(event_id, type, sort_order);

alter table public.students
  add column if not exists phone text not null default '',
  add column if not exists course_enrolled boolean not null default false,
  add column if not exists course_code text not null default '',
  add column if not exists course_name text not null default '',
  add column if not exists shirt_size text not null default '',
  add column if not exists shirt_chest_inches numeric(5,2),
  add column if not exists shirt_length_inches numeric(5,2),
  add column if not exists eligibility_confirmed boolean not null default false,
  add column if not exists source_workbook text not null default '',
  add column if not exists source_sheet text not null default '',
  add column if not exists source_row integer;

create index if not exists idx_students_phone on public.students(phone);

create table if not exists public.student_assignments (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  student_id text not null references public.students(id) on update cascade on delete cascade,
  unit_code text not null references public.units(code) on update cascade on delete restrict,
  row_order integer not null default 0,
  recruitment_source text not null default 'unclassified',
  shirt_size text not null default '',
  shirt_chest_inches numeric(5,2),
  shirt_length_inches numeric(5,2),
  shirt_size_raw text not null default '',
  course_enrolled boolean not null default false,
  course_code text not null default '',
  course_name text not null default '',
  course_raw text not null default '',
  source_workbook text not null default '',
  source_sheet text not null default '',
  source_row integer,
  status text not null default 'active',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_student_assignments_event_student
  on public.student_assignments(event_id, student_id);
create index if not exists idx_student_assignments_event_unit
  on public.student_assignments(event_id, unit_code);
create index if not exists idx_student_assignments_unit_order
  on public.student_assignments(unit_code, row_order);

drop trigger if exists trg_student_assignments_updated_at on public.student_assignments;
create trigger trg_student_assignments_updated_at
  before update on public.student_assignments
  for each row execute function public.set_updated_at();

create table if not exists public.unit_staffing_targets (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  unit_code text references public.units(code) on update cascade on delete set null,
  label text not null,
  required_count integer not null default 0 check (required_count >= 0),
  self_recruited_count integer not null default 0 check (self_recruited_count >= 0),
  central_recruited_count integer not null default 0 check (central_recruited_count >= 0),
  unallocated_count integer not null default 0 check (unallocated_count >= 0),
  notes text not null default '',
  source_workbook text not null default '',
  source_sheet text not null default '',
  source_row integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_staffing_targets_event_unit
  on public.unit_staffing_targets(event_id, unit_code);

drop trigger if exists trg_unit_staffing_targets_updated_at on public.unit_staffing_targets;
create trigger trg_unit_staffing_targets_updated_at
  before update on public.unit_staffing_targets
  for each row execute function public.set_updated_at();

create table if not exists public.unit_benefits (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  unit_code text not null references public.units(code) on update cascade on delete cascade,
  benefit_type text not null,
  name text not null,
  amount numeric(10,2),
  quantity numeric(10,2),
  unit_label text not null default '',
  max_points numeric(6,2),
  description text not null default '',
  source_workbook text not null default '',
  source_sheet text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_unit_benefits_event_unit
  on public.unit_benefits(event_id, unit_code, benefit_type);

drop trigger if exists trg_unit_benefits_updated_at on public.unit_benefits;
create trigger trg_unit_benefits_updated_at
  before update on public.unit_benefits
  for each row execute function public.set_updated_at();

create table if not exists public.event_schedule_entries (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  unit_code text references public.units(code) on update cascade on delete cascade,
  work_date date,
  activity_type text not null default 'custom',
  title text not null,
  venue text not null default '',
  source_label text not null default '',
  source_column text not null default '',
  duration_label text not null default '',
  expected_hours numeric(5,2),
  status text not null default 'scheduled',
  needs_review boolean not null default false,
  source_workbook text not null default '',
  source_sheet text not null default '',
  source_file text not null default '',
  notes text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_event_schedule_date
  on public.event_schedule_entries(event_id, work_date);
create index if not exists idx_event_schedule_unit_date
  on public.event_schedule_entries(event_id, unit_code, work_date);

drop trigger if exists trg_event_schedule_entries_updated_at on public.event_schedule_entries;
create trigger trg_event_schedule_entries_updated_at
  before update on public.event_schedule_entries
  for each row execute function public.set_updated_at();

create table if not exists public.assignment_activity_selections (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  assignment_id text not null references public.student_assignments(id) on delete cascade,
  student_id text not null references public.students(id) on update cascade on delete cascade,
  unit_code text not null references public.units(code) on update cascade on delete cascade,
  work_date date,
  activity_type text not null default 'work_day',
  merit_category text not null,
  merit_category_code text not null default '',
  planned_points numeric(6,2),
  expected_hours numeric(5,2),
  raw_value text not null default '',
  source_workbook text not null default '',
  source_sheet text not null default '',
  source_row integer,
  source_column text not null default '',
  status text not null default 'planned',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_activity_selections_event_student_date
  on public.assignment_activity_selections(event_id, student_id, work_date);
create index if not exists idx_activity_selections_assignment
  on public.assignment_activity_selections(assignment_id, work_date);

drop trigger if exists trg_activity_selections_updated_at on public.assignment_activity_selections;
create trigger trg_activity_selections_updated_at
  before update on public.assignment_activity_selections
  for each row execute function public.set_updated_at();

create table if not exists public.merit_categories (
  event_id text not null references public.events(id) on delete cascade,
  code text not null,
  name text not null,
  cap_points numeric(6,2) not null default 0 check (cap_points >= 0),
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (event_id, code)
);

create table if not exists public.event_calendar_entries (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  work_date date,
  activity_type text not null default 'custom',
  title text not null,
  venue text not null default '',
  source_file text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_event_calendar_date
  on public.event_calendar_entries(event_id, work_date);

drop trigger if exists trg_event_calendar_entries_updated_at on public.event_calendar_entries;
create trigger trg_event_calendar_entries_updated_at
  before update on public.event_calendar_entries
  for each row execute function public.set_updated_at();

create table if not exists public.data_import_batches (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  source_files jsonb not null default '[]'::jsonb,
  imported_at timestamptz not null default now(),
  imported_by text not null default 'ระบบ',
  summary jsonb not null default '{}'::jsonb,
  status text not null default 'completed'
);

create table if not exists public.data_import_issues (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  severity text not null default 'warning',
  code text not null,
  related_table text not null default '',
  unit_code text,
  student_id text,
  message text not null,
  raw_value text not null default '',
  source_workbook text not null default '',
  source_sheet text not null default '',
  source_row integer,
  source_column text not null default '',
  resolved_at timestamptz,
  resolved_by text,
  resolution_note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_data_import_issues_event_status
  on public.data_import_issues(event_id, resolved_at, severity);

alter table public.events enable row level security;
alter table public.student_assignments enable row level security;
alter table public.unit_staffing_targets enable row level security;
alter table public.unit_benefits enable row level security;
alter table public.event_schedule_entries enable row level security;
alter table public.assignment_activity_selections enable row level security;
alter table public.merit_categories enable row level security;
alter table public.event_calendar_entries enable row level security;
alter table public.data_import_batches enable row level security;
alter table public.data_import_issues enable row level security;

-- The server continues to write snapshots using a server-side Supabase secret key.
-- These tables intentionally have no anon/authenticated policies yet.

create or replace function public.sync_attendance_snapshot()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_unit jsonb;
  v_password text;
  v_event_id text;
begin
  if jsonb_typeof(new.payload -> 'sports') is distinct from 'array'
     or jsonb_typeof(new.payload -> 'depts') is distinct from 'array'
     or jsonb_typeof(new.payload -> 'students') is distinct from 'array'
     or jsonb_typeof(new.payload -> 'logs') is distinct from 'array' then
    raise exception 'Attendance snapshot has an invalid data shape';
  end if;

  if jsonb_typeof(new.payload -> 'event') is distinct from 'object'
     or nullif(new.payload #>> '{event,id}', '') is null then
    raise exception 'This server version requires an event-aware snapshot before writing to Supabase';
  end if;
  v_event_id := new.payload #>> '{event,id}';

  insert into public.events (id, code, name, start_date, end_date, venue, timezone, description)
  values (
    v_event_id,
    coalesce(nullif(new.payload #>> '{event,code}', ''), v_event_id),
    coalesce(nullif(new.payload #>> '{event,name}', ''), v_event_id),
    nullif(new.payload #>> '{event,startDate}', '')::date,
    nullif(new.payload #>> '{event,endDate}', '')::date,
    coalesce(new.payload #>> '{event,venue}', ''),
    coalesce(nullif(new.payload #>> '{event,timezone}', ''), 'Asia/Bangkok'),
    coalesce(new.payload #>> '{event,description}', '')
  )
  on conflict (id) do update set
    code = excluded.code,
    name = excluded.name,
    start_date = excluded.start_date,
    end_date = excluded.end_date,
    venue = excluded.venue,
    timezone = excluded.timezone,
    description = excluded.description,
    updated_at = now();

  -- Sports and departments share a unit master table.
  insert into public.units (
    code, event_id, type, name, date_mode, start_date, end_date, work_dates,
    work_date_notes, committee_name, venue, coordinator_name, coordinator_phone,
    requested_students, self_recruited, central_recruited, unallocated_recruited,
    recruitment_source, updated_on, expected_days, expected_hours_per_day,
    course_score_max, source_workbook, source_sheet, notes, sort_order
  )
  select
    unit.value ->> 'code',
    v_event_id,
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
          from regexp_split_to_table(coalesce(unit.value ->> 'workDates', ''), '[,;[:space:]]+') as split(part)
          where part <> ''
        )
    end,
    coalesce(unit.value -> 'workDateNotes', '{}'::jsonb),
    coalesce(unit.value ->> 'committeeName', ''),
    coalesce(unit.value ->> 'venue', ''),
    coalesce(unit.value ->> 'coordinatorName', ''),
    coalesce(unit.value ->> 'coordinatorPhone', ''),
    coalesce(nullif(unit.value ->> 'requestedStudents', '')::integer, 0),
    coalesce(nullif(unit.value ->> 'selfRecruited', '')::integer, 0),
    coalesce(nullif(unit.value ->> 'centralRecruited', '')::integer, 0),
    coalesce(nullif(unit.value ->> 'unallocatedRecruited', '')::integer, 0),
    coalesce(nullif(unit.value ->> 'recruitmentSource', ''), 'unclassified'),
    nullif(unit.value ->> 'updatedOn', '')::date,
    nullif(unit.value ->> 'expectedDays', '')::integer,
    nullif(unit.value ->> 'expectedHoursPerDay', '')::numeric,
    nullif(unit.value ->> 'courseScoreMax', '')::numeric,
    coalesce(unit.value ->> 'sourceWorkbook', ''),
    coalesce(unit.value ->> 'sourceSheet', ''),
    coalesce(unit.value ->> 'notes', ''),
    coalesce(nullif(unit.value ->> 'sortOrder', '')::integer, 0)
  from (
    select 'sport'::text as unit_type, item.value
    from jsonb_array_elements(new.payload -> 'sports') as item(value)
    union all
    select 'dept'::text as unit_type, item.value
    from jsonb_array_elements(new.payload -> 'depts') as item(value)
  ) as unit
  where nullif(unit.value ->> 'code', '') is not null
  on conflict (code) do update set
    event_id = excluded.event_id,
    type = excluded.type,
    name = excluded.name,
    date_mode = excluded.date_mode,
    start_date = excluded.start_date,
    end_date = excluded.end_date,
    work_dates = excluded.work_dates,
    work_date_notes = excluded.work_date_notes,
    committee_name = excluded.committee_name,
    venue = excluded.venue,
    coordinator_name = excluded.coordinator_name,
    coordinator_phone = excluded.coordinator_phone,
    requested_students = excluded.requested_students,
    self_recruited = excluded.self_recruited,
    central_recruited = excluded.central_recruited,
    unallocated_recruited = excluded.unallocated_recruited,
    recruitment_source = excluded.recruitment_source,
    updated_on = excluded.updated_on,
    expected_days = excluded.expected_days,
    expected_hours_per_day = excluded.expected_hours_per_day,
    course_score_max = excluded.course_score_max,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    notes = excluded.notes,
    sort_order = excluded.sort_order;

  -- Keep demo unit credentials separate from unit profiles.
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
        where extensions.crypt(v_password, public.unit_credentials.password_hash)
              is distinct from public.unit_credentials.password_hash;
    end if;
  end loop;

  -- People are global identities; event-specific assignment data lives in student_assignments.
  insert into public.students (
    id, name, faculty, unit_code, enrolled_sport, eligible, merit_category,
    date_source, work_plan, phone, course_enrolled, course_code, course_name,
    shirt_size, shirt_chest_inches, shirt_length_inches, eligibility_confirmed,
    source_workbook, source_sheet, source_row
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
    case when jsonb_typeof(student.value -> 'workPlan') = 'object'
      then student.value -> 'workPlan' else '{}'::jsonb end,
    coalesce(student.value ->> 'phone', ''),
    coalesce(nullif(student.value ->> 'courseEnrolled', '')::boolean, false),
    coalesce(student.value ->> 'courseCode', ''),
    coalesce(student.value ->> 'courseName', ''),
    coalesce(student.value ->> 'shirtSize', ''),
    nullif(student.value ->> 'shirtChestInches', '')::numeric,
    nullif(student.value ->> 'shirtLengthInches', '')::numeric,
    coalesce(nullif(student.value ->> 'eligibilityConfirmed', '')::boolean, false),
    coalesce(student.value ->> 'sourceWorkbook', ''),
    coalesce(student.value ->> 'sourceSheet', ''),
    nullif(student.value ->> 'sourceRow', '')::integer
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
    work_plan = excluded.work_plan,
    phone = excluded.phone,
    course_enrolled = excluded.course_enrolled,
    course_code = excluded.course_code,
    course_name = excluded.course_name,
    shirt_size = excluded.shirt_size,
    shirt_chest_inches = excluded.shirt_chest_inches,
    shirt_length_inches = excluded.shirt_length_inches,
    eligibility_confirmed = excluded.eligibility_confirmed,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    source_row = excluded.source_row;

  -- Every student/unit row is a separate assignment; one student may help multiple units.
  insert into public.student_assignments (
    id, event_id, student_id, unit_code, row_order, recruitment_source,
    shirt_size, shirt_chest_inches, shirt_length_inches, shirt_size_raw,
    course_enrolled, course_code, course_name, course_raw,
    source_workbook, source_sheet, source_row, status, notes
  )
  select
    assignment.value ->> 'id',
    v_event_id,
    assignment.value ->> 'studentId',
    assignment.value ->> 'unitCode',
    coalesce(nullif(assignment.value ->> 'rowOrder', '')::integer, 0),
    coalesce(nullif(assignment.value ->> 'recruitmentSource', ''), 'unclassified'),
    coalesce(assignment.value ->> 'shirtSize', ''),
    nullif(assignment.value ->> 'shirtChestInches', '')::numeric,
    nullif(assignment.value ->> 'shirtLengthInches', '')::numeric,
    coalesce(assignment.value ->> 'shirtSizeRaw', ''),
    coalesce(nullif(assignment.value ->> 'courseEnrolled', '')::boolean, false),
    coalesce(assignment.value ->> 'courseCode', ''),
    coalesce(assignment.value ->> 'courseName', ''),
    coalesce(assignment.value ->> 'courseRaw', ''),
    coalesce(assignment.value ->> 'sourceWorkbook', ''),
    coalesce(assignment.value ->> 'sourceSheet', ''),
    nullif(assignment.value ->> 'sourceRow', '')::integer,
    coalesce(assignment.value ->> 'status', 'active'),
    coalesce(assignment.value ->> 'notes', '')
  from jsonb_array_elements(coalesce(new.payload -> 'studentAssignments', '[]'::jsonb)) as assignment(value)
  where nullif(assignment.value ->> 'id', '') is not null
  on conflict (id) do update set
    event_id = excluded.event_id,
    student_id = excluded.student_id,
    unit_code = excluded.unit_code,
    row_order = excluded.row_order,
    recruitment_source = excluded.recruitment_source,
    shirt_size = excluded.shirt_size,
    shirt_chest_inches = excluded.shirt_chest_inches,
    shirt_length_inches = excluded.shirt_length_inches,
    shirt_size_raw = excluded.shirt_size_raw,
    course_enrolled = excluded.course_enrolled,
    course_code = excluded.course_code,
    course_name = excluded.course_name,
    course_raw = excluded.course_raw,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    source_row = excluded.source_row,
    status = excluded.status,
    notes = excluded.notes,
    updated_at = now();

  insert into public.unit_staffing_targets (
    id, event_id, unit_code, label, required_count, self_recruited_count,
    central_recruited_count, unallocated_count, notes, source_workbook, source_sheet, source_row
  )
  select
    target.value ->> 'id', v_event_id,
    nullif(target.value ->> 'unitCode', ''),
    coalesce(target.value ->> 'label', ''),
    coalesce(nullif(target.value ->> 'requiredCount', '')::integer, 0),
    coalesce(nullif(target.value ->> 'selfRecruitedCount', '')::integer, 0),
    coalesce(nullif(target.value ->> 'centralRecruitedCount', '')::integer, 0),
    coalesce(nullif(target.value ->> 'unallocatedCount', '')::integer, 0),
    coalesce(target.value ->> 'notes', ''),
    coalesce(target.value ->> 'sourceWorkbook', ''),
    coalesce(target.value ->> 'sourceSheet', ''),
    nullif(target.value ->> 'sourceRow', '')::integer
  from jsonb_array_elements(coalesce(new.payload -> 'staffingTargets', '[]'::jsonb)) as target(value)
  where nullif(target.value ->> 'id', '') is not null
  on conflict (id) do update set
    event_id = excluded.event_id,
    unit_code = excluded.unit_code,
    label = excluded.label,
    required_count = excluded.required_count,
    self_recruited_count = excluded.self_recruited_count,
    central_recruited_count = excluded.central_recruited_count,
    unallocated_count = excluded.unallocated_count,
    notes = excluded.notes,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    source_row = excluded.source_row,
    updated_at = now();

  insert into public.unit_benefits (
    id, event_id, unit_code, benefit_type, name, amount, quantity,
    unit_label, max_points, description, source_workbook, source_sheet
  )
  select
    benefit.value ->> 'id', v_event_id, benefit.value ->> 'unitCode',
    coalesce(benefit.value ->> 'benefitType', 'custom'),
    coalesce(benefit.value ->> 'name', ''),
    nullif(benefit.value ->> 'amount', '')::numeric,
    nullif(benefit.value ->> 'quantity', '')::numeric,
    coalesce(benefit.value ->> 'unit', ''),
    nullif(benefit.value ->> 'maxPoints', '')::numeric,
    coalesce(benefit.value ->> 'description', ''),
    coalesce(benefit.value ->> 'sourceWorkbook', ''),
    coalesce(benefit.value ->> 'sourceSheet', '')
  from jsonb_array_elements(coalesce(new.payload -> 'unitBenefits', '[]'::jsonb)) as benefit(value)
  where nullif(benefit.value ->> 'id', '') is not null
  on conflict (id) do update set
    event_id = excluded.event_id,
    unit_code = excluded.unit_code,
    benefit_type = excluded.benefit_type,
    name = excluded.name,
    amount = excluded.amount,
    quantity = excluded.quantity,
    unit_label = excluded.unit_label,
    max_points = excluded.max_points,
    description = excluded.description,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    updated_at = now();

  insert into public.event_schedule_entries (
    id, event_id, unit_code, work_date, activity_type, title, venue,
    source_label, source_column, duration_label, expected_hours, status,
    needs_review, source_workbook, source_sheet, source_file, notes, sort_order
  )
  select
    entry.value ->> 'id', v_event_id,
    nullif(entry.value ->> 'unitCode', ''),
    nullif(entry.value ->> 'date', '')::date,
    coalesce(entry.value ->> 'activityType', 'custom'),
    coalesce(entry.value ->> 'title', ''),
    coalesce(entry.value ->> 'venue', ''),
    coalesce(entry.value ->> 'sourceLabel', ''),
    coalesce(entry.value ->> 'sourceColumn', ''),
    coalesce(entry.value ->> 'durationLabel', ''),
    nullif(entry.value ->> 'expectedHours', '')::numeric,
    coalesce(entry.value ->> 'status', 'scheduled'),
    coalesce(nullif(entry.value ->> 'needsReview', '')::boolean, false),
    coalesce(entry.value ->> 'sourceWorkbook', ''),
    coalesce(entry.value ->> 'sourceSheet', ''),
    coalesce(entry.value ->> 'sourceFile', ''),
    coalesce(entry.value ->> 'notes', ''),
    coalesce(nullif(entry.value ->> 'sortOrder', '')::integer, 0)
  from jsonb_array_elements(coalesce(new.payload -> 'scheduleEntries', '[]'::jsonb)) as entry(value)
  where nullif(entry.value ->> 'id', '') is not null
  on conflict (id) do update set
    event_id = excluded.event_id,
    unit_code = excluded.unit_code,
    work_date = excluded.work_date,
    activity_type = excluded.activity_type,
    title = excluded.title,
    venue = excluded.venue,
    source_label = excluded.source_label,
    source_column = excluded.source_column,
    duration_label = excluded.duration_label,
    expected_hours = excluded.expected_hours,
    status = excluded.status,
    needs_review = excluded.needs_review,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    source_file = excluded.source_file,
    notes = excluded.notes,
    sort_order = excluded.sort_order,
    updated_at = now();

  insert into public.assignment_activity_selections (
    id, event_id, assignment_id, student_id, unit_code, work_date,
    activity_type, merit_category, merit_category_code, planned_points,
    expected_hours, raw_value, source_workbook, source_sheet, source_row,
    source_column, status
  )
  select
    activity.value ->> 'id', v_event_id,
    activity.value ->> 'assignmentId',
    activity.value ->> 'studentId',
    activity.value ->> 'unitCode',
    nullif(activity.value ->> 'workDate', '')::date,
    coalesce(activity.value ->> 'activityType', 'work_day'),
    coalesce(activity.value ->> 'meritCategory', ''),
    coalesce(activity.value ->> 'meritCategoryCode', ''),
    nullif(activity.value ->> 'plannedPoints', '')::numeric,
    nullif(activity.value ->> 'expectedHours', '')::numeric,
    coalesce(activity.value ->> 'rawValue', ''),
    coalesce(activity.value ->> 'sourceWorkbook', ''),
    coalesce(activity.value ->> 'sourceSheet', ''),
    nullif(activity.value ->> 'sourceRow', '')::integer,
    coalesce(activity.value ->> 'sourceColumn', ''),
    coalesce(activity.value ->> 'status', 'planned')
  from jsonb_array_elements(coalesce(new.payload -> 'plannedActivities', '[]'::jsonb)) as activity(value)
  where nullif(activity.value ->> 'id', '') is not null
  on conflict (id) do update set
    event_id = excluded.event_id,
    assignment_id = excluded.assignment_id,
    student_id = excluded.student_id,
    unit_code = excluded.unit_code,
    work_date = excluded.work_date,
    activity_type = excluded.activity_type,
    merit_category = excluded.merit_category,
    merit_category_code = excluded.merit_category_code,
    planned_points = excluded.planned_points,
    expected_hours = excluded.expected_hours,
    raw_value = excluded.raw_value,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    source_row = excluded.source_row,
    source_column = excluded.source_column,
    status = excluded.status,
    updated_at = now();

  insert into public.merit_categories (event_id, code, name, cap_points, sort_order)
  select
    v_event_id,
    category.value ->> 'code',
    coalesce(category.value ->> 'name', ''),
    coalesce(nullif(category.value ->> 'cap', '')::numeric, 0),
    coalesce(nullif(category.value ->> 'sortOrder', '')::integer, category.ordinality::integer - 1)
  from jsonb_array_elements(coalesce(new.payload -> 'meritCategories', '[]'::jsonb))
    with ordinality as category(value, ordinality)
  where nullif(category.value ->> 'code', '') is not null
  on conflict (event_id, code) do update set
    name = excluded.name,
    cap_points = excluded.cap_points,
    sort_order = excluded.sort_order,
    updated_at = now();

  insert into public.event_calendar_entries (id, event_id, work_date, activity_type, title, venue, source_file, notes)
  select
    calendar.value ->> 'id',
    v_event_id,
    nullif(calendar.value ->> 'date', '')::date,
    coalesce(calendar.value ->> 'activityType', 'custom'),
    coalesce(calendar.value ->> 'title', ''),
    coalesce(calendar.value ->> 'venue', ''),
    coalesce(calendar.value ->> 'sourceFile', ''),
    coalesce(calendar.value ->> 'notes', '')
  from jsonb_array_elements(coalesce(new.payload -> 'eventCalendar', '[]'::jsonb)) as calendar(value)
  where nullif(calendar.value ->> 'id', '') is not null
  on conflict (id) do update set
    event_id = excluded.event_id,
    work_date = excluded.work_date,
    activity_type = excluded.activity_type,
    title = excluded.title,
    venue = excluded.venue,
    source_file = excluded.source_file,
    notes = excluded.notes,
    updated_at = now();

  insert into public.data_import_issues (
    id, event_id, severity, code, related_table, unit_code, student_id,
    message, raw_value, source_workbook, source_sheet, source_row, source_column,
    resolved_at, resolved_by, resolution_note
  )
  select
    issue.value ->> 'id',
    v_event_id,
    coalesce(issue.value ->> 'severity', 'warning'),
    coalesce(issue.value ->> 'code', 'UNSPECIFIED'),
    coalesce(issue.value ->> 'table', ''),
    nullif(issue.value ->> 'unitCode', ''),
    nullif(issue.value ->> 'studentId', ''),
    coalesce(issue.value ->> 'message', ''),
    coalesce(issue.value ->> 'rawValue', ''),
    coalesce(issue.value ->> 'sourceWorkbook', ''),
    coalesce(issue.value ->> 'sourceSheet', ''),
    nullif(issue.value ->> 'sourceRow', '')::integer,
    coalesce(issue.value ->> 'sourceColumn', ''),
    nullif(issue.value ->> 'resolvedAt', '')::timestamptz,
    nullif(issue.value ->> 'resolvedBy', ''),
    coalesce(issue.value ->> 'resolutionNote', '')
  from jsonb_array_elements(coalesce(new.payload -> 'importIssues', '[]'::jsonb)) as issue(value)
  where nullif(issue.value ->> 'id', '') is not null
  on conflict (id) do update set
    severity = excluded.severity,
    code = excluded.code,
    related_table = excluded.related_table,
    unit_code = excluded.unit_code,
    student_id = excluded.student_id,
    message = excluded.message,
    raw_value = excluded.raw_value,
    source_workbook = excluded.source_workbook,
    source_sheet = excluded.source_sheet,
    source_row = excluded.source_row,
    source_column = excluded.source_column,
    resolved_at = excluded.resolved_at,
    resolved_by = excluded.resolved_by,
    resolution_note = excluded.resolution_note;

  -- Existing compatibility tables used by the current web app.
  insert into public.unit_schedules (unit_code, work_date, is_open, slots)
  select
    schedule.unit_code,
    nullif(entry.value ->> 'date', '')::date,
    coalesce(nullif(entry.value ->> 'open', '')::boolean, true),
    case when jsonb_typeof(entry.value -> 'slots') = 'array'
      then entry.value -> 'slots' else '[]'::jsonb end
  from jsonb_each(coalesce(new.payload -> 'unitSchedules', '{}'::jsonb)) as schedule(unit_code, entries)
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(schedule.entries) = 'array' then schedule.entries else '[]'::jsonb end
  ) as entry(value)
  where nullif(entry.value ->> 'date', '') is not null
  on conflict (unit_code, work_date) do update set
    is_open = excluded.is_open,
    slots = excluded.slots,
    updated_at = now();

  insert into public.daily_notes (unit_code, work_date, note)
  select
    notes.unit_code,
    nullif(note_row.work_date, '')::date,
    coalesce(note_row.note_value #>> '{}', '')
  from jsonb_each(coalesce(new.payload -> 'dailyNotes', '{}'::jsonb)) as notes(unit_code, entries)
  cross join lateral jsonb_each(
    case when jsonb_typeof(notes.entries) = 'object' then notes.entries else '{}'::jsonb end
  ) as note_row(work_date, note_value)
  where nullif(note_row.work_date, '') is not null
  on conflict (unit_code, work_date) do update set
    note = excluded.note,
    updated_at = now();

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
  from jsonb_each(coalesce(new.payload -> 'settings', '{}'::jsonb)) as setting(key, value)
  on conflict (key) do update set value = excluded.value, updated_at = now();

  insert into public.contact_letters (
    id, unit_code, unit_type, student_id, student_name, message, sent_at, status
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
  from jsonb_array_elements(coalesce(new.payload -> 'letters', '[]'::jsonb)) as letter(value)
  where nullif(letter.value ->> 'id', '') is not null
  on conflict (id) do update set
    unit_code = excluded.unit_code,
    unit_type = excluded.unit_type,
    student_id = excluded.student_id,
    student_name = excluded.student_name,
    message = excluded.message,
    sent_at = excluded.sent_at,
    status = excluded.status;

  insert into public.history_events (id, at, actor, changes)
  select
    history.value ->> 'id',
    coalesce(nullif(history.value ->> 'at', '')::timestamptz, now()),
    coalesce(history.value ->> 'actor', 'ระบบ'),
    case when jsonb_typeof(history.value -> 'changes') = 'array'
      then history.value -> 'changes' else '[]'::jsonb end
  from jsonb_array_elements(coalesce(new.history, '[]'::jsonb)) as history(value)
  where nullif(history.value ->> 'id', '') is not null
  on conflict (id) do update set
    at = excluded.at,
    actor = excluded.actor,
    changes = excluded.changes;

  -- Delete only rows belonging to this event which disappeared from the snapshot.
  delete from public.assignment_activity_selections target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'plannedActivities', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.student_assignments target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'studentAssignments', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.unit_staffing_targets target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'staffingTargets', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.unit_benefits target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'unitBenefits', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.event_schedule_entries target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'scheduleEntries', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.merit_categories target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'meritCategories', '[]'::jsonb)) item(value)
      where item.value ->> 'code' = target.code);

  delete from public.event_calendar_entries target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'eventCalendar', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.data_import_issues target
  where target.event_id = v_event_id
    and not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'importIssues', '[]'::jsonb)) item(value)
      where item.value ->> 'id' = target.id);

  delete from public.attendance_logs target
  where not exists (select 1 from jsonb_array_elements(new.payload -> 'logs') item(value)
    where item.value ->> 'id' = target.id);

  delete from public.unit_schedules target
  where not exists (
    select 1 from jsonb_each(coalesce(new.payload -> 'unitSchedules', '{}'::jsonb)) schedule(unit_code, entries)
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(schedule.entries) = 'array' then schedule.entries else '[]'::jsonb end
    ) item(value)
    where schedule.unit_code = target.unit_code and item.value ->> 'date' = target.work_date::text
  );

  delete from public.daily_notes target
  where not exists (
    select 1 from jsonb_each(coalesce(new.payload -> 'dailyNotes', '{}'::jsonb)) notes(unit_code, entries)
    cross join lateral jsonb_each(
      case when jsonb_typeof(notes.entries) = 'object' then notes.entries else '{}'::jsonb end
    ) item(work_date, note_value)
    where notes.unit_code = target.unit_code and item.work_date = target.work_date::text
  );

  delete from public.unit_credentials target
  where not exists (select 1 from public.units unit where unit.code = target.unit_code);

  delete from public.units target
  where target.event_id = v_event_id
    and not exists (
      select 1 from (
        select value ->> 'code' as code from jsonb_array_elements(new.payload -> 'sports')
        union all
        select value ->> 'code' as code from jsonb_array_elements(new.payload -> 'depts')
      ) current_units
      where current_units.code = target.code
    );

  delete from public.default_slots target
  where not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'defaultSlots', '[]'::jsonb)) item(value)
    where item.value ->> 'id' = target.id);

  delete from public.app_settings target
  where not (coalesce(new.payload -> 'settings', '{}'::jsonb) ? target.key);

  delete from public.contact_letters target
  where not exists (select 1 from jsonb_array_elements(coalesce(new.payload -> 'letters', '[]'::jsonb)) item(value)
    where item.value ->> 'id' = target.id);

  delete from public.history_events target
  where not exists (select 1 from jsonb_array_elements(coalesce(new.history, '[]'::jsonb)) item(value)
    where item.value ->> 'id' = target.id);

  return new;
end;
$$;

drop trigger if exists trg_sync_attendance_snapshot on public.state_revisions;
create trigger trg_sync_attendance_snapshot
after insert on public.state_revisions
for each row execute function public.sync_attendance_snapshot();

-- 20261229_sync_import_issue_resolutions.sql
-- Persist Admin review decisions from state snapshots into the normalized issue table.

create or replace function public.sync_attendance_import_issue_resolutions()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id text;
begin
  v_event_id := new.payload #>> '{event,id}';
  if nullif(v_event_id, '') is null then
    return new;
  end if;

  update public.data_import_issues as target
  set
    resolved_at = nullif(issue.value ->> 'resolvedAt', '')::timestamptz,
    resolved_by = nullif(issue.value ->> 'resolvedBy', ''),
    resolution_note = coalesce(issue.value ->> 'resolutionNote', '')
  from jsonb_array_elements(coalesce(new.payload -> 'importIssues', '[]'::jsonb)) as issue(value)
  where target.event_id = v_event_id
    and target.id = issue.value ->> 'id';

  return new;
end;
$$;

drop trigger if exists trg_sync_import_issue_resolutions on public.state_revisions;
create trigger trg_sync_import_issue_resolutions
after insert on public.state_revisions
for each row execute function public.sync_attendance_import_issue_resolutions();
