-- Apply after add-context-index-production.sql, before deploying the context reader.
-- An unaccepted draft needs only its document key and exact generated version.
-- Do not update documents: this would change xmin and invalidate review/redo.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';

CREATE TABLE IF NOT EXISTS public.context_unaccepted_drafts (
  document_id bigint PRIMARY KEY,
  generated_version text NOT NULL
);
-- Keep the FK separate for the production CREATE TABLE event hook.
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.context_unaccepted_drafts'::regclass
    AND conname='context_unaccepted_drafts_document_id_fkey') THEN
    ALTER TABLE public.context_unaccepted_drafts ADD CONSTRAINT context_unaccepted_drafts_document_id_fkey
      FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;
  END IF;
END $fk$;

ALTER TABLE public.context_unaccepted_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.context_unaccepted_drafts FROM PUBLIC;
DROP POLICY IF EXISTS renote_workers_reader_select ON public.context_unaccepted_drafts;
DROP POLICY IF EXISTS renote_workers_writer_all ON public.context_unaccepted_drafts;
DROP POLICY IF EXISTS draft_read ON public.context_unaccepted_drafts;
DROP POLICY IF EXISTS draft_owner ON public.context_unaccepted_drafts;
-- Keep the owner gate restrictive even after reapplying the standard Workers policies.
CREATE POLICY draft_read ON public.context_unaccepted_drafts FOR SELECT USING (true);
CREATE POLICY draft_owner ON public.context_unaccepted_drafts AS RESTRICTIVE FOR SELECT USING (
  ((SELECT current_setting('renote.bot_request_actor',true))='browser' OR
    ((SELECT current_setting('renote.bot_request_actor',true))='bot' AND EXISTS (
      SELECT FROM public.bot_connections c
      WHERE c.id::text=(SELECT current_setting('renote.bot_connection_id',true))
        AND c.supabase_subject::text=(SELECT current_setting('renote.bot_subject',true))
        AND c.revoked_at IS NULL AND c.expires_at>statement_timestamp()
        AND 'context:read'=ANY(c.scopes))))
  AND EXISTS (SELECT FROM public.documents d JOIN public.users u ON u.id=d.user_id
    WHERE d.id=document_id AND u.supabase_id::text=(SELECT current_setting('renote.bot_subject',true))
      AND NOT d.protection_enabled AND d.closed_at IS NULL)
);

-- Only the trigger can write markers. Never expose another connection's request.
CREATE OR REPLACE FUNCTION public.track_context_draft_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
  IF NEW.operation<>'create_document_draft' OR NEW.state<>'completed' OR NEW.result_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.owner_review='accepted' THEN
    DELETE FROM public.context_unaccepted_drafts
      WHERE document_id=NEW.result_id AND generated_version=NEW.result_version
        AND EXISTS (SELECT FROM public.documents d WHERE d.id=NEW.result_id AND d.user_id=NEW.user_id);
  ELSE
    INSERT INTO public.context_unaccepted_drafts(document_id,generated_version)
      SELECT d.id,NEW.result_version FROM public.documents d
      WHERE d.id=NEW.result_id AND d.user_id=NEW.user_id
        AND NEW.result_version=d.xmin::text||':'||to_char(d.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z'
      ON CONFLICT (document_id) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.track_context_draft_version() FROM PUBLIC;
DO $grants$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
    'renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.context_unaccepted_drafts FROM %I',r);
      EXECUTE format('REVOKE ALL (document_id,generated_version) ON public.context_unaccepted_drafts FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.track_context_draft_version() FROM %I',r);
      IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
        EXECUTE format('GRANT SELECT ON public.context_unaccepted_drafts TO %I',r);
      END IF;
    END IF;
  END LOOP;
END $grants$;
CREATE OR REPLACE TRIGGER context_draft_version AFTER INSERT OR UPDATE OF state,result_id,owner_review
  ON public.bot_requests FOR EACH ROW EXECUTE FUNCTION public.track_context_draft_version();

-- Only retained completions can be reconstructed. Never infer authorship from content.
INSERT INTO public.context_unaccepted_drafts(document_id,generated_version)
  SELECT d.id,r.result_version FROM public.bot_requests r
  JOIN public.documents d ON d.id=r.result_id AND d.user_id=r.user_id
  WHERE r.operation='create_document_draft' AND r.state='completed' AND r.owner_review IS DISTINCT FROM 'accepted'
    AND r.result_version=d.xmin::text||':'||to_char(d.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US')||'Z'
  ON CONFLICT (document_id) DO NOTHING;
COMMIT;
