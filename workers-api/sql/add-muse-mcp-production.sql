-- candidate only. Owner applies after the Bot request/assignee SQL chain.
-- Does not enable any feature or upgrade existing connections/scopes.
BEGIN;
ALTER TABLE public.bot_connections DROP CONSTRAINT IF EXISTS bot_connections_scopes_check;
ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_scopes_check CHECK (
  cardinality(scopes) BETWEEN 1 AND 7 AND array_position(scopes,NULL) IS NULL
  AND scopes <@ ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read','documents:read','bot_requests:create']::text[]);
ALTER TABLE public.bot_requests ADD COLUMN IF NOT EXISTS requester_connection_id uuid
  REFERENCES public.bot_connections(id) ON DELETE SET NULL;
ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_assignee_slot_check;
ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_assignee_slot_check
  CHECK (assignee_slot IS NULL OR assignee_slot IN ('grok','reno','cos','muse'));
ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_requester_check;
ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_requester_check
  CHECK (requester_connection_id IS NULL OR (assignee_slot='muse' AND requester_connection_id<>connection_id AND source_snapshot IS NULL));
ALTER TABLE public.bot_assignee_routes DROP CONSTRAINT IF EXISTS bot_assignee_routes_slot_check;
ALTER TABLE public.bot_assignee_routes ADD CONSTRAINT bot_assignee_routes_slot_check CHECK(slot IN ('grok','reno','cos','muse'));
CREATE INDEX IF NOT EXISTS bot_requests_sender_history ON public.bot_requests(requester_connection_id,created_at DESC,id DESC)
  WHERE requester_connection_id IS NOT NULL;

-- A sender cannot SELECT other connections' private requests. This no-argument,
-- fixed-clock helper releases expired pending slots and checks the owner cap
-- without returning IDs, instructions, snapshots, or even the pending count.
CREATE OR REPLACE FUNCTION public.prepare_bot_request_creation() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $prepare$
DECLARE subject uuid; caller uuid; owner_id bigint;
BEGIN
  -- The cap/expiry calculation must see every owner row, not a filtered RLS view.
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class t JOIN pg_catalog.pg_roles r ON r.rolname=current_user
    WHERE t.oid='public.bot_requests'::pg_catalog.regclass AND NOT t.relforcerowsecurity
      AND (t.relowner=r.oid OR r.rolbypassrls OR r.rolsuper)) THEN
    RAISE EXCEPTION 'request creation unavailable' USING ERRCODE='42501';
  END IF;
  IF current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' THEN
    RAISE EXCEPTION 'request creation unavailable' USING ERRCODE='42501';
  END IF;
  subject := nullif(current_setting('renote.bot_subject',true),'')::uuid;
  caller := nullif(current_setting('renote.bot_connection_id',true),'')::uuid;
  IF subject IS NULL OR caller IS NULL THEN
    RAISE EXCEPTION 'request creation unavailable' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('storage-upload:'||subject::text,0));
  PERFORM pg_advisory_xact_lock(hashtext('account:'||subject::text));
  SELECT u.id INTO owner_id FROM public.users u WHERE u.supabase_id=subject
    AND NOT EXISTS(SELECT 1 FROM public.withdrawn_users w WHERE w.supabase_id=subject)
    AND NOT EXISTS(SELECT 1 FROM public.withdrawal_storage_cleanups c WHERE c.supabase_id=subject)
    AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=caller AND b.user_id=u.id AND b.supabase_subject=subject
      AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp() AND b.scopes @> ARRAY['bot_requests:create']::text[]);
  IF owner_id IS NULL THEN RAISE EXCEPTION 'request creation unavailable' USING ERRCODE='42501'; END IF;
  UPDATE public.bot_requests SET state='expired'
    WHERE user_id=owner_id AND state='pending' AND expires_at<=clock_timestamp();
  RETURN (SELECT count(*)<100 FROM public.bot_requests WHERE user_id=owner_id AND state='pending');
