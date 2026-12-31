-- After add-context-index-production.sql. Positions refer to immutable versions.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';

CREATE TABLE IF NOT EXISTS public.bot_draft_checks (
  request_id uuid PRIMARY KEY, subject uuid NOT NULL, connection_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('collecting','pending','done','failed','discarded')),
  receipts jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(receipts)='array' AND jsonb_array_length(receipts)<=48),
  items jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(items)='object' AND
    items - ARRAY['required','forbidden','date','heading','list','length','preserve','style','sources'] = '{}'::jsonb
    AND NOT jsonb_path_exists(items,'$.* ? (@ != "ok" && @ != "attention" && @ != "unchecked")')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(), lease uuid
);
-- NULL denotes a legacy request. Never infer body consent from a non-NULL snapshot.
ALTER TABLE public.bot_requests ADD COLUMN IF NOT EXISTS source_attachment text
  CHECK(source_attachment IN ('none','title','body'));
ALTER TABLE public.bot_draft_checks ADD COLUMN IF NOT EXISTS recorded_count bigint NOT NULL DEFAULT 0
  CHECK(recorded_count>=0);

-- Count delivery attempts independently of the optional check table. Even an
-- ON CONFLICT DO NOTHING on a previously delivered ID passes the BEFORE trigger.
CREATE TABLE IF NOT EXISTS public.bot_draft_deliveries (
  request_id uuid PRIMARY KEY, delivered_count bigint NOT NULL DEFAULT 0 CHECK(delivered_count>=0)
);
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.bot_draft_checks'::regclass
      AND conname='bot_draft_checks_request_id_fkey') THEN
    ALTER TABLE public.bot_draft_checks ADD CONSTRAINT bot_draft_checks_request_id_fkey
      FOREIGN KEY (request_id) REFERENCES public.bot_requests(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.bot_draft_deliveries'::regclass
      AND conname='bot_draft_deliveries_request_id_fkey') THEN
    ALTER TABLE public.bot_draft_deliveries ADD CONSTRAINT bot_draft_deliveries_request_id_fkey
      FOREIGN KEY (request_id) REFERENCES public.bot_requests(id) ON DELETE CASCADE;
  END IF;
END $fk$;

-- Only new requests have a provable starting point. Never backfill a zero.
CREATE OR REPLACE FUNCTION public.count_draft_deliveries() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='bot_requests' THEN
    IF NEW.operation='create_document_draft' AND NEW.source_attachment IS NOT NULL THEN
      INSERT INTO public.bot_draft_deliveries(request_id) VALUES(NEW.id);
    END IF;
  ELSIF current_setting('renote.bot_request_actor',true)='bot' THEN
    UPDATE public.bot_draft_deliveries SET delivered_count=delivered_count+1 WHERE request_id=NEW.request_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.count_draft_deliveries() FROM PUBLIC;
CREATE OR REPLACE TRIGGER draft_delivery_start AFTER INSERT ON public.bot_requests
  FOR EACH ROW EXECUTE FUNCTION public.count_draft_deliveries();
CREATE OR REPLACE TRIGGER draft_delivery_count BEFORE INSERT ON public.context_request_sources
  FOR EACH ROW EXECUTE FUNCTION public.count_draft_deliveries();

ALTER TABLE public.bot_draft_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bot_draft_deliveries FROM PUBLIC;
DROP POLICY IF EXISTS renote_workers_reader_select ON public.bot_draft_deliveries;
DROP POLICY IF EXISTS renote_workers_writer_all ON public.bot_draft_deliveries;
DROP POLICY IF EXISTS delivery_reader ON public.bot_draft_deliveries;
DROP POLICY IF EXISTS delivery_boundary ON public.bot_draft_deliveries;
CREATE POLICY delivery_boundary ON public.bot_draft_deliveries AS RESTRICTIVE
  USING (EXISTS(SELECT FROM public.bot_requests r WHERE r.id=request_id
    AND r.supabase_subject::text=(SELECT current_setting('renote.bot_subject',true))
    AND ((SELECT current_setting('renote.bot_request_actor',true))='browser'
      OR r.connection_id::text=(SELECT current_setting('renote.bot_connection_id',true)))))
  WITH CHECK (false);
