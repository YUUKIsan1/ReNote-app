-- Apply last, before enabling MCP_CONTEXT_PACK_ENABLED. No existing grant is upgraded.
-- Rebuilding the two CHECKs takes short exclusive locks. Use a quiet window.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
ALTER TABLE public.bot_connections DROP CONSTRAINT IF EXISTS bot_connections_scopes_check;
ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_scopes_check CHECK (
  cardinality(scopes) BETWEEN 1 AND 9 AND array_position(scopes,NULL) IS NULL
  AND scopes <@ ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read',
    'documents:read','bot_requests:create','documents:append','context:read']::text[]);

-- Store explicit selections separately from older inferred IDs. Never import IDs from text.
-- Apply before rolling out the request composer, including when context packs are off.
ALTER TABLE public.bot_requests ADD COLUMN IF NOT EXISTS reference_document_ids bigint[] NOT NULL DEFAULT '{}';
ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_context_documents_check;
ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_context_documents_check CHECK (
  cardinality(reference_document_ids) <= 12 AND array_position(reference_document_ids,NULL) IS NULL
  AND (requester_connection_id IS NULL OR cardinality(reference_document_ids)=0));
DROP POLICY IF EXISTS context_attachments_guard ON public.bot_requests;
CREATE POLICY context_attachments_guard ON public.bot_requests AS RESTRICTIVE FOR INSERT
  WITH CHECK (cardinality(reference_document_ids)=0 OR current_setting('renote.bot_request_actor',true)='browser');
DO $grants$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(reference_document_ids) ON public.bot_requests TO %I',r);
    END IF;
  END LOOP;
END $grants$;

-- Permit only the settings lookup. The metrics/feedback functions still require documents:read.
ALTER POLICY style_read_guard ON public.bot_style_settings USING (
  current_setting('renote.bot_request_actor',true)='browser'
  OR (current_setting('renote.bot_request_actor',true)='bot' AND EXISTS (
    SELECT 1 FROM public.bot_connections c WHERE c.id::text=current_setting('renote.bot_connection_id',true)
      AND c.user_id=bot_style_settings.user_id AND c.supabase_subject::text=current_setting('renote.bot_subject',true)
      AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
      AND c.scopes && ARRAY['documents:read','context:read']::text[]))
);
COMMIT;
