-- wake reservation. Owner applies this after create-bot-requests-production.sql, with the follow-up set.
-- Applying this file does not turn BOT_REQUESTS_UI_ENABLED or BOT_REQUESTS_WEBHOOK_ENABLED on.
-- The row stores only the attempt state. It does not store the URL, key, response body, or request text.
BEGIN;
DO $wake$
DECLARE r text; cols text; pol record; trigger_state "char";
BEGIN
  -- The generic CREATE TABLE trigger also runs inside this block and would
  -- install renote_workers_writer_all before these explicit policies.
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  CREATE TABLE IF NOT EXISTS public.bot_request_wakeups (
    request_id uuid PRIMARY KEY REFERENCES public.bot_requests(id) ON DELETE CASCADE,
    user_id bigint NOT NULL,
    supabase_subject uuid NOT NULL,
    connection_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('reserved','accepted','rejected','unknown')),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  ALTER TABLE public.bot_request_wakeups ENABLE ROW LEVEL SECURITY;
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute WHERE attrelid='public.bot_request_wakeups'::regclass AND attnum>0 AND NOT attisdropped;
  REVOKE ALL ON public.bot_request_wakeups FROM PUBLIC;
  EXECUTE format('REVOKE ALL (%s) ON public.bot_request_wakeups FROM PUBLIC', cols);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.bot_request_wakeups FROM %I', r);
      EXECUTE format('REVOKE ALL (%s) ON public.bot_request_wakeups FROM %I', cols, r);
    END IF;
  END LOOP;
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='bot_request_wakeups' LOOP
    EXECUTE format('DROP POLICY %I ON public.bot_request_wakeups', pol.policyname);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.bot_request_wakeups TO %I', r);
      EXECUTE format('GRANT INSERT (request_id, user_id, supabase_subject, connection_id, state) ON public.bot_request_wakeups TO %I', r);
      EXECUTE format('GRANT UPDATE (state, updated_at) ON public.bot_request_wakeups TO %I', r);
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_request_wakeups AS RESTRICTIVE FOR ALL TO %I
        USING (current_setting('renote.bot_request_actor',true)='browser' AND supabase_subject::text=current_setting('renote.bot_subject',true))
        WITH CHECK (current_setting('renote.bot_request_actor',true)='browser' AND supabase_subject::text=current_setting('renote.bot_subject',true))$sql$, r||'_wake_browser', r);
      EXECUTE format('CREATE POLICY %I ON public.bot_request_wakeups FOR SELECT TO %I USING (true)', r||'_wake_read', r);
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_request_wakeups FOR INSERT TO %I WITH CHECK (
        state='reserved' AND EXISTS (SELECT 1 FROM public.bot_requests q WHERE q.id=request_id AND q.user_id=bot_request_wakeups.user_id
          AND q.supabase_subject=bot_request_wakeups.supabase_subject AND q.connection_id=bot_request_wakeups.connection_id AND q.state='pending'))$sql$, r||'_wake_insert', r);
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_request_wakeups FOR UPDATE TO %I
        USING (state IN ('reserved','rejected','unknown')) WITH CHECK (state IN ('reserved','accepted','rejected','unknown'))$sql$, r||'_wake_update', r);
    END IF;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $wake$;
COMMIT;
