alter table public.student_credentials
  add column if not exists must_change_password boolean not null default true;
