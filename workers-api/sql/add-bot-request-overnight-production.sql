-- Overnight Bot requests (request_mode='overnight', shown as 朝までに). Owner applies
-- STG -> production, then verify-bot-request-overnight-production.sql. Apply after
-- add-bot-request-conversations-production.sql. Reapplying is safe.
-- LOCK: rebuilding the two CHECKs and the pending index takes a short ACCESS EXCLUSIVE lock on
-- public.bot_requests (DROP/CREATE in this one transaction; lock_timeout 2s). Run in a quiet window.
-- This file does not turn BOT_REQUEST_OVERNIGHT_ENABLED on. Without it the Worker refuses overnight
-- requests instead of saving them as standard. There is no down script once an overnight row exists.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
DO $overnight$
DECLARE r text;
BEGIN
  IF to_regclass('public.bot_requests') IS NULL OR (SELECT count(*) FROM pg_attribute
      WHERE attrelid='public.bot_requests'::regclass AND NOT attisdropped
        AND attname IN ('request_mode','due_at','conversation_id','reply_to_request_id'))<>4
    OR to_regprocedure('public.guard_bot_request_conversation()') IS NULL THEN
    RAISE EXCEPTION 'Apply create-bot-requests and add-bot-request-conversations SQL first';
  END IF;
  LOCK TABLE public.bot_requests IN ACCESS EXCLUSIVE MODE;

  -- 1. Overnight rows carry a server-chosen due_at (next 07:00 JST) inside the request lifetime.
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_timing_check;
  ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_timing_check CHECK (
    (request_mode IN ('standard','immediate') AND due_at IS NULL)
    OR (request_mode='deadline' AND due_at IS NOT NULL AND due_at>created_at AND due_at<=expires_at)
    OR (request_mode='overnight' AND due_at IS NOT NULL AND due_at>created_at AND due_at<=expires_at)
  );
  -- 2. A completed overnight request may be redone with an overnight reply ().
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_reply_mode_check;
  ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_reply_mode_check CHECK (
    reply_to_request_id IS NULL OR request_mode IN ('deadline','immediate','overnight')
  );

  -- 3. One pending standard/immediate/deadline request per connection; overnight is not counted.
  DROP INDEX IF EXISTS public.bot_requests_pending_connection_idx;
  CREATE UNIQUE INDEX bot_requests_pending_connection_idx ON public.bot_requests(connection_id)
    WHERE state='pending' AND request_mode<>'overnight';
  CREATE INDEX IF NOT EXISTS bot_requests_overnight_queue_idx ON public.bot_requests(connection_id,created_at)
    WHERE state='pending' AND request_mode='overnight';
END $overnight$;

-- 4. At most 10 pending overnight requests per connection, also for writes outside the Worker.
-- SECURITY INVOKER: overnight rows are browser-only (guard_bot_request_conversation), and the
-- browser actor can read all of the owner's requests, which share the connection's owner.
CREATE OR REPLACE FUNCTION public.guard_bot_request_overnight_queue() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $function$
BEGIN
  IF NEW.request_mode='overnight' AND NEW.state='pending' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('renote-bot-overnight:'||NEW.connection_id::text,0));
    IF (SELECT count(*) FROM public.bot_requests r WHERE r.connection_id=NEW.connection_id
        AND r.state='pending' AND r.request_mode='overnight')>=10 THEN
      RAISE EXCEPTION 'overnight queue is full' USING ERRCODE='check_violation',
        CONSTRAINT='bot_requests_overnight_queue_limit';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_bot_request_overnight_queue() FROM PUBLIC;
DROP TRIGGER IF EXISTS bot_requests_overnight_queue_guard ON public.bot_requests;
CREATE TRIGGER bot_requests_overnight_queue_guard BEFORE INSERT ON public.bot_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_bot_request_overnight_queue();
DO $grants$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_bot_request_overnight_queue() FROM %I',r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.guard_bot_request_overnight_queue() TO %I',r);
    END IF;
  END LOOP;
END $grants$;
COMMIT;
