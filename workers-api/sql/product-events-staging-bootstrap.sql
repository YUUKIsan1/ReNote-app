-- Staging/non-production bootstrap for the product_events lifecycle (
-- telemetry track). The staging Worker calls delete_product_events_for_user on
-- withdrawal and prune_product_events from the retention cron, and the
-- withdrawal path also writes the withdrawn_users tombstone — all of which
-- fail (42P01/42501) until this file is applied. Render is suspended and Rails
-- migrations do not run on the staging Supabase project either, so apply this
-- manually in the SQL editor BEFORE deploying the staging Worker.
-- Idempotent: safe to re-run.
-- End state mirrors production phase 1 (table + append-only writer +
-- transitional column UPDATE + lifecycle functions with EXECUTE for
-- renote_workers_writer). After the staging Worker deploys and a withdrawal
-- has been observed, the transitional grant can be removed with:
--   REVOKE UPDATE (user_id, anonymous_id) ON TABLE public.product_events
--     FROM renote_workers_writer;
-- (same statement as product-events-column-update-revoke-production.sql, just
-- with the staging role name).
-- RLS policy names are environment-specific (renote_workers_staging_*):
-- staging and production share one Supabase database, and the RLS auto-enable
-- event trigger / production bootstrap already creates
-- `renote_workers_writer_all` and `renote_workers_reader_select` for the
-- *production* roles on every public table. Reusing those names would skip
-- creation here while the staging roles stay denied by RLS (42501), and a
-- name-only guard cannot tell one role's policy from another's.

BEGIN;

CREATE TABLE IF NOT EXISTS public.product_events (
  id bigserial PRIMARY KEY,
  user_id bigint,
  anonymous_id uuid,
  event_name character varying NOT NULL,
  occurred_at timestamptz NOT NULL,
  surface character varying NOT NULL,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS index_product_events_on_user_id_and_event_name_and_occurred_at
  ON public.product_events (user_id, event_name, occurred_at);
CREATE INDEX IF NOT EXISTS index_product_events_on_event_name_and_occurred_at
  ON public.product_events (event_name, occurred_at);

CREATE TABLE IF NOT EXISTS public.withdrawn_users (
  supabase_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  withdrawn_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  email text
);

-- email stores the withdrawn address so a re-login under a new auth.users id
-- can be detected and routed to the rejoin screen instead of silently
-- provisioning a fresh account.
ALTER TABLE public.withdrawn_users ADD COLUMN IF NOT EXISTS email text;

-- RLS is unconditional on both tables so this file is fail-closed even on a
-- database without the renote_rls_on_create_table event trigger — table ACL
-- grants alone must never expose them to PostgREST roles.
ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawn_users ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  api_role TEXT;
  writer_had_column_update boolean := false;
BEGIN
  -- Supabase default privileges grant broad table access to the API roles,
  -- so revoke it explicitly on databases where no cleanup script has run.
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.product_events FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON TABLE public.withdrawn_users FROM %I', api_role);
    END IF;
  END LOOP;

  IF to_regrole('renote_workers_writer') IS NOT NULL THEN
    -- REVOKE UPDATE ON TABLE also clears column-level UPDATE grants, so
    -- capture the transitional withdrawal-compat grant first. Re-grant it
    -- only while it should exist: already held (compat period or an explicit
    -- rollback re-GRANT), or on first bootstrap before the lifecycle
    -- functions below exist.
    writer_had_column_update := has_column_privilege(
      'renote_workers_writer', 'public.product_events', 'user_id', 'UPDATE'
    );
    REVOKE UPDATE, DELETE ON TABLE public.product_events FROM renote_workers_writer;
    GRANT SELECT, INSERT ON TABLE public.product_events TO renote_workers_writer;
    IF writer_had_column_update
       OR to_regprocedure('public.delete_product_events_for_user(bigint)') IS NULL THEN
      GRANT UPDATE (user_id, anonymous_id) ON TABLE public.product_events TO renote_workers_writer;
    END IF;
    GRANT USAGE, SELECT ON SEQUENCE public.product_events_id_seq TO renote_workers_writer;

    -- Tombstone for the withdrawal path: provisioning checks it, the delete
    -- path inserts into it (append-only: SELECT + INSERT only). Revoke first
    -- so re-application still converges when default privileges already
    -- granted the writer UPDATE/DELETE on this table.
    REVOKE UPDATE, DELETE ON TABLE public.withdrawn_users FROM renote_workers_writer;
    GRANT SELECT, INSERT ON TABLE public.withdrawn_users TO renote_workers_writer;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_events'
        AND policyname = 'renote_workers_staging_writer_all'
    ) THEN
      CREATE POLICY renote_workers_staging_writer_all ON public.product_events
        FOR ALL TO renote_workers_writer USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawn_users'
        AND policyname = 'renote_workers_staging_writer_all'
    ) THEN
      CREATE POLICY renote_workers_staging_writer_all ON public.withdrawn_users
        FOR ALL TO renote_workers_writer USING (true) WITH CHECK (true);
    END IF;
  END IF;

  IF to_regrole('workers_reader') IS NOT NULL THEN
    GRANT SELECT ON TABLE public.product_events TO workers_reader;
    GRANT SELECT ON TABLE public.withdrawn_users TO workers_reader;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_events'
        AND policyname = 'renote_workers_staging_reader_select'
    ) THEN
      CREATE POLICY renote_workers_staging_reader_select ON public.product_events
        FOR SELECT TO workers_reader USING (true);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawn_users'
        AND policyname = 'renote_workers_staging_reader_select'
    ) THEN
      CREATE POLICY renote_workers_staging_reader_select ON public.withdrawn_users
        FOR SELECT TO workers_reader USING (true);
    END IF;
  END IF;