CREATE INDEX IF NOT EXISTS draft_checks_due ON public.bot_draft_checks(next_at,request_id) WHERE state='pending';
ALTER TABLE public.bot_draft_checks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS renote_workers_reader_select ON public.bot_draft_checks;
DROP POLICY IF EXISTS renote_workers_writer_all ON public.bot_draft_checks;
DROP POLICY IF EXISTS draft_writer ON public.bot_draft_checks;
DROP POLICY IF EXISTS draft_boundary ON public.bot_draft_checks;
-- Keep the guard even if the standard permissive writer policy is reinstalled.
CREATE POLICY draft_boundary ON public.bot_draft_checks AS RESTRICTIVE
  USING ((SELECT current_setting('renote.draft_check_worker',true))='on' OR (
    subject::text=(SELECT current_setting('renote.bot_subject',true))
    AND ((SELECT current_setting('renote.bot_request_actor',true))='browser'
      OR ((SELECT current_setting('renote.bot_request_actor',true))='bot' AND
          connection_id::text=(SELECT current_setting('renote.bot_connection_id',true))))))
  WITH CHECK ((SELECT current_setting('renote.draft_check_worker',true))='on' OR (
    (SELECT current_setting('renote.bot_request_actor',true))='bot'
    AND subject::text=(SELECT current_setting('renote.bot_subject',true))
    AND connection_id::text=(SELECT current_setting('renote.bot_connection_id',true))
    AND state IN ('collecting','pending') AND items='{}' AND attempts=0 AND lease IS NULL
    AND EXISTS (SELECT FROM public.bot_requests r WHERE r.id=request_id
      AND r.supabase_subject=subject AND r.connection_id=bot_draft_checks.connection_id
      AND r.operation='create_document_draft' AND ((r.state='pending' AND bot_draft_checks.state='collecting')
        OR (r.state='completed' AND bot_draft_checks.state='pending')))));
DO $grants$
DECLARE r text; cols text;
BEGIN
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
    WHERE attrelid='public.bot_draft_checks'::regclass AND attnum>0 AND NOT attisdropped;
  REVOKE ALL ON public.bot_draft_checks FROM PUBLIC;
  EXECUTE format('REVOKE ALL (%s) ON public.bot_draft_checks FROM PUBLIC',cols);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.count_draft_deliveries() FROM %I',r);
      EXECUTE format('REVOKE ALL ON public.bot_draft_deliveries FROM %I',r);
      EXECUTE format('REVOKE ALL (request_id,delivered_count) ON public.bot_draft_deliveries FROM %I',r);
      EXECUTE format('REVOKE ALL ON public.bot_draft_checks FROM %I',r);
      EXECUTE format('REVOKE ALL (%s) ON public.bot_draft_checks FROM %I',cols,r);
      IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
        EXECUTE format('GRANT INSERT(source_attachment) ON public.bot_requests TO %I',r);
        EXECUTE format('GRANT SELECT ON public.bot_draft_deliveries TO %I',r);
        EXECUTE format('CREATE POLICY %I ON public.bot_draft_deliveries FOR SELECT TO %I USING (true)',
          CASE WHEN r='renote_prod_workers_writer' THEN 'renote_workers_writer_all' ELSE 'delivery_reader' END,r);
        EXECUTE format('GRANT SELECT, INSERT(request_id,subject,connection_id,state,receipts,recorded_count),
          UPDATE(state,receipts,items,attempts,next_at,lease,recorded_count) ON public.bot_draft_checks TO %I',r);
        EXECUTE format('CREATE POLICY %I ON public.bot_draft_checks TO %I USING (true) WITH CHECK (true)',
          CASE WHEN r='renote_prod_workers_writer' THEN 'renote_workers_writer_all' ELSE 'draft_writer' END,r);
      END IF;
    END IF;
  END LOOP;
END $grants$;
COMMIT;
