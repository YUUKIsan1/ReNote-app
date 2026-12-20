-- Permanent follow-up to enable-rls-production.sql: future tables must not
-- re-open the PostgREST exposure window or trip the advisor warnings again.
-- Two gaps covered here:
--   1. ALTER DEFAULT PRIVILEGES in the emergency script only *revoked* from
--      anon/authenticated. New tables were also not granted to the Workers
--      roles, so the first Workers query against a brand-new table would 500.
--   2. RLS had to be enabled by hand per table; a new table stayed readable
--      via PostgREST until someone noticed the advisor warning.
-- Apply with owner-local RENOTE_PRODUCTION_ADMIN_DATABASE_URL or paste into
-- the Supabase SQL editor (runs as postgres). Safe to run again.

BEGIN;

-- 1. New public-schema tables are immediately reachable by the Workers roles
--    (RLS policies in step 2 assume these grants exist). Serial PKs need the
--    sequence grant too — grant-writer-production.sql grants *_id_seq the same
--    way for existing tables.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO renote_prod_workers_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO renote_prod_workers_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT ON TABLES TO renote_prod_workers_reader;

-- 2. Enable RLS and attach the standard Workers policies on every future
--    CREATE TABLE in the public schema. Runs as invoker (the table creator,
--    who owns the new table) — deliberately not SECURITY DEFINER so Supabase's
--    function linters stay quiet.
CREATE OR REPLACE FUNCTION public.renote_rls_on_new_table()
RETURNS event_trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  obj record;
BEGIN
  FOR obj IN
    SELECT objid FROM pg_event_trigger_ddl_commands()
    WHERE object_type = 'table' AND schema_name = 'public'
  LOOP
    -- RLS stays unconditional (fail closed); policy creation is skipped on
    -- databases where the Workers roles do not exist so this script cannot
    -- brick CREATE TABLE outside production.
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', obj.objid::regclass);
    IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY renote_workers_writer_all ON %s
           FOR ALL TO renote_prod_workers_writer
           USING (true) WITH CHECK (true)', obj.objid::regclass);
    END IF;
    IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY renote_workers_reader_select ON %s
           FOR SELECT TO renote_prod_workers_reader
           USING (true)', obj.objid::regclass);
    END IF;
  END LOOP;
END;
$$;

-- The event trigger runs under the DDL executor, never through a direct
-- call, so no role needs EXECUTE. PUBLIC gets EXECUTE on functions by
-- default; revoke it so the API roles cannot invoke it either.
REVOKE EXECUTE ON FUNCTION public.renote_rls_on_new_table() FROM PUBLIC;
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.renote_rls_on_new_table() FROM %I', api_role);
    END IF;
  END LOOP;
END $$;

DROP EVENT TRIGGER IF EXISTS renote_rls_on_create_table;
CREATE EVENT TRIGGER renote_rls_on_create_table
  ON ddl_command_end WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS')
  EXECUTE FUNCTION public.renote_rls_on_new_table();

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Verify afterwards:
--   CREATE TABLE public.rls_probe (id int);          -- then drop it
--   SELECT tablename, rowsecurity FROM pg_tables WHERE tablename='rls_probe';
--   -- expect rowsecurity = true and the two renote_workers_* policies present
--   SELECT * FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
--   -- expect 1 row
