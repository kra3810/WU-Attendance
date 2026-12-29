CREATE OR REPLACE FUNCTION public.reset_application_state(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_previous_revision bigint;
  v_next_revision bigint;
  v_payload jsonb;
  v_history jsonb;
  v_attendance_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('wu_attendance_reset_application_state'));

  -- Always derive the reset from the latest server-side snapshot.
  -- Never replace the real roster or event data with client-supplied defaults.
  SELECT revision, payload, history
    INTO v_previous_revision, v_payload, v_history
    FROM public.state_revisions
    ORDER BY revision DESC
    LIMIT 1
    FOR UPDATE;

  IF v_previous_revision IS NULL
     OR jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_payload -> 'logs') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'No valid application snapshot is available to reset';
  END IF;

  -- Reset only attendance status records. Keep all other application data.
  v_payload := jsonb_set(v_payload, '{logs}', '[]'::jsonb, true);

  DELETE FROM public.attendance_logs WHERE true;
  GET DIAGNOSTICS v_attendance_count = ROW_COUNT;

  v_next_revision := v_previous_revision + 1;
  INSERT INTO public.state_revisions (revision, saved_at, payload, history)
  VALUES (v_next_revision, now(), v_payload, COALESCE(v_history, '[]'::jsonb));

  RETURN jsonb_build_object(
    'ok', true,
    'revision', v_next_revision,
    'removedRevisions', 0,
    'clearedAttendanceLogs', v_attendance_count,
    'clearedImportBatches', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reset_application_state(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_application_state(jsonb) TO service_role;