END $$;

-- Lifecycle functions (same bodies as the canonical DDL in
-- backend/db/functions/product_events_lifecycle.sql and prod phase 1).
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

-- Rejoin lifecycle function (same body as the canonical DDL in
-- backend/db/functions/withdrawn_users_lifecycle.sql and the prod
-- withdrawn_users bootstrap). Clears the stored email on explicit rejoin
-- while keeping the supabase_id tombstone; the writer stays append-only on
-- withdrawn_users and reaches the clear only via this function.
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

REVOKE EXECUTE ON FUNCTION public.delete_product_events_for_user(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.prune_product_events(timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.release_withdrawn_email(text) FROM PUBLIC;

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
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.release_withdrawn_email(text) FROM %I', api_role);
    END IF;
  END LOOP;

  IF to_regrole('renote_workers_writer') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.delete_product_events_for_user(bigint) TO renote_workers_writer;
    GRANT EXECUTE ON FUNCTION public.prune_product_events(timestamptz) TO renote_workers_writer;
    GRANT EXECUTE ON FUNCTION public.release_withdrawn_email(text) TO renote_workers_writer;
  END IF;
END $$;

-- Verification: tables exist with RLS on, writer holds append-only grants +
-- staging RLS policies + tombstone access + EXECUTE, reader holds SELECT +
-- staging SELECT policies, and no API role keeps table access or EXECUTE.
DO $$
DECLARE
  api_role TEXT;
BEGIN
  IF to_regclass('public.product_events') IS NULL THEN
    RAISE EXCEPTION 'public.product_events was not created';
  END IF;
  IF to_regclass('public.withdrawn_users') IS NULL THEN
    RAISE EXCEPTION 'public.withdrawn_users was not created';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'product_events' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'public.product_events does not have RLS enabled';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'withdrawn_users' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'public.withdrawn_users does not have RLS enabled';
  END IF;
  IF to_regprocedure('public.delete_product_events_for_user(bigint)') IS NULL
     OR to_regprocedure('public.prune_product_events(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'product_events lifecycle functions are missing';
  END IF;
  IF to_regrole('renote_workers_writer') IS NOT NULL THEN
    IF NOT has_table_privilege('renote_workers_writer', 'public.product_events', 'INSERT') THEN
      RAISE EXCEPTION 'worker writer is missing INSERT on public.product_events';
    END IF;
    IF has_table_privilege('renote_workers_writer', 'public.product_events', 'DELETE')
       OR has_table_privilege('renote_workers_writer', 'public.product_events', 'UPDATE') THEN
      RAISE EXCEPTION 'worker writer must not have table-level UPDATE/DELETE on public.product_events';
    END IF;
    IF NOT has_sequence_privilege('renote_workers_writer', 'public.product_events_id_seq', 'USAGE') THEN
      RAISE EXCEPTION 'worker writer is missing USAGE on public.product_events_id_seq';
    END IF;
    IF NOT has_table_privilege('renote_workers_writer', 'public.withdrawn_users', 'INSERT') THEN
      RAISE EXCEPTION 'worker writer is missing INSERT on public.withdrawn_users';
    END IF;
    IF has_table_privilege('renote_workers_writer', 'public.withdrawn_users', 'UPDATE')
       OR has_table_privilege('renote_workers_writer', 'public.withdrawn_users', 'DELETE') THEN
      RAISE EXCEPTION 'worker writer must not have UPDATE/DELETE on public.withdrawn_users';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'withdrawn_users' AND column_name = 'email'
    ) THEN
      RAISE EXCEPTION 'public.withdrawn_users is missing the email column';
    END IF;
    IF NOT has_function_privilege('renote_workers_writer', 'public.release_withdrawn_email(text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'worker writer is missing EXECUTE on release_withdrawn_email';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_events'
        AND policyname = 'renote_workers_staging_writer_all'
    ) OR NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawn_users'
        AND policyname = 'renote_workers_staging_writer_all'
    ) THEN
      RAISE EXCEPTION 'worker writer is missing RLS policies on product_events/withdrawn_users';
    END IF;
    IF NOT has_function_privilege('renote_workers_writer', 'public.delete_product_events_for_user(bigint)', 'EXECUTE')
       OR NOT has_function_privilege('renote_workers_writer', 'public.prune_product_events(timestamptz)', 'EXECUTE') THEN
      RAISE EXCEPTION 'worker writer is missing EXECUTE on product_events lifecycle functions';
    END IF;
  END IF;
  IF to_regrole('workers_reader') IS NOT NULL THEN
    IF NOT has_table_privilege('workers_reader', 'public.product_events', 'SELECT')
       OR NOT has_table_privilege('workers_reader', 'public.withdrawn_users', 'SELECT') THEN
      RAISE EXCEPTION 'worker reader is missing SELECT on product_events/withdrawn_users';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_events'
        AND policyname = 'renote_workers_staging_reader_select'
    ) OR NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawn_users'
        AND policyname = 'renote_workers_staging_reader_select'
    ) THEN
      RAISE EXCEPTION 'worker reader is missing RLS policies on product_events/withdrawn_users';
    END IF;
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      IF has_table_privilege(api_role, 'public.withdrawn_users', 'SELECT')
         OR has_table_privilege(api_role, 'public.withdrawn_users', 'INSERT')
         OR has_table_privilege(api_role, 'public.withdrawn_users', 'UPDATE')
         OR has_table_privilege(api_role, 'public.withdrawn_users', 'DELETE') THEN
        RAISE EXCEPTION 'API role % unexpectedly keeps table access on public.withdrawn_users', api_role;
      END IF;
      IF has_function_privilege(api_role, 'public.delete_product_events_for_user(bigint)', 'EXECUTE')
         OR has_function_privilege(api_role, 'public.prune_product_events(timestamptz)', 'EXECUTE')
         OR has_function_privilege(api_role, 'public.release_withdrawn_email(text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'API role % unexpectedly keeps EXECUTE on lifecycle functions', api_role;
      END IF;
    END IF;
  END LOOP;
END $$;

COMMIT;
