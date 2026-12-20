-- Emergency hardening: enable RLS on every public-schema table so the
-- Supabase advisor warnings (rls_disabled_in_public / sensitive columns
-- exposed) are resolved and PostgREST can no longer read or write app data
-- with the public anon key.
-- Why this is safe for ReNote:
--   * The frontend never calls PostgREST (.from/.rpc) — only Supabase Auth
--     and Storage (storage schema has its own policies).
--   * Rails connects as the table owner, which bypasses RLS by default.
--   * The Workers roles below get explicit permissive policies; anon and
--     authenticated fall through to default-deny once RLS is on.
-- Apply with owner-local RENOTE_PRODUCTION_ADMIN_DATABASE_URL or paste into
-- the Supabase SQL editor (runs as postgres). Safe to run again.

BEGIN;

-- 1. RLS on every table in the public schema + permissive policies for the
--    production Workers roles. anon/authenticated get no policies → denied.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);

    EXECUTE format('DROP POLICY IF EXISTS renote_workers_writer_all ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY renote_workers_writer_all ON public.%I
         FOR ALL TO renote_prod_workers_writer
         USING (true) WITH CHECK (true)', t);

    EXECUTE format('DROP POLICY IF EXISTS renote_workers_reader_select ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY renote_workers_reader_select ON public.%I
         FOR SELECT TO renote_prod_workers_reader
         USING (true)', t);
  END LOOP;
END
$$;

-- 2. Stop granting new public tables to the PostgREST API roles. Tables
--    created by future Rails migrations will not be reachable via the anon
--    key even before RLS is enabled on them.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;

-- 3. Defense in depth for tables already created: remove the direct table
--    grants Supabase gives anon/authenticated by default. RLS alone already
--    denies them; this also quiets any tool that only checks privileges.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

-- PostgREST caches the schema; without this it keeps serving the old
-- privilege/RLS view until the cache expires and the verify curl below
-- can misreport tables as still exposed.
NOTIFY pgrst, 'reload schema';

COMMIT;

-- Verify afterwards:
--   SELECT count(*) FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity;
--   -- expect 0
--   curl 'https://<project>.supabase.co/rest/v1/tasks?select=id' \
--     -H "apikey: <anon-key>"   # -> 401/empty, not rows
