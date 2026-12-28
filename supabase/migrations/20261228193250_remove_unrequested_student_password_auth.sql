DROP FUNCTION IF EXISTS public.verify_student_login(text, text);
DROP FUNCTION IF EXISTS public.set_student_password(text, text);
DROP FUNCTION IF EXISTS public.change_student_password(text, text, text);
DROP TABLE IF EXISTS public.student_credentials CASCADE;