-- Owner applies after the follow-up set is ready; never from Release.
-- BOT_REQUEST_CONVERSATIONS_ENABLED stays off until this SQL and client checks pass.
BEGIN;
ALTER TABLE public.bot_requests
  ADD COLUMN IF NOT EXISTS request_mode text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS due_at timestamptz,
  ADD COLUMN IF NOT EXISTS conversation_id uuid,
  ADD COLUMN IF NOT EXISTS reply_to_request_id uuid;
-- may already allow overnight rows; reapplying this file keeps that wider set.
DO $modes$
DECLARE keep_overnight boolean;
BEGIN
  keep_overnight := EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.bot_requests'::regclass
    AND conname='bot_requests_timing_check' AND position('overnight' IN pg_get_constraintdef(oid))>0);
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_timing_check;
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_reply_mode_check;
  IF keep_overnight THEN
    ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_timing_check CHECK (
      (request_mode IN ('standard','immediate') AND due_at IS NULL)
      OR (request_mode='deadline' AND due_at IS NOT NULL AND due_at>created_at AND due_at<=expires_at)
      OR (request_mode='overnight' AND due_at IS NOT NULL AND due_at>created_at AND due_at<=expires_at)
    );
    ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_reply_mode_check CHECK (
      reply_to_request_id IS NULL OR request_mode IN ('deadline','immediate','overnight')
    );
  ELSE
    ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_timing_check CHECK (
      (request_mode IN ('standard','immediate') AND due_at IS NULL)
      OR (request_mode='deadline' AND due_at IS NOT NULL AND due_at>created_at AND due_at<=expires_at)
    );
    ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_reply_mode_check CHECK (
      reply_to_request_id IS NULL OR request_mode IN ('deadline','immediate')
    );
  END IF;
END $modes$;
CREATE INDEX IF NOT EXISTS bot_requests_conversation_idx
  ON public.bot_requests(user_id,(coalesce(conversation_id,id)),created_at,id);

CREATE OR REPLACE FUNCTION public.guard_bot_request_conversation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $function$
DECLARE parent public.bot_requests%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.request_mode,NEW.due_at,NEW.conversation_id,NEW.reply_to_request_id)
       IS DISTINCT FROM ROW(OLD.request_mode,OLD.due_at,OLD.conversation_id,OLD.reply_to_request_id) THEN
      RAISE EXCEPTION 'request conversation is immutable' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.request_mode<>'standard' AND current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'browser' THEN
    RAISE EXCEPTION 'request mode is unavailable' USING ERRCODE='42501';
  END IF;
  IF NEW.reply_to_request_id IS NULL THEN
    IF NEW.conversation_id IS NOT NULL AND NEW.conversation_id<>NEW.id THEN
      RAISE EXCEPTION 'invalid request conversation' USING ERRCODE='42501';
    END IF;
    NEW.conversation_id:=NEW.id;
  ELSE
    SELECT * INTO parent FROM public.bot_requests r WHERE r.id=NEW.reply_to_request_id
      AND r.user_id=NEW.user_id AND r.supabase_subject=NEW.supabase_subject
      AND r.connection_id=NEW.connection_id AND r.source_kind=NEW.source_kind
      AND r.source_task_id IS NOT DISTINCT FROM NEW.source_task_id
      AND r.source_document_id IS NOT DISTINCT FROM NEW.source_document_id
      AND r.project_id IS NOT DISTINCT FROM NEW.project_id
      AND r.operation=NEW.operation AND r.state='completed';
    IF NOT FOUND OR NEW.conversation_id IS DISTINCT FROM coalesce(parent.conversation_id,parent.id) THEN
      RAISE EXCEPTION 'request reply unavailable' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_bot_request_conversation() FROM PUBLIC;
DROP TRIGGER IF EXISTS bot_requests_conversation_guard ON public.bot_requests;
CREATE TRIGGER bot_requests_conversation_guard BEFORE INSERT OR UPDATE ON public.bot_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_bot_request_conversation();
DO $grants$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_bot_request_conversation() FROM %I',r);
      EXECUTE format('REVOKE ALL(request_mode,due_at,conversation_id,reply_to_request_id) ON public.bot_requests FROM %I',r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(request_mode,due_at,conversation_id,reply_to_request_id) ON public.bot_requests TO %I',r);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.guard_bot_request_conversation() TO %I',r);
    END IF;
  END LOOP;
END $grants$;
COMMIT;
