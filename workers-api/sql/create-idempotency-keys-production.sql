-- Production SQL: create public.idempotency_keys (Idempotency-Key store for
-- Workers create endpoints, / PWA PR5). Render is suspended so there is
-- no Rails migration — apply this manually in the Supabase SQL editor BEFORE
-- the Worker deploy that depends on the table. Idempotent: safe to re-run.
-- fingerprint is the sha256 of the canonical request payload: a stored
-- success replays only for an identical method/path/fingerprint — a key
-- reused for a different request gets 409.
-- Rows are scoped per user via the (user_id, key) primary key: one user's
-- keys can never collide with or disclose another user's stored responses.
-- The worker replays a stored success for 24h; an expired row is overwritten
-- by the next request under the same key (conditional upsert in
-- workers-api/src/idempotency.ts), so no DELETE grant or cleanup job is
-- needed.
-- Trigger note: prod's renote_rls_on_create_table event trigger fires on the
-- CREATE TABLE below (and its function also reacts to the ALTER TABLE) and
-- auto-creates the standard Workers policies — colliding with the explicit
-- CREATE POLICY here. The trigger is therefore disabled for the duration of
-- this script and re-enabled at the end. Prod's ALTER DEFAULT PRIVILEGES
-- also auto-grants writer CRUD (incl. DELETE) and reader SELECT on new
-- tables, so each role is REVOKEd back to the column-limited grants below.

BEGIN;

ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE;

CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  key text NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  fingerprint text NOT NULL,
  status integer NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, key)
);

ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    -- Strip the default-privilege over-grant (CRUD incl. DELETE), then
    -- re-grant column-limited, mirroring grant-writer-production.sql.
    REVOKE ALL ON TABLE public.idempotency_keys FROM renote_prod_workers_writer;
    GRANT SELECT ON TABLE public.idempotency_keys TO renote_prod_workers_writer;
    GRANT INSERT (user_id, key, method, path, fingerprint, status, body, created_at)
      ON TABLE public.idempotency_keys TO renote_prod_workers_writer;
    GRANT UPDATE (method, path, fingerprint, status, body, created_at)
      ON TABLE public.idempotency_keys TO renote_prod_workers_writer;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'idempotency_keys'
        AND policyname = 'renote_workers_writer_all'
    ) THEN
      CREATE POLICY renote_workers_writer_all ON public.idempotency_keys
        FOR ALL TO renote_prod_workers_writer USING (true) WITH CHECK (true);
    END IF;
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.idempotency_keys FROM renote_prod_workers_reader;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'idempotency_keys'
        AND policyname = 'renote_workers_reader_select'
    ) THEN
      CREATE POLICY renote_workers_reader_select ON public.idempotency_keys
        FOR SELECT TO renote_prod_workers_reader USING (true);
    END IF;
  END IF;
END $$;

ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;

-- Verification: table exists, RLS is on, and the writer role holds exactly
-- SELECT/INSERT/UPDATE (no DELETE).
DO $$
BEGIN
  IF to_regclass('public.idempotency_keys') IS NULL THEN
    RAISE EXCEPTION 'public.idempotency_keys was not created';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idempotency_keys' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'public.idempotency_keys does not have RLS enabled';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT has_table_privilege('renote_prod_workers_writer', 'public.idempotency_keys', 'SELECT')
       OR NOT has_column_privilege('renote_prod_workers_writer', 'public.idempotency_keys', 'fingerprint', 'INSERT')
       OR NOT has_column_privilege('renote_prod_workers_writer', 'public.idempotency_keys', 'fingerprint', 'UPDATE') THEN
      RAISE EXCEPTION 'renote_prod_workers_writer is missing SELECT/INSERT/UPDATE on idempotency_keys';
    END IF;
    IF has_table_privilege('renote_prod_workers_writer', 'public.idempotency_keys', 'DELETE') THEN
      RAISE EXCEPTION 'renote_prod_workers_writer must not hold DELETE on idempotency_keys';
    END IF;
  END IF;
END $$;

COMMIT;
