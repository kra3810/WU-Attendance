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
