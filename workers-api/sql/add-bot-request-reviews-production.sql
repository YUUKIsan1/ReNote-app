-- Home morning inbox: the owner's one-time review (accepted / redo) of a completed Bot request.
-- Owner applies STG -> production, then verify-bot-request-reviews-production.sql. Apply after
-- create-bot-requests, add-muse-mcp and add-bot-request-conversations (and if present).
-- Reapplying is safe. If create-bot-requests-production.sql is reapplied alone it rebuilds every
-- bot_requests policy; reapply this file afterwards to restore the review branch.
-- LOCK: adds nullable columns, CHECKs (NOT VALID then VALIDATE), an index and a trigger on
-- public.bot_requests under a short ACCESS EXCLUSIVE lock (lock_timeout 2s). Run in a quiet window.
-- This file does not turn BOT_INBOX_ENABLED on. Rows and notes are deleted with the request by
-- prune_bot_requests (no separate retention).
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
DO $reviews$
DECLARE r text; p record; branch_using text; branch_check text;
BEGIN
  IF to_regclass('public.bot_requests') IS NULL OR (SELECT count(*) FROM pg_attribute
      WHERE attrelid='public.bot_requests'::regclass AND NOT attisdropped
        AND attname IN ('request_mode','due_at','conversation_id','reply_to_request_id'))<>4 THEN
    RAISE EXCEPTION 'Apply create-bot-requests and add-bot-request-conversations SQL first';
  END IF;
  LOCK TABLE public.bot_requests IN ACCESS EXCLUSIVE MODE;
  ALTER TABLE public.bot_requests
    ADD COLUMN IF NOT EXISTS owner_review text,
    ADD COLUMN IF NOT EXISTS owner_reviewed_at timestamptz,
    ADD COLUMN IF NOT EXISTS owner_review_note text,
    ADD COLUMN IF NOT EXISTS owner_review_operation_id uuid;
  ALTER TABLE public.bot_requests DROP CONSTRAINT IF EXISTS bot_requests_owner_review_check;
  ALTER TABLE public.bot_requests ADD CONSTRAINT bot_requests_owner_review_check CHECK (
    (owner_review IS NULL AND owner_reviewed_at IS NULL AND owner_review_note IS NULL AND owner_review_operation_id IS NULL)
    OR (state='completed' AND owner_review IN ('accepted','redo') AND owner_reviewed_at IS NOT NULL
      AND owner_review_operation_id IS NOT NULL AND owner_reviewed_at>=completed_at
      AND ((owner_review='accepted' AND owner_review_note IS NULL)
        OR (owner_review='redo' AND owner_review_note IS NOT NULL AND char_length(owner_review_note) BETWEEN 1 AND 500
          AND octet_length(owner_review_note)<=2048)))
  );
  CREATE INDEX IF NOT EXISTS bot_requests_owner_inbox_idx ON public.bot_requests(user_id, completed_at DESC)
    WHERE state='completed' AND owner_review IS NULL;

  -- Column grants: writers may set only the four review columns (row/actor limits below).
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL(owner_review,owner_reviewed_at,owner_review_note,owner_review_operation_id) ON public.bot_requests FROM %I',r);
    END IF;
  END LOOP;
  -- The restrictive transition and browser policies only admit pending rows. Add one owner-browser
  -- branch for a completed, still-unreviewed row; the trigger below pins every other column.
  branch_using := $b$(state='completed' AND owner_review IS NULL
      AND current_setting('renote.bot_request_actor',true)='browser'
      AND supabase_subject::text=current_setting('renote.bot_subject',true))$b$;
  branch_check := $b$(state='completed' AND owner_review IS NOT NULL
      AND current_setting('renote.bot_request_actor',true)='browser'
      AND supabase_subject::text=current_setting('renote.bot_subject',true))$b$;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT UPDATE(owner_review,owner_reviewed_at,owner_review_note,owner_review_operation_id) ON public.bot_requests TO %I',r);
    -- Permissive UPDATE for a completed row (the existing one only admits pending rows).
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_requests',r||'_requests_review');
    EXECUTE format($p$CREATE POLICY %I ON public.bot_requests AS PERMISSIVE FOR UPDATE TO %I
      USING (state='completed' AND owner_review IS NULL) WITH CHECK (state='completed' AND owner_review IS NOT NULL)$p$,
      r||'_requests_review',r);
    SELECT qual, with_check INTO p FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
      AND policyname=r||'_requests_transition' AND permissive='RESTRICTIVE';
    IF NOT FOUND THEN RAISE EXCEPTION 'Bot request transition policy is missing'; END IF;
    IF position('owner_review' IN p.qual)=0 THEN
      EXECUTE format('ALTER POLICY %I ON public.bot_requests USING ((%s) OR %s) WITH CHECK ((%s) OR %s)',
        r||'_requests_transition', p.qual, branch_using, p.with_check, branch_check);
    END IF;
    -- The restrictive browser policy only lets a browser write pending/cancelled/expired rows.
    SELECT with_check INTO p FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
      AND policyname=r||'_requests_browser' AND permissive='RESTRICTIVE';
    IF NOT FOUND THEN RAISE EXCEPTION 'Bot request browser policy is missing'; END IF;
    IF position('owner_review' IN p.with_check)=0 THEN
      EXECUTE format('ALTER POLICY %I ON public.bot_requests WITH CHECK ((%s) OR (%s AND EXISTS(SELECT 1 FROM public.users u
        WHERE u.id=bot_requests.user_id AND u.supabase_id=bot_requests.supabase_subject)))',
        r||'_requests_browser', p.with_check, branch_check);
    END IF;
  END LOOP;
END $reviews$;

CREATE OR REPLACE FUNCTION public.guard_bot_request_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $function$
BEGIN
  IF ROW(NEW.owner_review,NEW.owner_reviewed_at,NEW.owner_review_note,NEW.owner_review_operation_id)
     IS NOT DISTINCT FROM ROW(OLD.owner_review,OLD.owner_reviewed_at,OLD.owner_review_note,OLD.owner_review_operation_id) THEN
    RETURN NEW;
  END IF;
  -- One NULL -> value review by the owner's browser session, on a completed row, nothing else changed.
  IF OLD.state<>'completed' OR OLD.owner_review IS NOT NULL OR NEW.owner_review IS NULL
     OR current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'browser'
     OR OLD.supabase_subject::text IS DISTINCT FROM current_setting('renote.bot_subject',true)
     OR (to_jsonb(NEW)-ARRAY['owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id']) THEN
    RAISE EXCEPTION 'request review is not allowed' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_bot_request_review() FROM PUBLIC;
DROP TRIGGER IF EXISTS bot_requests_review_guard ON public.bot_requests;
CREATE TRIGGER bot_requests_review_guard BEFORE UPDATE ON public.bot_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_bot_request_review();
DO $grants$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_bot_request_review() FROM %I',r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.guard_bot_request_review() TO %I',r);
    END IF;
  END LOOP;
END $grants$;
COMMIT;
