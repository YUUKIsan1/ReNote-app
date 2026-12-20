-- Owner applies manually after the API/UI follow-up set is ready, separately from Release.
BEGIN;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS content_format text NOT NULL DEFAULT 'page';
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_content_format_check;
ALTER TABLE public.documents ADD CONSTRAINT documents_content_format_check CHECK (
 content_format='page' OR (content_format='sheet' AND document_kind='knowledge' AND publication_status='draft' AND post_format='article' AND slide_url IS NULL)
);
-- Match the existing private-table bootstrap: the generic hook must not
-- inject broad policies while this table and its FK constraints are created.
DO $bootstrap$
DECLARE trigger_state "char";
BEGIN
 SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
 IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
 CREATE TABLE IF NOT EXISTS public.document_sheets (
 document_id bigint PRIMARY KEY REFERENCES public.documents(id) ON DELETE CASCADE,
 user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 data jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 last_operation_id uuid,
 last_fingerprint text,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT document_sheets_data_check CHECK((jsonb_typeof(data)='object' AND data->'version'='1'::jsonb AND jsonb_typeof(data->'columns')='array' AND jsonb_array_length(data->'columns') BETWEEN 1 AND 20 AND jsonb_typeof(data->'rows')='array' AND jsonb_array_length(data->'rows')<=200 AND octet_length(data::text)<=1048576) IS TRUE),
 CONSTRAINT document_sheets_receipt_check CHECK(((last_operation_id IS NULL AND last_fingerprint IS NULL) OR (last_operation_id IS NOT NULL AND last_fingerprint ~ '^[0-9a-f]{64}$')) IS TRUE)
);
 IF trigger_state='O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
 ELSIF trigger_state='A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
 ELSIF trigger_state='R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
 END IF;
END $bootstrap$;
CREATE INDEX IF NOT EXISTS document_sheets_user_id_idx ON public.document_sheets(user_id);
REVOKE ALL ON public.document_sheets FROM PUBLIC;
REVOKE ALL(document_id,user_id,data,revision,last_operation_id,last_fingerprint,updated_at) ON public.document_sheets FROM PUBLIC;
ALTER TABLE public.document_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_sheets FORCE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.guard_document_sheet() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $function$
BEGIN
 IF TG_TABLE_NAME='documents' THEN
  IF NEW.content_format IS DISTINCT FROM OLD.content_format OR (OLD.content_format='sheet' AND NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
   RAISE EXCEPTION 'document content format is immutable' USING ERRCODE='42501';
  END IF;
 ELSE
  IF TG_OP='UPDATE' AND (ROW(NEW.document_id,NEW.user_id) IS DISTINCT FROM ROW(OLD.document_id,OLD.user_id) OR NEW.revision<>OLD.revision+1) THEN
   RAISE EXCEPTION 'invalid sheet revision or identity' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.documents d WHERE d.id=NEW.document_id AND d.user_id=NEW.user_id AND d.content_format='sheet' AND d.publication_status='draft' AND d.document_kind='knowledge') THEN
   RAISE EXCEPTION 'sheet document unavailable' USING ERRCODE='42501';
  END IF;
 END IF;
 RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_document_sheet() FROM PUBLIC;
