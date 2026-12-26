-- Apply after calendar memos, document sheets and Bot requests, before the API.
BEGIN;
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS protection_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS excerpt_ciphertext text,
  ADD COLUMN IF NOT EXISTS protection_key_version smallint,
  ADD COLUMN IF NOT EXISTS protected_at timestamptz;
ALTER TABLE public.memos
  ADD COLUMN IF NOT EXISTS protection_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS protection_label text,
  ADD COLUMN IF NOT EXISTS memo_text_ciphertext text,
  ADD COLUMN IF NOT EXISTS protection_key_version smallint,
  ADD COLUMN IF NOT EXISTS protected_at timestamptz;

-- Record only whether protection removed a nonempty delegation snapshot.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS source_memo_text_redacted boolean NOT NULL DEFAULT false;

DO $migration$
DECLARE r text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.documents'::regclass AND conname='documents_protection_check') THEN
    ALTER TABLE public.documents ADD CONSTRAINT documents_protection_check CHECK (
      (NOT protection_enabled AND excerpt_ciphertext IS NULL AND protection_key_version IS NULL AND protected_at IS NULL)
      OR (protection_enabled AND excerpt='' AND coalesce(excerpt_ciphertext,'')<>'' AND protection_key_version IS NOT NULL
        AND protected_at IS NOT NULL AND content_format='page' AND publication_status='draft'));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.memos'::regclass AND conname='memos_protection_check') THEN
    ALTER TABLE public.memos ADD CONSTRAINT memos_protection_check CHECK (
      (NOT protection_enabled AND memo_text_ciphertext IS NULL AND protection_label IS NULL AND protection_key_version IS NULL AND protected_at IS NULL)
      OR (protection_enabled AND memo_text='' AND ai_suggestion='{}'::jsonb AND coalesce(memo_text_ciphertext,'')<>''
        AND protection_key_version IS NOT NULL AND protected_at IS NOT NULL
        AND char_length(btrim(coalesce(protection_label,''))) BETWEEN 1 AND 60
        AND calendar_list_id IS NULL AND calendar_event_id IS NULL));
  END IF;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT UPDATE(source_memo_text_redacted) ON public.tasks TO %I',r);
      EXECUTE format('GRANT UPDATE(protection_enabled,excerpt_ciphertext,protection_key_version,protected_at) ON public.documents TO %I',r);
      EXECUTE format('GRANT UPDATE(protection_enabled,protection_label,memo_text_ciphertext,protection_key_version,protected_at) ON public.memos TO %I',r);
    END IF;
  END LOOP;
END $migration$;

-- Workers may only transition pending requests. Keep those policies unchanged.
-- Only this owner-run trigger may erase snapshots across all request states.
CREATE OR REPLACE FUNCTION public.clear_protected_content_copies() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_RELID='public.documents'::regclass THEN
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
DROP TRIGGER IF EXISTS clear_protected_document ON public.documents;
CREATE TRIGGER clear_protected_document AFTER UPDATE OF protection_enabled ON public.documents
  FOR EACH ROW WHEN (NEW.protection_enabled AND NOT OLD.protection_enabled)
  EXECUTE FUNCTION public.clear_protected_content_copies();
DROP TRIGGER IF EXISTS clear_protected_memo ON public.memos;
CREATE TRIGGER clear_protected_memo AFTER UPDATE OF protection_enabled ON public.memos
  FOR EACH ROW WHEN (NEW.protection_enabled AND NOT OLD.protection_enabled)
  EXECUTE FUNCTION public.clear_protected_content_copies();
COMMIT;
