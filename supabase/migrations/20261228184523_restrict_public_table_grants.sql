-- Restrict all application data tables to the server-side service role.
-- RLS remains enabled as defense in depth. All browser access goes through
-- the authenticated Node.js server, never through the public Data API.
revoke all on table public.state_revisions from anon, authenticated;
revoke all on table public.units from anon, authenticated;
revoke all on table public.unit_credentials from anon, authenticated;
revoke all on table public.unit_schedules from anon, authenticated;
revoke all on table public.daily_notes from anon, authenticated;
revoke all on table public.students from anon, authenticated;
revoke all on table public.student_credentials from anon, authenticated;
revoke all on table public.attendance_logs from anon, authenticated;
revoke all on table public.student_assignments from anon, authenticated;
revoke all on table public.assignment_activity_selections from anon, authenticated;
revoke all on table public.unit_staffing_targets from anon, authenticated;
revoke all on table public.unit_benefits from anon, authenticated;
revoke all on table public.event_schedule_entries from anon, authenticated;
revoke all on table public.event_calendar_entries from anon, authenticated;
revoke all on table public.events from anon, authenticated;
revoke all on table public.contact_letters from anon, authenticated;
revoke all on table public.history_events from anon, authenticated;
revoke all on table public.data_import_batches from anon, authenticated;
revoke all on table public.data_import_issues from anon, authenticated;
revoke all on table public.default_slots from anon, authenticated;
revoke all on table public.app_settings from anon, authenticated;
revoke all on table public.merit_categories from anon, authenticated;