DROP TRIGGER IF EXISTS documents_content_format_guard ON public.documents;
CREATE TRIGGER documents_content_format_guard BEFORE UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.guard_document_sheet();
DROP TRIGGER IF EXISTS document_sheets_identity_guard ON public.document_sheets;
CREATE TRIGGER document_sheets_identity_guard BEFORE INSERT OR UPDATE ON public.document_sheets FOR EACH ROW EXECUTE FUNCTION public.guard_document_sheet();
DO $security$
DECLARE r text;p text;
BEGIN
 -- Replace policies injected by the common new-table hook with the owner-bound policies.
 FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='document_sheets' LOOP
  EXECUTE format('DROP POLICY %I ON public.document_sheets',p);
 END LOOP;
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
  IF to_regrole(r) IS NOT NULL THEN
   EXECUTE format('REVOKE ALL ON public.document_sheets FROM %I',r);
   EXECUTE format('REVOKE ALL(document_id,user_id,data,revision,last_operation_id,last_fingerprint,updated_at) ON public.document_sheets FROM %I',r);
   EXECUTE format('REVOKE ALL ON FUNCTION public.guard_document_sheet() FROM %I',r);
  END IF;
 END LOOP;
 FOREACH r IN ARRAY ARRAY['workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
  IF to_regrole(r) IS NOT NULL THEN
   EXECUTE format('GRANT SELECT ON public.document_sheets TO %I',r);
   EXECUTE format('CREATE POLICY %I ON public.document_sheets FOR SELECT TO %I USING (user_id=nullif(current_setting(''renote.sheet_user_id'',true),'''')::bigint)',r||'_sheet_read',r);
  END IF;
 END LOOP;
 FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
  IF to_regrole(r) IS NOT NULL THEN
   EXECUTE format('GRANT INSERT(content_format) ON public.documents TO %I',r);
   EXECUTE format('GRANT INSERT(document_id,user_id,data) ON public.document_sheets TO %I',r);
   EXECUTE format('GRANT UPDATE(data,revision,last_operation_id,last_fingerprint,updated_at) ON public.document_sheets TO %I',r);
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.guard_document_sheet() TO %I',r);
   EXECUTE format('CREATE POLICY %I ON public.document_sheets FOR INSERT TO %I WITH CHECK(user_id=nullif(current_setting(''renote.sheet_user_id'',true),'''')::bigint)',r||'_sheet_insert',r);
   EXECUTE format('CREATE POLICY %I ON public.document_sheets FOR UPDATE TO %I USING(user_id=nullif(current_setting(''renote.sheet_user_id'',true),'''')::bigint) WITH CHECK(user_id=nullif(current_setting(''renote.sheet_user_id'',true),'''')::bigint)',r||'_sheet_update',r);
   -- the policy reset above must not drop the Bot append guard. A Bot actor needs a live documents:append grant
   -- for its owner and can never create a sheet. Same text as add-bot-document-append-production.sql.
   IF to_regclass('public.bot_connections') IS NOT NULL THEN
    EXECUTE format($sql$CREATE POLICY %I ON public.document_sheets AS RESTRICTIVE FOR ALL TO %I
      USING (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' OR EXISTS(
        SELECT 1 FROM public.bot_connections b JOIN public.users u ON u.id=b.user_id
        WHERE b.id::text=current_setting('renote.bot_connection_id',true) AND b.user_id=document_sheets.user_id
          AND u.supabase_id=b.supabase_subject AND b.supabase_subject::text=current_setting('renote.bot_subject',true)
          AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp() AND b.scopes @> ARRAY['documents:append']::text[]))
      WITH CHECK (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' OR EXISTS(
        SELECT 1 FROM public.bot_connections b JOIN public.users u ON u.id=b.user_id
        WHERE b.id::text=current_setting('renote.bot_connection_id',true) AND b.user_id=document_sheets.user_id
          AND u.supabase_id=b.supabase_subject AND b.supabase_subject::text=current_setting('renote.bot_subject',true)
          AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp() AND b.scopes @> ARRAY['documents:append']::text[]))$sql$,
      r||'_sheet_bot_append',r);
    EXECUTE format($sql$CREATE POLICY %I ON public.document_sheets AS RESTRICTIVE FOR INSERT TO %I
      WITH CHECK (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot')$sql$,r||'_sheet_bot_no_insert',r);
   END IF;
  END IF;
 END LOOP;
CREATE POLICY sheet_owner_guard ON public.document_sheets AS RESTRICTIVE FOR ALL TO PUBLIC
 USING(user_id=nullif(current_setting('renote.sheet_user_id',true),'')::bigint AND EXISTS(SELECT 1 FROM public.documents d WHERE d.id=document_id AND d.user_id=document_sheets.user_id AND d.content_format='sheet'))
 WITH CHECK(user_id=nullif(current_setting('renote.sheet_user_id',true),'')::bigint AND EXISTS(SELECT 1 FROM public.documents d WHERE d.id=document_id AND d.user_id=document_sheets.user_id AND d.content_format='sheet'));
END $security$;
COMMIT;
