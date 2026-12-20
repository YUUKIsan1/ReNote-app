-- Production SQL phase 1 for product_events lifecycle functions (telemetry track).
-- Render is suspended, so apply this manually in the Supabase SQL editor BEFORE
-- deploying the Worker that calls these functions. Idempotent: safe to re-run.
-- This file deliberately does NOT revoke the writer's UPDATE(user_id,
-- anonymous_id) column grant: the currently-deployed Worker still anonymizes
-- events through that column UPDATE during withdrawal, and revoking it now
-- would roll back the whole withdrawal transaction. Apply
-- product-events-column-update-revoke-production.sql only after the new Worker
-- is deployed and withdrawal has been observed working.

BEGIN;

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

  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.delete_product_events_for_user(bigint) TO renote_prod_workers_writer;
    GRANT EXECUTE ON FUNCTION public.prune_product_events(timestamptz) TO renote_prod_workers_writer;
  END IF;
END $$;

-- Verification: functions must exist, writer must have EXECUTE, and no API
-- role may keep EXECUTE (anon/authenticated can reach public functions via
-- PostgREST RPC).
DO $$
DECLARE
  api_role TEXT;
BEGIN
  IF to_regprocedure('public.delete_product_events_for_user(bigint)') IS NULL THEN
    RAISE EXCEPTION 'public.delete_product_events_for_user(bigint) is missing';
  END IF;
  IF to_regprocedure('public.prune_product_events(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'public.prune_product_events(timestamptz) is missing';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT has_function_privilege('renote_prod_workers_writer', 'public.delete_product_events_for_user(bigint)', 'EXECUTE') THEN
      RAISE EXCEPTION 'worker writer is missing EXECUTE on delete_product_events_for_user';
    END IF;
    IF NOT has_function_privilege('renote_prod_workers_writer', 'public.prune_product_events(timestamptz)', 'EXECUTE') THEN
      RAISE EXCEPTION 'worker writer is missing EXECUTE on prune_product_events';
    END IF;
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      IF has_function_privilege(api_role, 'public.delete_product_events_for_user(bigint)', 'EXECUTE')
         OR has_function_privilege(api_role, 'public.prune_product_events(timestamptz)', 'EXECUTE') THEN
        RAISE EXCEPTION 'API role % unexpectedly keeps EXECUTE on product_events lifecycle functions', api_role;
      END IF;
    END IF;
  END LOOP;
END $$;

COMMIT;
