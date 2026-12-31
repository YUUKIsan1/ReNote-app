-- After the context visibility functions. No prompts or responses are persisted.
BEGIN;
SET LOCAL lock_timeout='2s';
CREATE TABLE IF NOT EXISTS public.app_ai_settings (
  user_id bigint PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  version uuid NOT NULL DEFAULT gen_random_uuid()
);
-- Keep the foreign key out of CREATE TABLE. Its implicit ALTER would be
-- reported twice to the production event trigger that installs RLS policies.
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.app_ai_settings'::regclass
      AND conname='app_ai_settings_user_id_fkey') THEN
    ALTER TABLE public.app_ai_settings ADD CONSTRAINT app_ai_settings_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;
END $fk$;
ALTER TABLE public.app_ai_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_ai_settings FROM PUBLIC;
REVOKE ALL(user_id,enabled,version) ON public.app_ai_settings FROM PUBLIC;
DROP POLICY IF EXISTS renote_workers_writer_all ON public.app_ai_settings;
DROP POLICY IF EXISTS renote_workers_reader_select ON public.app_ai_settings;
DROP POLICY IF EXISTS assistant_writer ON public.app_ai_settings;
DROP POLICY IF EXISTS assistant_owner ON public.app_ai_settings;
CREATE POLICY assistant_owner ON public.app_ai_settings AS RESTRICTIVE
  USING ((SELECT current_setting('renote.bot_request_actor',true))='browser'
    AND EXISTS (SELECT FROM public.users u WHERE u.id=user_id
      AND u.supabase_id::text=(SELECT current_setting('renote.bot_subject',true))));
DO $grant$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role',
    'workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer') LOOP
    EXECUTE format('REVOKE ALL ON public.app_ai_settings FROM %I',r);
    EXECUTE format('REVOKE ALL(user_id,enabled,version) ON public.app_ai_settings FROM %I',r);
    IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
      EXECUTE format('GRANT SELECT, INSERT(user_id,enabled), UPDATE(enabled,version) ON public.app_ai_settings TO %I',r);
      EXECUTE format('CREATE POLICY %I ON public.app_ai_settings TO %I USING (true)',
        CASE WHEN r='renote_prod_workers_writer' THEN 'renote_workers_writer_all' ELSE 'assistant_writer' END,r);
    END IF;
  END LOOP;
END $grant$;
COMMIT;
