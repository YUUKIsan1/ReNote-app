-- Production SQL: create public.product_events (table bootstrap for the
-- telemetry track). Render is suspended, so the Rails migration
-- backend/db/migrate/20261004090000_create_product_events.rb never ran in
-- production — the POST /api/v1/events and server-side emit paths have been
-- failing silently (console.warn) since deploy. Apply this manually in the
-- Supabase SQL editor BEFORE the Worker deploy that depends on the table.
-- Idempotent: safe to re-run.
-- Apply order within the telemetry track:
--   1. THIS FILE (table + grants + RLS/policies)
--   2. product-events-lifecycle-production.sql (functions — their SQL bodies
--      are parse-analyzed at CREATE and fail with 42P01 without the table)
--   3. Worker deploy, then observe a withdrawal
--   4. product-events-column-update-revoke-production.sql
-- RLS note: if the renote_rls_on_new_table event trigger (from
-- rls-auto-enable-new-tables.sql) is installed, CREATE TABLE already enables
-- RLS and creates the standard Workers policies — the guarded steps below are
-- then no-ops. Default privileges (FOR ROLE postgres) also auto-grant writer
-- full CRUD, which this file trims back to append-only + the column-level
-- UPDATE the old Worker's withdrawal anonymization still relies on.
-- (same list as grant-writer-production.sql), never a table-level INSERT.
-- Re-running this file after product-events-insert-columns-production.sql
-- therefore keeps the writer at column-level INSERT.
-- Re-apply safety: the column UPDATE is transitional (removed by phase 4's
-- revoke file). This file preserves whatever state should exist — it re-grants
-- the column UPDATE only while it is already held (compat period or an
-- explicit rollback re-GRANT) or on first bootstrap before the lifecycle
-- functions exist — so re-running it can neither strip the compat grant early
-- nor resurrect it after phase 4.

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

ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  writer_had_column_update boolean := false;
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    -- REVOKE UPDATE ON TABLE also clears column-level UPDATE grants, so capture
    -- the transitional withdrawal-compat grant first. Re-grant it only while
    -- it should exist: already held (compat period, or an explicit rollback
    -- re-GRANT), or on first bootstrap before the phase-1 lifecycle functions
    -- exist. After phase 4 revokes it, neither holds and re-runs cannot
    -- resurrect it.
    writer_had_column_update := has_column_privilege(
      'renote_prod_workers_writer', 'public.product_events', 'user_id', 'UPDATE'
    );
    -- Trim the full-CRUD grant the default privileges hand to new tables back
    -- down to the append-only contract (mirrors the Rails migration's grants).
    -- Table-level REVOKE INSERT also clears column INSERT grants; the 7
    -- canonical columns are granted right after.
    REVOKE INSERT, UPDATE, DELETE ON TABLE public.product_events FROM renote_prod_workers_writer;
    GRANT SELECT ON TABLE public.product_events TO renote_prod_workers_writer;
    GRANT INSERT (user_id, anonymous_id, event_name, occurred_at, surface, properties, created_at)
      ON TABLE public.product_events TO renote_prod_workers_writer;
    IF writer_had_column_update
       OR to_regprocedure('public.delete_product_events_for_user(bigint)') IS NULL THEN
      GRANT UPDATE (user_id, anonymous_id) ON TABLE public.product_events TO renote_prod_workers_writer;
    END IF;
    GRANT USAGE, SELECT ON SEQUENCE public.product_events_id_seq TO renote_prod_workers_writer;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_events'
        AND policyname = 'renote_workers_writer_all'
    ) THEN
      CREATE POLICY renote_workers_writer_all ON public.product_events
        FOR ALL TO renote_prod_workers_writer USING (true) WITH CHECK (true);
    END IF;
  END IF;

  IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
    GRANT SELECT ON TABLE public.product_events TO renote_prod_workers_reader;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_events'
        AND policyname = 'renote_workers_reader_select'
    ) THEN
      CREATE POLICY renote_workers_reader_select ON public.product_events
        FOR SELECT TO renote_prod_workers_reader USING (true);
    END IF;
  END IF;
END $$;

-- Verification: table and indexes exist, RLS is on, writer holds the
-- append-only contract (column-level INSERT only) and cannot blanket UPDATE/DELETE, reader can select,
-- and the transitional column UPDATE is present whenever this bootstrap must
-- have provided it (lifecycle functions still absent). No API role
-- (anon/authenticated/service_role) gets any privilege beyond what RLS
-- denies anyway.
DO $$
DECLARE
  col text;
BEGIN
  IF to_regclass('public.product_events') IS NULL THEN
    RAISE EXCEPTION 'public.product_events was not created';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'product_events' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'public.product_events does not have RLS enabled';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.oid = 'public.product_events'::regclass
        AND a.grantee = 'renote_prod_workers_writer'::regrole AND a.privilege_type = 'INSERT'
    ) THEN
      RAISE EXCEPTION 'worker writer must not have table-level INSERT on public.product_events';
    END IF;
    FOREACH col IN ARRAY ARRAY['user_id', 'anonymous_id', 'event_name', 'occurred_at', 'surface', 'properties', 'created_at'] LOOP
      IF NOT has_column_privilege('renote_prod_workers_writer', 'public.product_events', col, 'INSERT') THEN
        RAISE EXCEPTION 'worker writer is missing INSERT(%) on public.product_events', col;
      END IF;
    END LOOP;
    IF has_column_privilege('renote_prod_workers_writer', 'public.product_events', 'id', 'INSERT') THEN
      RAISE EXCEPTION 'worker writer must not INSERT public.product_events.id';
    END IF;
    IF has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'DELETE') THEN
      RAISE EXCEPTION 'worker writer must not have DELETE on public.product_events';
    END IF;
    IF has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'UPDATE') THEN
      RAISE EXCEPTION 'worker writer must not have table-level UPDATE on public.product_events';
    END IF;
    IF to_regprocedure('public.delete_product_events_for_user(bigint)') IS NULL THEN
      IF NOT has_column_privilege('renote_prod_workers_writer', 'public.product_events', 'user_id', 'UPDATE') THEN
        RAISE EXCEPTION 'worker writer is missing UPDATE(user_id) on public.product_events';
      END IF;
      IF NOT has_column_privilege('renote_prod_workers_writer', 'public.product_events', 'anonymous_id', 'UPDATE') THEN
        RAISE EXCEPTION 'worker writer is missing UPDATE(anonymous_id) on public.product_events';
      END IF;
    END IF;
    IF NOT has_sequence_privilege('renote_prod_workers_writer', 'public.product_events_id_seq', 'USAGE') THEN
      RAISE EXCEPTION 'worker writer is missing USAGE on public.product_events_id_seq';
    END IF;
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
    IF NOT has_table_privilege('renote_prod_workers_reader', 'public.product_events', 'SELECT') THEN
      RAISE EXCEPTION 'worker reader is missing SELECT on public.product_events';
    END IF;
  END IF;
END $$;

COMMIT;