END $prepare$;
REVOKE ALL ON FUNCTION public.prepare_bot_request_creation() FROM PUBLIC;
DO $muse$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.prepare_bot_request_creation() FROM %I',r);
      EXECUTE format('REVOKE INSERT(requester_connection_id),UPDATE(requester_connection_id) ON public.bot_requests FROM %I',r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.prepare_bot_request_creation() TO %I',r);
    EXECUTE format('GRANT INSERT(requester_connection_id) ON public.bot_requests TO %I',r);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_assignee_routes',r||'_assignee_read');
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_assignee_routes AS RESTRICTIVE FOR SELECT TO %I USING (
      EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true))
      AND (current_setting('renote.bot_request_actor',true)='browser'
        OR (current_setting('renote.bot_request_actor',true)='bot' AND
          (connection_id::text=current_setting('renote.bot_connection_id',true)
           OR (slot='muse' AND EXISTS(SELECT 1 FROM public.bot_connections sender
             WHERE sender.id::text=current_setting('renote.bot_connection_id',true) AND sender.user_id=bot_assignee_routes.user_id
               AND sender.supabase_subject::text=current_setting('renote.bot_subject',true)
               AND sender.revoked_at IS NULL AND sender.expires_at>clock_timestamp()
               AND sender.scopes @> ARRAY['bot_requests:create']::text[]))))))$sql$,r||'_assignee_read',r);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_requests',r||'_requests_browser');
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR ALL TO %I
      USING ((supabase_subject::text=current_setting('renote.bot_subject',true)
        AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject)) AND (
          current_setting('renote.bot_request_actor',true)='browser'
          OR (current_setting('renote.bot_request_actor',true)='bot'
            AND (((source_kind='task' AND EXISTS(SELECT 1 FROM public.tasks t WHERE t.id=source_task_id AND t.user_id=bot_requests.user_id AND t.project_id IS NOT DISTINCT FROM bot_requests.project_id))
            OR (source_kind='document' AND EXISTS(SELECT 1 FROM public.documents d WHERE d.id=source_document_id AND d.user_id=bot_requests.user_id AND d.project_id IS NOT DISTINCT FROM bot_requests.project_id)))
          AND (project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p WHERE p.id=project_id AND p.user_id=bot_requests.user_id))) AND ((connection_id::text=current_setting('renote.bot_connection_id',true)
              AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.scopes @> ARRAY['bot_requests:read']::text[])
              AND (assignee_slot IS NULL OR EXISTS(SELECT 1 FROM public.bot_assignee_routes route
                WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id))) OR (requester_connection_id::text=current_setting('renote.bot_connection_id',true)
              AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=requester_connection_id AND b.user_id=bot_requests.user_id
                AND b.supabase_subject=bot_requests.supabase_subject AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
                AND b.scopes @> ARRAY['bot_requests:create']::text[]))))))
      WITH CHECK ((supabase_subject::text=current_setting('renote.bot_subject',true)
        AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject)) AND (
          (current_setting('renote.bot_request_actor',true)='browser' AND state IN ('pending','cancelled','expired'))
          OR (current_setting('renote.bot_request_actor',true)='bot' AND (
            (state='pending' AND (requester_connection_id::text=current_setting('renote.bot_connection_id',true)
              AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=requester_connection_id AND b.user_id=bot_requests.user_id
                AND b.supabase_subject=bot_requests.supabase_subject AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
                AND b.scopes @> ARRAY['bot_requests:create']::text[]))) OR (state='completed' AND (connection_id::text=current_setting('renote.bot_connection_id',true)
              AND EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.scopes @> ARRAY['bot_requests:read']::text[])
              AND (assignee_slot IS NULL OR EXISTS(SELECT 1 FROM public.bot_assignee_routes route
                WHERE route.user_id=bot_requests.user_id AND route.slot=bot_requests.assignee_slot AND route.connection_id=bot_requests.connection_id))))))))$sql$,r||'_requests_browser',r);
    -- Existing restrictive source/recipient/transition policies remain in place.
    -- In particular sender SELECT/INSERT does not permit pending->completed UPDATE.
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_requests',r||'_requests_requester');
    EXECUTE format($sql$CREATE POLICY %I ON public.bot_requests AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (
      (current_setting('renote.bot_request_actor',true)='browser' AND requester_connection_id IS NULL)
      OR (current_setting('renote.bot_request_actor',true)='bot'
        AND requester_connection_id::text=current_setting('renote.bot_connection_id',true)
        AND assignee_slot='muse' AND requester_connection_id<>connection_id AND source_snapshot IS NULL
        AND EXISTS(SELECT 1 FROM public.bot_connections sender WHERE sender.id=requester_connection_id AND sender.user_id=bot_requests.user_id
          AND sender.supabase_subject=bot_requests.supabase_subject AND sender.revoked_at IS NULL AND sender.expires_at>clock_timestamp()
          AND sender.scopes @> ARRAY['bot_requests:create',CASE WHEN source_kind='task' THEN 'tasks:read' ELSE 'documents:read' END]::text[])))$sql$,r||'_requests_requester',r);
  END LOOP;
END $muse$;
COMMIT;
