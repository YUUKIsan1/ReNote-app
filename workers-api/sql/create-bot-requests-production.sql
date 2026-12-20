-- request storage. Owner applies this file later, with the follow-up set, not from this PR.
-- Rebuilding bot_connections_scopes_check takes a short ACCESS EXCLUSIVE lock. Do it in a quiet window.
-- There is no down script back to four scopes: after any consent stores bot_requests:read, that CHECK would fail.
-- Applying this file does not advertise the scope or turn MCP_BOT_REQUESTS_ENABLED on.
BEGIN;
DO $bootstrap$
DECLARE r text; cols text; pol record; trigger_state "char";
BEGIN
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  -- Upgrade installed CHECKs too; CREATE TABLE IF NOT EXISTS cannot add the fifth scope.
  ALTER TABLE public.bot_connections DROP CONSTRAINT IF EXISTS bot_connections_scopes_check;
  -- A later Muse migration may already have stored the two explicit new scopes.
  -- Rehardening the full chain must not temporarily shrink their valid set.
  IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests')
    AND attname='requester_connection_id' AND NOT attisdropped) THEN
    ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_scopes_check CHECK
      (cardinality(scopes) BETWEEN 1 AND 7 AND array_position(scopes,NULL) IS NULL
        AND scopes <@ ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read','documents:read','bot_requests:create']::text[]);
  ELSE
    ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_scopes_check CHECK
      (cardinality(scopes) BETWEEN 1 AND 5 AND scopes <@ ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read']::text[]);
  END IF;
  CREATE TABLE IF NOT EXISTS public.bot_requests (
    id uuid PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    supabase_subject uuid NOT NULL,
    connection_id uuid NOT NULL REFERENCES public.bot_connections(id) ON DELETE CASCADE,
    client_operation_id uuid NOT NULL,
    fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
    source_kind text NOT NULL CHECK(source_kind IN ('task','document')),
    source_task_id bigint REFERENCES public.tasks(id) ON DELETE CASCADE,
    source_document_id bigint REFERENCES public.documents(id) ON DELETE CASCADE,
    project_id bigint REFERENCES public.projects(id) ON DELETE CASCADE,
    source_version text NOT NULL CHECK(length(source_version) BETWEEN 1 AND 64),
    operation text NOT NULL CHECK(operation IN ('create_document_draft','set_task_status')),
    instruction text NOT NULL CHECK(octet_length(instruction) BETWEEN 1 AND 4096),
    source_snapshot text CHECK(octet_length(source_snapshot)<=16384),
    target_status text CHECK(target_status IN ('pending','in_progress')),
    write_request_id uuid NOT NULL UNIQUE,
    state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','completed','cancelled','expired')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '7 days'),
    cancelled_at timestamptz,
    completed_at timestamptz,
    result_id bigint CHECK(result_id>0),
    result_status text,
    result_version text,
    UNIQUE(user_id,client_operation_id),
    CHECK((source_kind='task' AND source_task_id IS NOT NULL AND source_document_id IS NULL)
       OR (source_kind='document' AND source_document_id IS NOT NULL AND source_task_id IS NULL)),
    CHECK((operation='set_task_status' AND source_kind='task' AND target_status IS NOT NULL)
       OR (operation='create_document_draft' AND target_status IS NULL)),
    CHECK(expires_at>created_at),
    CONSTRAINT bot_requests_outcome_check CHECK(coalesce((state='pending' AND cancelled_at IS NULL AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
       OR (state='cancelled' AND cancelled_at>=created_at AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
       OR (state='expired' AND cancelled_at IS NULL AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
       OR (state='completed' AND cancelled_at IS NULL AND completed_at>=created_at AND result_id IS NOT NULL
         AND result_version IS NOT NULL AND length(result_version) BETWEEN 1 AND 64
         AND ((operation='create_document_draft' AND result_status='draft') OR (operation='set_task_status' AND result_status=target_status))),false))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS bot_requests_pending_connection_idx ON public.bot_requests(connection_id) WHERE state='pending';
  CREATE INDEX IF NOT EXISTS bot_requests_user_history_idx ON public.bot_requests(user_id,created_at DESC,id DESC);
  -- Re-apply replaces the outcome/state checks so a table created before expiry/completion still converges.
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_state_check;
  ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_state_check CHECK (state IN ('pending','completed','cancelled','expired'));
  FOR pol IN SELECT conname FROM pg_constraint WHERE conrelid='public.bot_requests'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) LIKE '%result_id%' AND pg_get_constraintdef(oid) LIKE '%completed%'
    AND conname<>'bot_requests_outcome_check'
  LOOP
    EXECUTE format('ALTER TABLE public.bot_requests DROP CONSTRAINT %I', pol.conname);
  END LOOP;
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_outcome_check;
  ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_outcome_check CHECK(coalesce(
    (state='pending' AND cancelled_at IS NULL AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
    OR (state='cancelled' AND cancelled_at>=created_at AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
    OR (state='expired' AND cancelled_at IS NULL AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
    OR (state='completed' AND cancelled_at IS NULL AND completed_at>=created_at AND result_id IS NOT NULL
      AND result_version IS NOT NULL AND length(result_version) BETWEEN 1 AND 64
      AND ((operation='create_document_draft' AND result_status='draft') OR (operation='set_task_status' AND result_status=target_status))),false));
  ALTER TABLE public.bot_requests ENABLE ROW LEVEL SECURITY;
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute WHERE attrelid='public.bot_requests'::regclass AND attnum>0 AND NOT attisdropped;
  REVOKE ALL ON public.bot_requests FROM PUBLIC;
  EXECUTE format('REVOKE ALL (%s) ON public.bot_requests FROM PUBLIC',cols);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.bot_requests FROM %I',r);
      EXECUTE format('REVOKE ALL (%s) ON public.bot_requests FROM %I',cols,r);
    END IF;
  END LOOP;
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests' LOOP
    EXECUTE format('DROP POLICY %I ON public.bot_requests',pol.policyname);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.bot_requests TO %I',r);
      EXECUTE format('GRANT INSERT(id,user_id,supabase_subject,connection_id,client_operation_id,fingerprint,source_kind,source_task_id,source_document_id,project_id,source_version,operation,instruction,source_snapshot,target_status,write_request_id) ON public.bot_requests TO %I',r);
      EXECUTE format('GRANT UPDATE(state,cancelled_at,completed_at,result_id,result_status,result_version) ON public.bot_requests TO %I',r);
      EXECUTE format('CREATE POLICY %I ON public.bot_requests FOR SELECT TO %I USING(true)',r||'_requests_read',r);
      EXECUTE format('CREATE POLICY %I ON public.bot_requests FOR INSERT TO %I WITH CHECK(state=''pending'')',r||'_requests_insert',r);
      EXECUTE format('CREATE POLICY %I ON public.bot_requests FOR UPDATE TO %I USING(state=''pending'') WITH CHECK(state IN (''cancelled'',''expired'',''completed''))',r||'_requests_update',r);
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR UPDATE TO %I USING(state='pending') WITH CHECK(
        (current_setting('renote.bot_request_actor',true)='browser' AND supabase_subject::text=current_setting('renote.bot_subject',true) AND (
          (state='cancelled' AND cancelled_at IS NOT NULL AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)
          OR (state='expired' AND expires_at<=clock_timestamp() AND cancelled_at IS NULL AND completed_at IS NULL AND result_id IS NULL AND result_status IS NULL AND result_version IS NULL)))
        OR (current_setting('renote.bot_request_actor',true)='bot' AND supabase_subject::text=current_setting('renote.bot_subject',true)
          AND connection_id::text=current_setting('renote.bot_connection_id',true)
          AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.scopes @> ARRAY['bot_requests:read']::text[])
          AND state='completed' AND expires_at>clock_timestamp()
          AND cancelled_at IS NULL AND completed_at IS NOT NULL AND result_id IS NOT NULL AND result_version IS NOT NULL
          AND ((operation='create_document_draft' AND result_status='draft') OR (operation='set_task_status' AND result_status=target_status))))$sql$,r||'_requests_transition',r);
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
        (((bot_requests.source_kind='task' AND EXISTS(SELECT 1 FROM public.tasks t
            WHERE t.id=bot_requests.source_task_id AND t.user_id=bot_requests.user_id
              AND t.project_id IS NOT DISTINCT FROM bot_requests.project_id))
          OR (bot_requests.source_kind='document' AND EXISTS(SELECT 1 FROM public.documents d
            WHERE d.id=bot_requests.source_document_id AND d.user_id=bot_requests.user_id
              AND d.project_id IS NOT DISTINCT FROM bot_requests.project_id)))
         AND (bot_requests.project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p
           WHERE p.id=bot_requests.project_id AND p.user_id=bot_requests.user_id)))$sql$,r||'_requests_source',r);
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR ALL TO %I
        USING ((current_setting('renote.bot_request_actor',true)='browser'
            AND supabase_subject::text=current_setting('renote.bot_subject',true)
            AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject))
          OR (current_setting('renote.bot_request_actor',true)='bot'
            AND supabase_subject::text=current_setting('renote.bot_subject',true)
            AND connection_id::text=current_setting('renote.bot_connection_id',true)
            AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.scopes @> ARRAY['bot_requests:read']::text[])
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
            AND state='completed'
            AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject)))$sql$,r||'_requests_browser',r);
      -- Cancellation/history remain available after revocation. New requests require a current matching grant.
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
        (EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.user_id=bot_requests.user_id
          AND b.supabase_subject=bot_requests.supabase_subject AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
          AND b.scopes @> ARRAY['bot_requests:read',CASE WHEN operation='set_task_status' THEN 'tasks:status:update' ELSE 'documents:draft:create' END]::text[]))$sql$,r||'_requests_connection',r);
    END IF;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $bootstrap$;
COMMIT;
