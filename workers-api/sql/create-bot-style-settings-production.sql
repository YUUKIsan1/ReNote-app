-- private style settings. Owner applies STG -> production separately from Release.
-- Requires Document sheets; review SQL is optional (feedback returns no rows until installed).
-- No application rows, flags or secrets are changed by this script. Reapply is safe.
-- Quiet window: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on documents; on reapply,
-- DROP TRIGGER briefly takes ACCESS EXCLUSIVE. lock_timeout=2s rolls the transaction back on contention.
-- Stop both style flags before any rollback. Usually retain the inert SQL. For full removal:
-- DROP TRIGGER documents_release_bot_style ON public.documents; DROP TABLE public.bot_style_settings;
-- then DROP FUNCTION public.guard_bot_style_settings(),public.release_bot_style_reference(),
-- public.read_bot_style_feedback(),public.read_bot_style_metrics() in one owner-managed transaction.
-- Removal loses settings only (not Documents/sheets/feedback); never use CASCADE. See MCP operations.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
DO $bootstrap$
DECLARE trigger_state "char"; r text; cols text; p record;
BEGIN
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  CREATE TABLE IF NOT EXISTS public.bot_style_settings (
    user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    style_document_id bigint REFERENCES public.documents(id) ON DELETE SET NULL,
    metrics_sheet_id bigint REFERENCES public.documents(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  ALTER TABLE public.bot_style_settings ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.bot_style_settings FORCE ROW LEVEL SECURITY;
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
    WHERE attrelid='public.bot_style_settings'::regclass AND attnum>0 AND NOT attisdropped;
  REVOKE ALL ON public.bot_style_settings FROM PUBLIC;
  EXECUTE format('REVOKE ALL (%s) ON public.bot_style_settings FROM PUBLIC',cols);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.bot_style_settings FROM %I',r);
      EXECUTE format('REVOKE ALL (%s) ON public.bot_style_settings FROM %I',cols,r);
    END IF;
  END LOOP;
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='bot_style_settings' LOOP
    EXECUTE format('DROP POLICY %I ON public.bot_style_settings',p.policyname);
  END LOOP;
  -- Restrictive policies still protect this private table if generic hardening adds an allow policy.
  CREATE POLICY style_owner_guard ON public.bot_style_settings AS RESTRICTIVE FOR ALL USING (
    EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true))
    AND NOT EXISTS(SELECT 1 FROM public.withdrawn_users w WHERE w.supabase_id::text=current_setting('renote.bot_subject',true))
    AND NOT EXISTS(SELECT 1 FROM public.withdrawal_storage_cleanups c WHERE c.supabase_id::text=current_setting('renote.bot_subject',true))
  ) WITH CHECK (
    EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id::text=current_setting('renote.bot_subject',true))
    AND NOT EXISTS(SELECT 1 FROM public.withdrawn_users w WHERE w.supabase_id::text=current_setting('renote.bot_subject',true))
    AND NOT EXISTS(SELECT 1 FROM public.withdrawal_storage_cleanups c WHERE c.supabase_id::text=current_setting('renote.bot_subject',true))
  );
  CREATE POLICY style_read_guard ON public.bot_style_settings AS RESTRICTIVE FOR SELECT USING (
    current_setting('renote.bot_request_actor',true)='browser'
    OR (current_setting('renote.bot_request_actor',true)='bot' AND EXISTS (
      SELECT 1 FROM public.bot_connections c WHERE c.id::text=current_setting('renote.bot_connection_id',true)
        AND c.user_id=bot_style_settings.user_id AND c.supabase_subject::text=current_setting('renote.bot_subject',true)
        AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp() AND c.scopes @> ARRAY['documents:read']::text[]))
  );
  CREATE POLICY style_insert_guard ON public.bot_style_settings AS RESTRICTIVE FOR INSERT
    WITH CHECK(current_setting('renote.bot_request_actor',true)='browser');
  CREATE POLICY style_update_guard ON public.bot_style_settings AS RESTRICTIVE FOR UPDATE
    USING(current_setting('renote.bot_request_actor',true)='browser') WITH CHECK(current_setting('renote.bot_request_actor',true)='browser');
  CREATE POLICY style_delete_guard ON public.bot_style_settings AS RESTRICTIVE FOR DELETE USING(false);
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.bot_style_settings TO %I',r);
      EXECUTE format('GRANT INSERT(user_id,style_document_id,metrics_sheet_id) ON public.bot_style_settings TO %I',r);
      EXECUTE format('GRANT UPDATE(style_document_id,metrics_sheet_id) ON public.bot_style_settings TO %I',r);
      EXECUTE format('CREATE POLICY %I ON public.bot_style_settings FOR ALL TO %I USING(true) WITH CHECK(true)',r||'_style_allow',r);
    END IF;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $bootstrap$;

CREATE OR REPLACE FUNCTION public.guard_bot_style_settings() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'style identity is immutable' USING ERRCODE='42501';
  END IF;
  IF (NEW.style_document_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.documents d
      WHERE d.id=NEW.style_document_id AND d.user_id=NEW.user_id AND d.content_format='page'
        AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p WHERE p.id=d.project_id AND p.user_id=NEW.user_id))))
    OR (NEW.metrics_sheet_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.documents d
      WHERE d.id=NEW.metrics_sheet_id AND d.user_id=NEW.user_id AND d.content_format='sheet'
        AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p WHERE p.id=d.project_id AND p.user_id=NEW.user_id)))) THEN
    RAISE EXCEPTION 'style target unavailable' USING ERRCODE='42501';
  END IF;
  NEW.updated_at=clock_timestamp();
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS bot_style_settings_guard ON public.bot_style_settings;
CREATE TRIGGER bot_style_settings_guard BEFORE INSERT OR UPDATE ON public.bot_style_settings
  FOR EACH ROW EXECUTE FUNCTION public.guard_bot_style_settings();

