CREATE OR REPLACE FUNCTION public.apply_attendance_batch(
  p_entries jsonb,
  p_deleted_ids text[],
  p_unit_code text,
  p_actor text,
  p_history jsonb
)
RETURNS TABLE(revision bigint, upserted integer, deleted integer, history_added integer)
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_group record;
  v_revision bigint;
  v_upserted integer := 0;
  v_deleted integer := 0;
  v_history_added integer := 0;
BEGIN
  IF jsonb_typeof(coalesce(p_entries, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(coalesce(p_entries, '[]'::jsonb)) > 2000 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'Invalid attendance batch size';
  END IF;
  IF jsonb_typeof(coalesce(p_history, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(coalesce(p_history, '[]'::jsonb)) > 500 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'Invalid attendance history batch';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) AS x(
      id text, "date" date, "unitCode" text, "studentId" text
    )
    WHERE nullif(x.id, '') IS NULL OR x."date" IS NULL
       OR nullif(x."unitCode", '') IS NULL OR nullif(x."studentId", '') IS NULL
  ) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'Attendance entry is missing required fields';
  END IF;

  IF p_unit_code IS NOT NULL AND EXISTS (
    SELECT 1 FROM jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) AS x(
      id text, "unitCode" text
    )
    WHERE x."unitCode" <> p_unit_code
  ) THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'Unit cannot write attendance for another unit';
  END IF;

  IF p_unit_code IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.attendance_logs old
    WHERE old.id = ANY(coalesce(p_deleted_ids, ARRAY[]::text[]))
      AND old.unit_code <> p_unit_code
  ) THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'Unit cannot delete attendance for another unit';
  END IF;

  -- Serialize writes for the same student and date; time ranges may overlap.
  FOR v_group IN
    SELECT DISTINCT x."studentId" AS student_id, x."date" AS work_date
    FROM jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) AS x(
      "studentId" text, "date" date
    )
    ORDER BY x."studentId", x."date"
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended(v_group.student_id || ':' || v_group.work_date::text, 0)
    );
  END LOOP;

  DELETE FROM public.attendance_logs
  WHERE id = ANY(coalesce(p_deleted_ids, ARRAY[]::text[]))
    AND (p_unit_code IS NULL OR unit_code = p_unit_code);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO public.attendance_logs (
    id, work_date, unit_code, student_id, category, time_text, minutes,
    manual_points, score_reason, created_by
  )
  SELECT
    x.id, x."date", x."unitCode", x."studentId",
    coalesce(x.category, ''), coalesce(x."timeText", ''),
    coalesce(x.minutes, 0), x."manualPoints",
    coalesce(x."scoreReason", ''), coalesce(nullif(x."createdBy", ''), p_actor, '')
  FROM jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) AS x(
    id text, "date" date, "unitCode" text, "studentId" text,
    category text, "timeText" text, minutes integer, "manualPoints" numeric,
    "scoreReason" text, "createdBy" text
  )
  ON CONFLICT (id) DO UPDATE SET
    work_date = excluded.work_date,
    unit_code = excluded.unit_code,
    student_id = excluded.student_id,
    category = excluded.category,
    time_text = excluded.time_text,
    minutes = excluded.minutes,
    manual_points = excluded.manual_points,
    score_reason = excluded.score_reason,
    updated_at = now();
  GET DIAGNOSTICS v_upserted = ROW_COUNT;

  IF p_unit_code IS NULL AND jsonb_array_length(coalesce(p_history, '[]'::jsonb)) > 0 THEN
    INSERT INTO public.app_sync_history(id, event_at, payload)
    SELECT item.value ->> 'id', (item.value ->> 'at')::timestamptz, item.value
    FROM jsonb_array_elements(p_history) AS item(value)
    WHERE nullif(item.value ->> 'id', '') IS NOT NULL
      AND nullif(item.value ->> 'at', '') IS NOT NULL
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_history_added = ROW_COUNT;

    DELETE FROM public.app_sync_history
    WHERE id IN (
      SELECT id FROM public.app_sync_history ORDER BY event_at DESC OFFSET 500
    );
  END IF;

  IF v_upserted > 0 OR v_deleted > 0 OR v_history_added > 0 THEN
    UPDATE public.app_sync_state
    SET revision = revision + 1, updated_at = now()
    WHERE sync_key = 'global'
    RETURNING public.app_sync_state.revision INTO v_revision;
  ELSE
    SELECT sync_state.revision INTO v_revision
    FROM public.app_sync_state AS sync_state
    WHERE sync_state.sync_key = 'global';
  END IF;

  RETURN QUERY SELECT coalesce(v_revision, 0), v_upserted, v_deleted, v_history_added;
END;
$function$;

DROP FUNCTION IF EXISTS public.attendance_time_ranges_overlap(text, text);