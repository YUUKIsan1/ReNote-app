-- owner applies to an EXISTING bot_connections table before the new Worker.
-- Additive/idempotent; legacy display values remain NULL. No backfill or RLS changes.
BEGIN;
ALTER TABLE public.bot_connections
  ADD COLUMN IF NOT EXISTS client_name text,
  ADD COLUMN IF NOT EXISTS redirect_host text;
DO $display$
DECLARE r text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.bot_connections'::regclass
      AND conname='bot_connections_client_name_check') THEN
    ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_client_name_check CHECK
      (client_name IS NULL OR (char_length(client_name) BETWEEN 1 AND 64 AND client_name !~ '[[:cntrl:]]'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.bot_connections'::regclass
      AND conname='bot_connections_redirect_host_check') THEN
    ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_redirect_host_check CHECK
      (redirect_host IS NULL OR (char_length(redirect_host) BETWEEN 1 AND 253
        AND translate(redirect_host,'[]','') ~ '^[a-z0-9.:-]+$'));
  END IF;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(client_name,redirect_host) ON public.bot_connections TO %I',r);
    END IF;
  END LOOP;
END $display$;
COMMIT;
