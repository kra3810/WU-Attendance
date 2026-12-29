CREATE OR REPLACE FUNCTION public.reset_application_state(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_previous_revision bigint;
  v_next_revision bigint;
  v_revision_count integer;
  v_import_batch_count integer;
  v_attendance_count integer;
BEGIN
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_payload -> 'sports') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_payload -> 'depts') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_payload -> 'students') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_payload -> 'logs') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_payload -> 'defaultSlots') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_payload -> 'settings') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid reset payload';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wu_attendance_reset_application_state'));

  SELECT COALESCE(MAX(revision), 0), COUNT(*)
    INTO v_previous_revision, v_revision_count
    FROM public.state_revisions;

  DELETE FROM public.app_sync_history WHERE true;
  DELETE FROM public.attendance_logs WHERE true;
  GET DIAGNOSTICS v_attendance_count = ROW_COUNT;
  DELETE FROM public.data_import_batches WHERE true;
  GET DIAGNOSTICS v_import_batch_count = ROW_COUNT;
  DELETE FROM public.state_revisions WHERE true;

  v_next_revision := v_previous_revision + 1;
  INSERT INTO public.state_revisions (revision, saved_at, payload, history)
  VALUES (v_next_revision, now(), p_payload, '[]'::jsonb);

  RETURN jsonb_build_object(
    'ok', true,
    'revision', v_next_revision,
    'removedRevisions', GREATEST(v_revision_count - 1, 0),
    'clearedAttendanceLogs', v_attendance_count,
    'clearedImportBatches', v_import_batch_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reset_application_state(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_application_state(jsonb) TO service_role;