-- Narrow trigger-only definer: release references when a page changes owner/project/format.
-- FK SET NULL covers deletion. No caller-supplied ID or arbitrary query is accepted.
CREATE OR REPLACE FUNCTION public.release_bot_style_reference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
BEGIN
  UPDATE public.bot_style_settings s SET
    style_document_id=CASE WHEN s.style_document_id=NEW.id THEN NULL ELSE s.style_document_id END,
    metrics_sheet_id=CASE WHEN s.metrics_sheet_id=NEW.id THEN NULL ELSE s.metrics_sheet_id END
    WHERE (s.style_document_id=NEW.id OR s.metrics_sheet_id=NEW.id)
      AND (NEW.user_id<>s.user_id OR NEW.content_format<>OLD.content_format
        OR (NEW.project_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.projects p WHERE p.id=NEW.project_id AND p.user_id=s.user_id)));
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS documents_release_bot_style ON public.documents;
CREATE TRIGGER documents_release_bot_style AFTER UPDATE OF user_id,project_id,content_format ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.release_bot_style_reference();

-- Owner-wide feedback must not relax the connection-bound bot_requests RLS.
-- This definer returns only four named fields after checking subject, active account and live read grant.
CREATE OR REPLACE FUNCTION public.read_bot_style_feedback()
RETURNS TABLE(decision text,note text,created_at timestamptz,result_title text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE owner_id bigint;
BEGIN
  IF current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' THEN RETURN; END IF;
  SELECT u.id INTO owner_id FROM public.users u JOIN public.bot_connections c ON c.user_id=u.id AND c.supabase_subject=u.supabase_id
    WHERE u.supabase_id::text=current_setting('renote.bot_subject',true)
      AND c.id::text=current_setting('renote.bot_connection_id',true) AND c.revoked_at IS NULL
      AND c.expires_at>clock_timestamp() AND c.scopes @> ARRAY['documents:read']::text[]
      AND NOT EXISTS(SELECT 1 FROM public.withdrawn_users w WHERE w.supabase_id=u.supabase_id)
      AND NOT EXISTS(SELECT 1 FROM public.withdrawal_storage_cleanups w WHERE w.supabase_id=u.supabase_id);
  IF owner_id IS NULL OR (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests')
    AND attname IN ('owner_review','owner_review_note','owner_reviewed_at') AND NOT attisdropped)<>3 THEN RETURN; END IF;
  RETURN QUERY EXECUTE $q$
    SELECT r.owner_review,r.owner_review_note,r.created_at,left(d.title,200)::text
    FROM public.bot_requests r LEFT JOIN public.documents d ON d.id=r.result_id AND d.user_id=r.user_id
      AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p WHERE p.id=d.project_id AND p.user_id=r.user_id))
    WHERE r.user_id=$1 AND r.supabase_subject::text=$2 AND r.owner_review IN ('accepted','redo')
    ORDER BY r.owner_reviewed_at DESC,r.id DESC LIMIT 20$q$
    USING owner_id,current_setting('renote.bot_subject',true);
END $fn$;
-- Direct document_sheets RLS requires documents:append for a Bot. Do not broaden it.
-- documents:read already reads sheet cells via get_document's Markdown excerpt up to 64KiB.
-- This definer adds structured newest rows from the selected sheet, including sheets over that limit;
-- the caller bounds the column/row payload to 16KiB. Never accept a supplied Document ID.
CREATE OR REPLACE FUNCTION public.read_bot_style_metrics()
RETURNS TABLE(id text,title text,data jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
BEGIN
  IF current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' THEN RETURN; END IF;
  RETURN QUERY SELECT d.id::text,left(d.title,200)::text,ds.data FROM public.bot_style_settings s
    JOIN public.users u ON u.id=s.user_id
    JOIN public.bot_connections c ON c.user_id=u.id AND c.supabase_subject=u.supabase_id
    JOIN public.documents d ON d.id=s.metrics_sheet_id AND d.user_id=s.user_id AND d.content_format='sheet'
    JOIN public.document_sheets ds ON ds.document_id=d.id AND ds.user_id=s.user_id
    WHERE u.supabase_id::text=current_setting('renote.bot_subject',true)
      AND c.id::text=current_setting('renote.bot_connection_id',true) AND c.revoked_at IS NULL
      AND c.expires_at>clock_timestamp() AND c.scopes @> ARRAY['documents:read']::text[]
      AND (d.project_id IS NULL OR EXISTS(SELECT 1 FROM public.projects p WHERE p.id=d.project_id AND p.user_id=s.user_id))
      AND NOT EXISTS(SELECT 1 FROM public.withdrawn_users w WHERE w.supabase_id=u.supabase_id)
      AND NOT EXISTS(SELECT 1 FROM public.withdrawal_storage_cleanups w WHERE w.supabase_id=u.supabase_id);
END $fn$;
REVOKE ALL ON FUNCTION public.guard_bot_style_settings(),public.release_bot_style_reference(),public.read_bot_style_feedback(),public.read_bot_style_metrics() FROM PUBLIC;
DO $grants$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_bot_style_settings(),public.release_bot_style_reference(),public.read_bot_style_feedback(),public.read_bot_style_metrics() FROM %I',r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.guard_bot_style_settings(),public.read_bot_style_feedback(),public.read_bot_style_metrics() TO %I',r);
    END IF;
  END LOOP;
END $grants$;
COMMIT;
