-- Create the withdrawn_users tombstone table and grant worker roles access.
-- Also grants the provisioning writes Workers needs on users (INSERT columns
-- + users_id_seq). Idempotent: safe to re-run. Apply BEFORE deploying the
-- worker change.
-- The email column stores the withdrawn email so a later login attempt with
-- the same address (new auth.users id after the auth delete) can be detected
-- and routed to the "create a new account" screen instead of silently
-- provisioning one. release_withdrawn_email clears it on explicit rejoin.
BEGIN;

CREATE TABLE IF NOT EXISTS withdrawn_users (
  supabase_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  withdrawn_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  email text
);

ALTER TABLE public.withdrawn_users ADD COLUMN IF NOT EXISTS email text;

-- Fail closed even where the renote_rls_on_create_table event trigger is
-- absent: RLS is unconditional and API-role table privileges are revoked
-- (Supabase default privileges would otherwise expose the tombstone table).
ALTER TABLE public.withdrawn_users ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  api_role TEXT;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.withdrawn_users FROM %I', api_role);
    END IF;
  END LOOP;

  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    -- Default privileges may already have granted the writer full CRUD on
    -- this table (rls-auto-enable-new-tables.sql). The tombstone stays
    -- append-only, so drop the excess before granting what the lifecycle
    -- needs — without this the re-application check below fails on any
    -- database where the default grants exist.
    REVOKE INSERT, UPDATE, DELETE ON TABLE public.withdrawn_users FROM renote_prod_workers_writer;
    GRANT SELECT ON TABLE public.withdrawn_users TO renote_prod_workers_writer;
    GRANT INSERT (supabase_id, email) ON TABLE public.withdrawn_users TO renote_prod_workers_writer;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawn_users'
        AND policyname = 'renote_workers_writer_all'
    ) THEN
      CREATE POLICY renote_workers_writer_all ON public.withdrawn_users
        FOR ALL TO renote_prod_workers_writer USING (true) WITH CHECK (true);
    END IF;
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
    GRANT SELECT ON TABLE withdrawn_users TO renote_prod_workers_reader;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawn_users'
        AND policyname = 'renote_workers_reader_select'
    ) THEN
      CREATE POLICY renote_workers_reader_select ON public.withdrawn_users
        FOR SELECT TO renote_prod_workers_reader USING (true);
    END IF;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    -- Workers now self-provisions users rows for new signups.
    GRANT INSERT (supabase_id, email, display_name, username, public_id, created_at, updated_at)
      ON TABLE users TO renote_prod_workers_writer;
    GRANT USAGE, SELECT ON SEQUENCE users_id_seq TO renote_prod_workers_writer;
  END IF;
END $$;

-- Verify: writer can provision and read the tombstone, RLS is on, API roles
-- hold no table access; failures stop the script.
DO $$
DECLARE
  col TEXT;
  api_role TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'withdrawn_users' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'public.withdrawn_users does not have RLS enabled';
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL
       AND has_table_privilege(api_role, 'public.withdrawn_users', 'SELECT') THEN
      RAISE EXCEPTION 'API role % unexpectedly keeps access on public.withdrawn_users', api_role;
    END IF;
  END LOOP;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'SELECT') THEN
      RAISE EXCEPTION 'worker writer withdrawn_users SELECT grant is missing';
    END IF;
    -- Inspect the raw table ACL as well as effective privileges: legacy
    -- table grants must be removed, not merely supplemented with columns.
    IF EXISTS (
      SELECT 1 FROM pg_class c,
        aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      WHERE c.oid = 'public.withdrawn_users'::regclass
        AND a.grantee = 'renote_prod_workers_writer'::regrole
        AND a.privilege_type = 'INSERT'
    ) OR has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'INSERT') THEN
      RAISE EXCEPTION 'worker writer must not INSERT public.withdrawn_users at table level';
    END IF;
    IF has_column_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'withdrawn_at', 'INSERT') THEN
      RAISE EXCEPTION 'worker writer must not INSERT public.withdrawn_users.withdrawn_at';
    END IF;
    FOREACH col IN ARRAY ARRAY['supabase_id','email'] LOOP
      IF NOT has_column_privilege('renote_prod_workers_writer', 'public.withdrawn_users', col, 'INSERT') THEN
        RAISE EXCEPTION 'worker writer is missing INSERT on public.withdrawn_users.%', col;
      END IF;
    END LOOP;
    FOREACH col IN ARRAY ARRAY['supabase_id','email','display_name','username','public_id','created_at','updated_at'] LOOP
      IF NOT has_column_privilege('renote_prod_workers_writer', 'public.users', col, 'INSERT') THEN
        RAISE EXCEPTION 'worker writer is missing INSERT on public.users.%', col;
      END IF;
    END LOOP;
    IF NOT has_sequence_privilege('renote_prod_workers_writer', 'public.users_id_seq', 'USAGE') THEN
      RAISE EXCEPTION 'worker writer is missing USAGE on public.users_id_seq';
    END IF;
  END IF;
END $$;

-- Rejoin lifecycle function (same body as the canonical DDL in
-- backend/db/functions/withdrawn_users_lifecycle.sql). Clears the stored
-- email on explicit rejoin while keeping the supabase_id tombstone; the
-- writer stays append-only and reaches it only via this function.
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
  api_role TEXT;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.release_withdrawn_email(text) FROM %I', api_role);
    END IF;
  END LOOP;

  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.release_withdrawn_email(text) TO renote_prod_workers_writer;
  END IF;
END $$;

DO $$
DECLARE
  api_role TEXT;
BEGIN
  IF to_regprocedure('public.release_withdrawn_email(text)') IS NULL THEN
    RAISE EXCEPTION 'public.release_withdrawn_email(text) is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'withdrawn_users' AND column_name = 'email'
  ) THEN
    RAISE EXCEPTION 'public.withdrawn_users is missing the email column';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT has_function_privilege('renote_prod_workers_writer', 'public.release_withdrawn_email(text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'worker writer is missing EXECUTE on release_withdrawn_email';
    END IF;
    IF has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'UPDATE')
       OR has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'DELETE') THEN
      RAISE EXCEPTION 'worker writer must not have UPDATE/DELETE on public.withdrawn_users';
    END IF;
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL
       AND has_function_privilege(api_role, 'public.release_withdrawn_email(text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'API role % unexpectedly keeps EXECUTE on release_withdrawn_email', api_role;
    END IF;
  END LOOP;
END $$;

COMMIT;
