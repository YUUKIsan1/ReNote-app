-- Apply after add-content-protection-production.sql, before the new Workers.
BEGIN;
-- Match the existing private-table bootstrap: the generic hook must not
-- inject broad policies while this table and its FK constraints are created.
DO $bootstrap$
DECLARE trigger_state "char";
BEGIN
 SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
 IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
 CREATE TABLE IF NOT EXISTS public.document_revisions (
   id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
   document_id bigint NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
   user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
   title text NOT NULL,
   excerpt text NOT NULL,
   source text NOT NULL CHECK (source IN ('manual','bot','sync','restore')),
   created_at timestamptz NOT NULL DEFAULT clock_timestamp()
 );
 IF trigger_state='O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
 ELSIF trigger_state='A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
 ELSIF trigger_state='R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
 END IF;
END $bootstrap$;
CREATE INDEX IF NOT EXISTS document_revisions_latest_idx ON public.document_revisions(document_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS document_revisions_user_idx ON public.document_revisions(user_id);
ALTER TABLE public.document_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_revisions FORCE ROW LEVEL SECURITY;

-- The bot writer can insert but cannot read revisions. Compare the latest
-- snapshot inside the trigger, without returning any history to the caller.
CREATE OR REPLACE FUNCTION public.guard_document_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE previous public.document_revisions%ROWTYPE;
BEGIN
  IF NEW.user_id IS DISTINCT FROM nullif(current_setting('renote.revision_user_id',true),'')::bigint
    OR NOT EXISTS (SELECT 1 FROM public.documents d
      WHERE d.id=NEW.document_id AND d.user_id=NEW.user_id AND d.content_format='page'
        AND NOT d.protection_enabled FOR UPDATE) THEN
    RAISE EXCEPTION 'document revision unavailable' USING ERRCODE='42501';
  END IF;
  SELECT * INTO previous FROM public.document_revisions
    WHERE document_id=NEW.document_id AND user_id=NEW.user_id ORDER BY created_at DESC,id DESC LIMIT 1;
  IF FOUND AND ((previous.title=NEW.title AND previous.excerpt=NEW.excerpt)
      OR (previous.source='manual' AND NEW.source='manual'
        AND previous.created_at >= clock_timestamp() - interval '10 minutes')) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.trim_document_revisions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
  DELETE FROM public.document_revisions WHERE id IN (
    SELECT id FROM public.document_revisions WHERE document_id=NEW.document_id
    ORDER BY created_at DESC,id DESC OFFSET 50
  );
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.guard_document_revision(), public.trim_document_revisions() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_document_revision ON public.document_revisions;
CREATE TRIGGER guard_document_revision BEFORE INSERT ON public.document_revisions
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_revision();
DROP TRIGGER IF EXISTS trim_document_revisions ON public.document_revisions;
CREATE TRIGGER trim_document_revisions AFTER INSERT ON public.document_revisions
  FOR EACH ROW EXECUTE FUNCTION public.trim_document_revisions();

CREATE OR REPLACE FUNCTION public.clear_protected_content_copies() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET row_security=off AS $$
BEGIN
  IF TG_RELID='public.documents'::regclass THEN
    DELETE FROM public.document_revisions WHERE document_id = NEW.id AND user_id = NEW.user_id;
    UPDATE public.bot_requests SET source_snapshot=NULL
      WHERE user_id=NEW.user_id AND source_document_id=NEW.id AND source_snapshot IS NOT NULL;
  ELSIF TG_RELID='public.memos'::regclass THEN
    UPDATE public.bot_requests SET source_snapshot=NULL
      WHERE user_id=NEW.user_id AND source_snapshot IS NOT NULL AND source_task_id IN
        (SELECT id FROM public.tasks WHERE source_memo_id=NEW.id AND user_id=NEW.user_id);
    -- Keep the deduplication key, but never replay the original body.
    UPDATE public.idempotency_keys SET body=jsonb_build_object('memo',jsonb_build_object(
      'id',NEW.id::text,'memo_text',NEW.protection_label,'protection_label',NEW.protection_label,
      'protection_enabled',true,'locked',true,'status',NEW.status,'created_at',NEW.created_at))::text
      WHERE user_id=NEW.user_id AND path='/api/v1/memos' AND method='POST'
        AND body::jsonb #>> '{memo,id}'=NEW.id::text;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.clear_protected_content_copies() FROM PUBLIC;

REVOKE ALL ON public.document_revisions FROM PUBLIC;
REVOKE ALL(id,document_id,user_id,title,excerpt,source,created_at) ON public.document_revisions FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.document_revisions_id_seq FROM PUBLIC;
DO $security$
DECLARE r text; p text;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='document_revisions' LOOP
    EXECUTE format('DROP POLICY %I ON public.document_revisions',p);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
      'renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('REVOKE ALL ON public.document_revisions FROM %I',r);
    EXECUTE format('REVOKE ALL(id,document_id,user_id,title,excerpt,source,created_at) ON public.document_revisions FROM %I',r);
    EXECUTE format('REVOKE ALL ON SEQUENCE public.document_revisions_id_seq FROM %I',r);
    EXECUTE format('REVOKE ALL ON FUNCTION public.guard_document_revision(), public.trim_document_revisions(), public.clear_protected_content_copies() FROM %I',r);
    IF r IN ('anon','authenticated','service_role') THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT ON public.document_revisions TO %I',r);
    EXECUTE format($sql$CREATE POLICY %I ON public.document_revisions FOR SELECT TO %I
      USING (user_id=nullif(current_setting('renote.revision_user_id',true),'')::bigint)$sql$,r||'_revision_read',r);
    IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
      EXECUTE format('GRANT INSERT(document_id,user_id,title,excerpt,source) ON public.document_revisions TO %I',r);
      EXECUTE format($sql$CREATE POLICY %I ON public.document_revisions FOR INSERT TO %I
        WITH CHECK (user_id=nullif(current_setting('renote.revision_user_id',true),'')::bigint)$sql$,r||'_revision_insert',r);
    END IF;
  END LOOP;
END $security$;
CREATE POLICY revision_no_bot_read ON public.document_revisions AS RESTRICTIVE FOR SELECT TO PUBLIC
  USING (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot');
COMMIT;
