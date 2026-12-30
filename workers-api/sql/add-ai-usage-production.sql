-- After add-app-ai-production.sql. No prompts, source identifiers or per-event records.
BEGIN;
SET LOCAL lock_timeout='2s';
CREATE TABLE IF NOT EXISTS public.ai_usage_daily (
  user_id bigint NOT NULL,
  day date NOT NULL,
  kind text NOT NULL CHECK(kind IN ('context','embedding','quality','parse','summary','suggest','request')),
  calls bigint NOT NULL DEFAULT 0 CHECK(calls>=0),
  input_bytes bigint NOT NULL DEFAULT 0 CHECK(input_bytes>=0),
  output_bytes bigint NOT NULL DEFAULT 0 CHECK(output_bytes>=0),
  elapsed_ms bigint NOT NULL DEFAULT 0 CHECK(elapsed_ms>=0),
  PRIMARY KEY(user_id,day,kind)
);
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.ai_usage_daily'::regclass
      AND conname='ai_usage_daily_user_id_fkey') THEN
    ALTER TABLE public.ai_usage_daily ADD CONSTRAINT ai_usage_daily_user_id_fkey
      FOREIGN KEY(user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;
END $fk$;
ALTER TABLE public.bot_draft_checks ADD COLUMN IF NOT EXISTS usage_limited_on date;
ALTER TABLE public.ai_usage_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_usage_daily FROM PUBLIC;
REVOKE ALL(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms) ON public.ai_usage_daily FROM PUBLIC;
REVOKE ALL(usage_limited_on) ON public.bot_draft_checks FROM PUBLIC;
DROP POLICY IF EXISTS renote_workers_writer_all ON public.ai_usage_daily;
DROP POLICY IF EXISTS renote_workers_reader_select ON public.ai_usage_daily;
DROP POLICY IF EXISTS usage_writer ON public.ai_usage_daily;
DROP POLICY IF EXISTS usage_owner ON public.ai_usage_daily;
CREATE POLICY usage_owner ON public.ai_usage_daily AS RESTRICTIVE USING (
  EXISTS (SELECT FROM public.users u WHERE u.id=user_id
    AND u.supabase_id::text=(SELECT current_setting('renote.bot_subject',true))
    AND NOT EXISTS(SELECT FROM public.withdrawn_users w WHERE w.supabase_id=u.supabase_id)
    AND NOT EXISTS(SELECT FROM public.withdrawal_storage_cleanups w WHERE w.supabase_id=u.supabase_id))
  AND ((SELECT current_setting('renote.bot_request_actor',true)) IN ('browser','bot')
    OR (SELECT current_setting('renote.context_index_worker',true))='on')
);
DO $grants$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role',
    'workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer') LOOP
    EXECUTE format('REVOKE ALL ON public.ai_usage_daily FROM %I',r);
    EXECUTE format('REVOKE ALL(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms) ON public.ai_usage_daily FROM %I',r);
    EXECUTE format('REVOKE ALL(usage_limited_on) ON public.bot_draft_checks FROM %I',r);
    IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
      EXECUTE format('GRANT SELECT, INSERT(user_id,day,kind,calls,input_bytes,output_bytes,elapsed_ms),
        UPDATE(calls,input_bytes,output_bytes,elapsed_ms) ON public.ai_usage_daily TO %I',r);
      EXECUTE format('GRANT UPDATE(usage_limited_on) ON public.bot_draft_checks TO %I',r);
      EXECUTE format('CREATE POLICY %I ON public.ai_usage_daily TO %I USING (true)',
        CASE WHEN r='renote_prod_workers_writer' THEN 'renote_workers_writer_all' ELSE 'usage_writer' END,r);
    END IF;
  END LOOP;
END $grants$;
COMMIT;
