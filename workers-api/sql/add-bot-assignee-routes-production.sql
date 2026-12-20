-- assignee slots. Owner applies this after create-bot-requests-production.sql.
-- Applying it does not set BOT_REQUEST_ASSIGNEES_ENABLED. NULL assignee_slot keeps the previous connection scope.
BEGIN;
DO $assignee$
DECLARE r text; pol record; cols text; trigger_state "char";
BEGIN
  -- The generic CREATE TABLE trigger also runs inside this block and would
  -- install renote_workers_writer_all before these explicit policies.
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  ALTER TABLE public.bot_requests ADD COLUMN IF NOT EXISTS assignee_slot text;
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_assignee_slot_check;
  IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.bot_requests'::regclass
    AND attname='requester_connection_id' AND NOT attisdropped) THEN
    ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_assignee_slot_check
      CHECK (assignee_slot IS NULL OR assignee_slot IN ('grok','reno','cos','muse'));
  ELSE
    ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_assignee_slot_check
      CHECK (assignee_slot IS NULL OR assignee_slot IN ('grok','reno','cos'));
  END IF;

  CREATE TABLE IF NOT EXISTS public.bot_assignee_routes (
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    slot text NOT NULL CHECK (slot IN ('grok','reno','cos')),
    connection_id uuid NOT NULL REFERENCES public.bot_connections(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, slot),
    UNIQUE (connection_id)
  );
  ALTER TABLE public.bot_assignee_routes ENABLE ROW LEVEL SECURITY;
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute WHERE attrelid='public.bot_assignee_routes'::regclass AND attnum>0 AND NOT attisdropped;
  REVOKE ALL ON public.bot_assignee_routes FROM PUBLIC;
  EXECUTE format('REVOKE ALL (%s) ON public.bot_assignee_routes FROM PUBLIC', cols);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.bot_assignee_routes FROM %I', r);
      EXECUTE format('REVOKE ALL (%s) ON public.bot_assignee_routes FROM %I', cols, r);
    END IF;
  END LOOP;
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='bot_assignee_routes' LOOP
    EXECUTE format('DROP POLICY %I ON public.bot_assignee_routes', pol.policyname);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.bot_assignee_routes TO %I', r);
    EXECUTE format('GRANT INSERT (assignee_slot) ON public.bot_requests TO %I', r);
    -- Restrictive command policies survive a later generic permissive policy.
    EXECUTE format('CREATE POLICY %I ON public.bot_assignee_routes FOR ALL TO %I USING (true) WITH CHECK (true)', r||'_assignee_allow', r);
    EXECUTE format('CREATE POLICY %I ON public.bot_assignee_routes AS RESTRICTIVE FOR DELETE TO %I USING (false)', r||'_assignee_no_delete', r);
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_assignee_routes AS RESTRICTIVE FOR SELECT TO %I USING (
      EXISTS (SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true))
      AND ((current_setting('renote.bot_request_actor',true)='browser')
        OR (current_setting('renote.bot_request_actor',true)='bot' AND connection_id::text=current_setting('renote.bot_connection_id',true))))$sql$, r||'_assignee_read', r);
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_assignee_routes AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (
      current_setting('renote.bot_request_actor',true)='browser'
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true))
      AND EXISTS (SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.user_id=bot_assignee_routes.user_id
        AND b.supabase_subject::text=current_setting('renote.bot_subject',true) AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
        AND b.scopes @> ARRAY['bot_requests:read']::text[]
        AND b.scopes && ARRAY['documents:draft:create','tasks:status:update']::text[]))$sql$, r||'_assignee_insert', r);
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_assignee_routes AS RESTRICTIVE FOR UPDATE TO %I USING (
      current_setting('renote.bot_request_actor',true)='browser'
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true)))
      WITH CHECK (
      current_setting('renote.bot_request_actor',true)='browser'
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true))
      AND EXISTS (SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.user_id=bot_assignee_routes.user_id
        AND b.supabase_subject::text=current_setting('renote.bot_subject',true) AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
        AND b.scopes @> ARRAY['bot_requests:read']::text[]
        AND b.scopes && ARRAY['documents:draft:create','tasks:status:update']::text[]))$sql$, r||'_assignee_update', r);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_requests', r||'_requests_browser');
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR ALL TO %I
      USING ((current_setting('renote.bot_request_actor',true)='browser'
          AND supabase_subject::text=current_setting('renote.bot_subject',true)
          AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject))
        OR (current_setting('renote.bot_request_actor',true)='bot'
          AND supabase_subject::text=current_setting('renote.bot_subject',true)
          AND connection_id::text=current_setting('renote.bot_connection_id',true)
          AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.scopes @> ARRAY['bot_requests:read']::text[])
          AND (assignee_slot IS NULL OR EXISTS (SELECT 1 FROM public.bot_assignee_routes route
            WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id))
          AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject)
          AND ((source_kind='task' AND EXISTS(SELECT 1 FROM public.tasks t WHERE t.id=source_task_id AND t.user_id=bot_requests.user_id AND t.project_id IS NOT DISTINCT FROM bot_requests.project_id))
            OR (source_kind='document' AND EXISTS(SELECT 1 FROM public.documents d WHERE d.id=source_document_id AND d.user_id=bot_requests.user_id AND d.project_id IS NOT DISTINCT FROM bot_requests.project_id)))
          AND (project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p WHERE p.id=project_id AND p.user_id=bot_requests.user_id))))
      WITH CHECK ((current_setting('renote.bot_request_actor',true)='browser'
          AND supabase_subject::text=current_setting('renote.bot_subject',true)
          AND state IN ('pending','cancelled','expired')
          AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject))
        OR (current_setting('renote.bot_request_actor',true)='bot'
          AND supabase_subject::text=current_setting('renote.bot_subject',true)
          AND connection_id::text=current_setting('renote.bot_connection_id',true)
          AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.scopes @> ARRAY['bot_requests:read']::text[])
          AND (assignee_slot IS NULL OR EXISTS (SELECT 1 FROM public.bot_assignee_routes route
            WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id))
          AND state='completed'
          AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject)))$sql$, r||'_requests_browser', r);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_requests', r||'_requests_connection');
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
      (EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.user_id=bot_requests.user_id
        AND b.supabase_subject=bot_requests.supabase_subject AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
        AND b.scopes @> ARRAY['bot_requests:read',CASE WHEN operation='set_task_status' THEN 'tasks:status:update' ELSE 'documents:draft:create' END]::text[])
       AND (assignee_slot IS NULL OR EXISTS (SELECT 1 FROM public.bot_assignee_routes route
        WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id)))$sql$, r||'_requests_connection', r);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='bot_requests_assignee_slot_check' AND conrelid='public.bot_requests'::regclass) THEN
    RAISE EXCEPTION 'bot_requests assignee slot check is missing';
  END IF;
  IF to_regclass('public.bot_assignee_routes') IS NULL THEN
    RAISE EXCEPTION 'bot_assignee_routes is missing';
  END IF;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $assignee$;
COMMIT;
