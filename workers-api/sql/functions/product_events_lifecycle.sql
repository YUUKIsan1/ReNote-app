-- product_events stays append-only for the workers writer role: scoped deletes
-- (account withdrawal, 90-day retention) go through these SECURITY DEFINER
-- functions instead of a table-level DELETE grant.
-- This file is the canonical end-state DDL. It is executed by migration
-- 20261006130000_product_events_lifecycle_functions and re-applied by
-- `bin/rails db:load_functions` after every schema load, because schema.rb
-- cannot represent functions. Keep the function bodies in sync with
-- workers-api/sql/product-events-lifecycle-production.sql (the same DDL minus
-- the column-UPDATE revoke, which prod applies in a separate phase-2 file
-- after the new Worker deploys).
-- EXECUTE goes to whichever workers writer role exists on this database:
-- staging/non-prod envs use renote_workers_writer, production uses
-- renote_prod_workers_writer. The withdrawal path
-- (delete_product_events_for_user) and the retention cron
-- (prune_product_events) fail with 42501 without it.

CREATE OR REPLACE FUNCTION public.delete_product_events_for_user(p_user_id bigint)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
  WITH deleted AS (
    DELETE FROM public.product_events WHERE user_id = p_user_id RETURNING 1
  )
  SELECT count(*)::bigint FROM deleted;
$func$;

CREATE OR REPLACE FUNCTION public.prune_product_events(p_cutoff timestamptz)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
  WITH deleted AS (
    DELETE FROM public.product_events WHERE occurred_at < p_cutoff RETURNING 1
  )
  SELECT count(*)::bigint FROM deleted;
$func$;

REVOKE EXECUTE ON FUNCTION public.delete_product_events_for_user(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.prune_product_events(timestamptz) FROM PUBLIC;

DO $$
DECLARE
  api_role TEXT;
  writer_role TEXT;
BEGIN
  -- Supabase default privileges grant EXECUTE on new public-schema functions
  -- to the API roles, so PUBLIC alone is not enough — revoke each role that
  -- exists on this database.
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.delete_product_events_for_user(bigint) FROM %I', api_role);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.prune_product_events(timestamptz) FROM %I', api_role);
    END IF;
  END LOOP;

  FOREACH writer_role IN ARRAY ARRAY['renote_workers_writer', 'renote_prod_workers_writer'] LOOP
    IF to_regrole(writer_role) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.delete_product_events_for_user(bigint) TO %I', writer_role);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.prune_product_events(timestamptz) TO %I', writer_role);
      -- The withdrawal path deletes event rows through the function, so the
      -- column-level anonymize grant is no longer needed.
      EXECUTE format('REVOKE UPDATE (user_id, anonymous_id) ON TABLE public.product_events FROM %I', writer_role);
    END IF;
  END LOOP;
END $$;
