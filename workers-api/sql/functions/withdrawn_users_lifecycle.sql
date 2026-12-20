-- Lifecycle functions for the withdrawn_users tombstone table. The writer
-- role stays append-only (SELECT + INSERT): the rejoin path clears the
-- stored email through this SECURITY DEFINER function instead of holding
-- UPDATE on the table, matching the product_events lifecycle pattern.
-- Idempotent: safe to re-run. RLS and API-role revokes live in the
-- bootstrap SQL (create-withdrawn-users-production.sql /
-- product-events-staging-bootstrap.sql); this file only defines the
-- function and its EXECUTE grants.

CREATE OR REPLACE FUNCTION public.release_withdrawn_email(p_email text)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
  WITH released AS (
    UPDATE public.withdrawn_users
    SET email = NULL
    WHERE lower(email) = lower(p_email)
    RETURNING 1
  )
  SELECT count(*)::bigint FROM released;
$func$;

REVOKE EXECUTE ON FUNCTION public.release_withdrawn_email(text) FROM PUBLIC;

DO $$
DECLARE
  writer_role TEXT;
  api_role TEXT;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.release_withdrawn_email(text) FROM %I', api_role);
    END IF;
  END LOOP;

  FOREACH writer_role IN ARRAY ARRAY['renote_workers_writer', 'renote_prod_workers_writer'] LOOP
    IF to_regrole(writer_role) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.release_withdrawn_email(text) TO %I', writer_role);
    END IF;
  END LOOP;
END $$;
