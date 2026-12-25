-- Apply before deploying the Workers that read channels.visibility.
-- Existing channels stay invite-only. Safe to run again.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'invite_only';

DO $migration$
DECLARE r text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.channels'::regclass AND conname='channels_visibility_check') THEN
    ALTER TABLE public.channels ADD CONSTRAINT channels_visibility_check CHECK (visibility IN ('invite_only', 'open'));
  END IF;
  -- Readers already hold table-level SELECT; writers hold column-level grants.
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(visibility), UPDATE(visibility) ON public.channels TO %I',r);
    END IF;
  END LOOP;
END $migration$;
COMMIT;
