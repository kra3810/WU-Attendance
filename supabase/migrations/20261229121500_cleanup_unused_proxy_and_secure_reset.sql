DROP TABLE IF EXISTS public.app_internal_secrets;
REVOKE ALL ON FUNCTION public.reset_application_state(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_application_state(jsonb) TO service_role;