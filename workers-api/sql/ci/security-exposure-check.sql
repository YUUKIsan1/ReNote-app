-- assert the production DB security posture on a temporary PostgreSQL.
-- bin/check-security-db applies the production SQL chain first, then runs
-- this file. Every check RAISEs EXCEPTION on violation so psql exits 1.
-- Mirrors what Supabase must look like in production:
--   * RLS enabled on every public user table
--   * anon / authenticated / service_role hold zero privileges on public
--     tables, views, sequences and functions (authenticated keeps EXECUTE
--     only on the signature-allowlisted Storage RLS helpers, see check 3)
--   * the Workers reader is strictly read-only
--   * the Workers writer can reach the write surface (column detail is
--     asserted separately by writer-db-audit.mjs)
--   * pg_graphql is not exposed (managed graphql schemas may remain only
--     empty or with the official disabled placeholder); storage schema is
--     checked when present

-- 1. RLS on every public table.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND NOT rowsecurity
  LOOP
    RAISE EXCEPTION 'public.% does not have RLS enabled', r.tablename;
  END LOOP;
END $$;

-- 2. anon/authenticated/service_role hold no privileges on any public
--    table, view, materialized view or sequence.
DO $$
DECLARE
  api_role text;
  r record;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NULL THEN
      CONTINUE;
    END IF;
    FOR r IN
      SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'v', 'm', 'f')
        AND (
          has_table_privilege(api_role, c.oid, 'SELECT')
          OR has_table_privilege(api_role, c.oid, 'INSERT')
          OR has_table_privilege(api_role, c.oid, 'UPDATE')
          OR has_table_privilege(api_role, c.oid, 'DELETE')
          OR has_table_privilege(api_role, c.oid, 'TRUNCATE')
          -- column-level grants do not show up in has_table_privilege
          OR has_any_column_privilege(api_role, c.oid, 'SELECT')
          OR has_any_column_privilege(api_role, c.oid, 'INSERT')
          OR has_any_column_privilege(api_role, c.oid, 'UPDATE')
        )
    LOOP
      RAISE EXCEPTION '% keeps privileges on public.%', api_role, r.relname;
    END LOOP;
    FOR r IN
      SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'S'
        AND (
          has_sequence_privilege(api_role, c.oid, 'USAGE')
          OR has_sequence_privilege(api_role, c.oid, 'SELECT')
          OR has_sequence_privilege(api_role, c.oid, 'UPDATE')
        )
    LOOP
      RAISE EXCEPTION '% keeps privileges on sequence public.%', api_role, r.relname;
    END LOOP;
  END LOOP;
END $$;

-- 3. API roles cannot EXECUTE any public function (SECURITY DEFINER
--    helpers are granted only to the writer role by the production SQL).
--    Single exception: the Storage RLS helpers that
--    workers-api/sql/storage/supabase_document_images.sql and supabase_avatars.sql grant to
--    authenticated on purpose (storage.objects policies call them as the
--    signed-in user). The allowlist is by exact signature, applies to
--    authenticated only, and each entry must keep search_path pinned to ''.
--    anon and service_role still hold zero EXECUTE, allowlisted or not.
DO $$
DECLARE
  api_role text;
  r record;
  sig text;
  storage_rls_allowlist constant text[] := ARRAY[
    'public.document_images_quota_bytes()',
    'public.document_images_used_bytes()',
    'public.document_images_can_insert(bigint)',
    'public.storage_uploads_allowed()'
  ];
  allowed_oids oid[] := ARRAY[]::oid[];
BEGIN
  FOREACH sig IN ARRAY storage_rls_allowlist LOOP
    -- Absent where Supabase Storage is not installed (CI); then no exception.
    IF to_regprocedure(sig) IS NULL THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(sig)
        AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION 'allowlisted Storage RLS helper % must pin search_path to empty', sig;
    END IF;
    allowed_oids := allowed_oids || to_regprocedure(sig)::oid;
  END LOOP;

  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NULL THEN
      CONTINUE;
    END IF;
    FOR r IN
      SELECT p.oid::regprocedure AS fn
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND has_function_privilege(api_role, p.oid, 'EXECUTE')
        AND NOT (api_role = 'authenticated' AND p.oid = ANY (allowed_oids))
    LOOP
      RAISE EXCEPTION '% keeps EXECUTE on %', api_role, r.fn;
    END LOOP;
  END LOOP;
END $$;

-- 4. Writer SECURITY DEFINER helpers exist and are writer-only.
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.release_withdrawn_email(text)',
    'public.delete_product_events_for_user(bigint)',
    'public.prune_product_events(timestamptz)'
  ] LOOP
    IF to_regprocedure(fn) IS NULL THEN
      RAISE EXCEPTION '% is missing', fn;
    END IF;
    IF NOT has_function_privilege('renote_prod_workers_writer', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'renote_prod_workers_writer is missing EXECUTE on %', fn;
    END IF;
    -- writer-only contract: the reader and PUBLIC must not be able to call
    -- these SECURITY DEFINER helpers (reader EXECUTE would let the read role
    -- UPDATE tombstones, bypassing the read-only surface).
    IF has_function_privilege('renote_prod_workers_reader', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'renote_prod_workers_reader must not EXECUTE %', fn;
    END IF;
    IF has_function_privilege('public', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'PUBLIC must not EXECUTE %', fn;
    END IF;
  END LOOP;
END $$;

-- 5. Reader is strictly read-only: no write privilege anywhere in public.
--    (Its expected SELECT surface lives in REQUIRED_READER_TABLES and is
--    asserted by reader-db-audit.mjs, which bin/check-security-db runs.)
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    IF has_table_privilege('renote_prod_workers_reader', format('public.%I', r.tablename), 'INSERT')
       OR has_table_privilege('renote_prod_workers_reader', format('public.%I', r.tablename), 'UPDATE')
       OR has_table_privilege('renote_prod_workers_reader', format('public.%I', r.tablename), 'DELETE')
       OR has_table_privilege('renote_prod_workers_reader', format('public.%I', r.tablename), 'TRUNCATE')
       OR has_any_column_privilege('renote_prod_workers_reader', format('public.%I', r.tablename), 'INSERT')
       OR has_any_column_privilege('renote_prod_workers_reader', format('public.%I', r.tablename), 'UPDATE') THEN
      RAISE EXCEPTION 'renote_prod_workers_reader has write privileges on public.%', r.tablename;
    END IF;
  END LOOP;
END $$;

-- 6. Writer coarse allow/deny: can write the core surface, but cannot
--    UPDATE/DELETE the append-only withdrawal tombstone or INSERT its date.
DO $$
BEGIN
  IF NOT has_column_privilege('renote_prod_workers_writer', 'public.tasks', 'title', 'INSERT') THEN
    RAISE EXCEPTION 'renote_prod_workers_writer cannot INSERT public.tasks';
  END IF;
  IF NOT has_table_privilege('renote_prod_workers_writer', 'public.tasks', 'DELETE') THEN
    RAISE EXCEPTION 'renote_prod_workers_writer cannot DELETE public.tasks';
  END IF;
  IF has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'INSERT') THEN
    RAISE EXCEPTION 'renote_prod_workers_writer must not INSERT public.withdrawn_users at table level';
  END IF;
  IF NOT has_column_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'supabase_id', 'INSERT')
     OR NOT has_column_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'email', 'INSERT') THEN
    RAISE EXCEPTION 'renote_prod_workers_writer is missing withdrawn_users INSERT columns';
  END IF;
  IF has_column_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'withdrawn_at', 'INSERT') THEN
    RAISE EXCEPTION 'renote_prod_workers_writer must not INSERT public.withdrawn_users.withdrawn_at';
  END IF;
  IF has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'UPDATE')
     OR has_table_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'DELETE')
     OR has_any_column_privilege('renote_prod_workers_writer', 'public.withdrawn_users', 'UPDATE') THEN
    RAISE EXCEPTION 'renote_prod_workers_writer must not UPDATE/DELETE public.withdrawn_users';
  END IF;
END $$;

-- 7. New objects stay closed: verify the *effective* default privileges by
--    actually creating a probe table + sequence inside a transaction, then
--    rolling it back. This covers schema-local and global ALTER DEFAULT
--    PRIVILEGES as well as grants to PUBLIC (has_*_privilege counts PUBLIC
--    through role membership), which a raw pg_default_acl text scan misses.
BEGIN;

CREATE TABLE public.__security_default_probe (id int);
CREATE SEQUENCE public.__security_default_probe_seq;

DO $$
DECLARE
  api_role text;
  probe     constant regclass := 'public.__security_default_probe'::regclass;
  probe_seq constant regclass := 'public.__security_default_probe_seq'::regclass;
BEGIN
  -- The auto-RLS event trigger must have fired on the new table.
  IF NOT (SELECT rowsecurity FROM pg_tables
          WHERE schemaname = 'public' AND tablename = '__security_default_probe') THEN
    RAISE EXCEPTION 'renote_rls_on_create_table did not enable RLS on a new table';
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(api_role) IS NULL THEN
      CONTINUE;
    END IF;
    IF has_table_privilege(api_role, probe, 'SELECT')
       OR has_table_privilege(api_role, probe, 'INSERT')
       OR has_table_privilege(api_role, probe, 'UPDATE')
       OR has_table_privilege(api_role, probe, 'DELETE')
       OR has_table_privilege(api_role, probe, 'TRUNCATE')
       OR has_any_column_privilege(api_role, probe, 'SELECT')
       OR has_any_column_privilege(api_role, probe, 'INSERT')
       OR has_any_column_privilege(api_role, probe, 'UPDATE')
       OR has_sequence_privilege(api_role, probe_seq, 'USAGE')
       OR has_sequence_privilege(api_role, probe_seq, 'SELECT')
       OR has_sequence_privilege(api_role, probe_seq, 'UPDATE') THEN
      RAISE EXCEPTION 'new objects are reachable by %', api_role;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('renote_prod_workers_writer', probe, 'SELECT')
     OR NOT has_table_privilege('renote_prod_workers_writer', probe, 'INSERT')
     OR NOT has_table_privilege('renote_prod_workers_writer', probe, 'UPDATE')
     OR NOT has_table_privilege('renote_prod_workers_writer', probe, 'DELETE')
     OR NOT has_sequence_privilege('renote_prod_workers_writer', probe_seq, 'USAGE') THEN
    RAISE EXCEPTION 'new objects are not writable by renote_prod_workers_writer';
  END IF;
  IF NOT has_table_privilege('renote_prod_workers_reader', probe, 'SELECT') THEN
    RAISE EXCEPTION 'new objects are not readable by renote_prod_workers_reader';
  END IF;
  -- The reader must stay read-only on new objects too: TRUNCATE is not
  -- covered by RLS, so a default-privileges grant to the reader would let it
  -- wipe tables regardless of the SELECT policy.
  IF has_table_privilege('renote_prod_workers_reader', probe, 'INSERT')
     OR has_table_privilege('renote_prod_workers_reader', probe, 'UPDATE')
     OR has_table_privilege('renote_prod_workers_reader', probe, 'DELETE')
     OR has_table_privilege('renote_prod_workers_reader', probe, 'TRUNCATE')
     OR has_any_column_privilege('renote_prod_workers_reader', probe, 'INSERT')
     OR has_any_column_privilege('renote_prod_workers_reader', probe, 'UPDATE')
     OR has_sequence_privilege('renote_prod_workers_reader', probe_seq, 'USAGE')
     OR has_sequence_privilege('renote_prod_workers_reader', probe_seq, 'UPDATE') THEN
    RAISE EXCEPTION 'new objects are writable by renote_prod_workers_reader';
  END IF;
END $$;

ROLLBACK;

-- 8. pg_graphql is not installed and the Supabase-managed GraphQL schemas
--    are inert; storage schema (when present) is RLS'd.
--    Hosted Supabase keeps the managed `graphql` / `graphql_public` schemas
--    after `DROP EXTENSION pg_graphql`, and they must not be dropped or
--    of rejecting the schemas themselves, this mirrors the read-only gate
--      (1) no pg_graphql extension,
--      (2) no relation in either schema,
--      (3) the only routine allowed is the official disabled placeholder
--          graphql_public.graphql(text,text,jsonb,jsonb), matched by exact
--          signature/attributes and the whitespace-normalized SHA-256 of
--          its body (source: supabase/postgres
--          20220404205710_pg_graphql-on-by-default.sql; body kept in
--    Anything else fails. A database without the schemas (CI) passes.
DO $graphql_disabled$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_graphql') THEN
    RAISE EXCEPTION 'pg_graphql extension is installed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('graphql', 'graphql_public')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
  ) THEN
    RAISE EXCEPTION 'unexpected relation in managed graphql schemas';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    WHERE n.nspname IN ('graphql', 'graphql_public')
      AND (
        n.nspname = 'graphql_public' AND p.proname = 'graphql'
        AND p.prokind = 'f' AND l.lanname = 'plpgsql'
        AND NOT p.prosecdef AND NOT p.proretset AND NOT p.proisstrict
        AND p.prorettype = 'pg_catalog.jsonb'::pg_catalog.regtype
        AND p.proargtypes = '25 25 3802 3802'::pg_catalog.oidvector
        AND p.pronargs = 4 AND p.pronargdefaults = 4
        AND p.proallargtypes IS NULL AND p.proargmodes IS NULL
        AND p.proconfig IS NULL AND p.prosupport = 0
        AND pg_catalog.regexp_replace(pg_catalog.pg_get_expr(p.proargdefaults, 0), '[[:space:]]+', '', 'g')
          = 'NULL::text,NULL::text,NULL::jsonb,NULL::jsonb'
        AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
          pg_catalog.regexp_replace(p.prosrc, '[[:space:]]+', '', 'g'), 'UTF8')), 'hex')
          = '5a5a0d33767d2f238cba56551d9a9cccd8299228e1113cf21a44ab6932e78935'
      ) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'unknown or active routine in managed graphql schemas';
  END IF;
END $graphql_disabled$;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'storage' AND NOT rowsecurity
  LOOP
    RAISE EXCEPTION 'storage.% does not have RLS enabled', r.tablename;
  END LOOP;
END $$;


-- audit is INSERT-only (column grants), receipts are immutable; readers cannot read either.
DO $$
DECLARE r text; tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['audit_logs','bot_write_receipts'] LOOP
    IF to_regclass('public.'||tbl) IS NULL THEN RAISE EXCEPTION '% missing',tbl; END IF;
    FOREACH r IN ARRAY ARRAY['renote_prod_workers_writer','renote_workers_writer'] LOOP
      IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
      IF has_table_privilege(r,'public.'||tbl,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(r,'public.'||tbl,'UPDATE') THEN
        RAISE EXCEPTION '% can mutate existing %',r,tbl;
      END IF;
      IF tbl='audit_logs' AND (has_table_privilege(r,'public.'||tbl,'SELECT,INSERT')
        OR has_any_column_privilege(r,'public.'||tbl,'SELECT')
        OR has_column_privilege(r,'public.'||tbl,'id','INSERT')
        OR has_column_privilege(r,'public.'||tbl,'occurred_at','INSERT')) THEN
        RAISE EXCEPTION '% has excess audit privilege',r;
      END IF;
      IF tbl='bot_write_receipts' AND has_column_privilege(r,'public.'||tbl,'created_at','INSERT') THEN
        RAISE EXCEPTION '% can forge receipt time',r;
      END IF;
    END LOOP;
    FOREACH r IN ARRAY ARRAY['renote_prod_workers_reader','workers_reader'] LOOP
      IF to_regrole(r) IS NOT NULL AND has_any_column_privilege(r,'public.'||tbl,'SELECT') THEN
        RAISE EXCEPTION '% can read %',r,tbl;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- Bot-only trust material must never be in a reader/API surface, even after generic hardening.
DO $$
DECLARE tab text; r text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['bot_passkey_accounts','bot_passkey_credentials'] LOOP
    IF to_regclass('public.'||tab) IS NOT NULL THEN
      FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
        IF to_regrole(r) IS NOT NULL AND has_any_column_privilege(r,'public.'||tab,'SELECT') THEN
          RAISE EXCEPTION '% must not read public.%',r,tab;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END $$;
-- Audit maintenance is a separate trust boundary, never an app writer helper.
DO $audit_lifecycle$
DECLARE r text; target text; fn oid := to_regprocedure('public.prune_audit_logs()');
BEGIN
  IF fn IS NULL OR NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_roles o ON o.oid=p.proowner
    WHERE p.oid=fn AND p.prosecdef AND p.pronargs=0 AND o.rolname='renote_audit_purge_owner'
      AND p.proconfig @> ARRAY['search_path=pg_catalog','TimeZone=UTC','lock_timeout=2s']) THEN
    RAISE EXCEPTION 'Audit maintenance function contract does not match';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.oid=fn AND a.grantee NOT IN (p.proowner,to_regrole('renote_audit_scheduler')::oid)
      AND a.privilege_type='EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected audit maintenance execute grant';
  END IF;
  FOREACH target IN ARRAY ARRAY['renote_audit_purge_owner','renote_audit_scheduler'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target AND NOT
      (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls))
      OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=to_regrole(target))
      OR has_schema_privilege(target,'public','CREATE') THEN
      RAISE EXCEPTION 'Audit maintenance role contract does not match';
    END IF;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper
    AND oid NOT IN (to_regrole('renote_audit_purge_owner')::oid,to_regrole('renote_audit_scheduler')::oid)
    AND NOT pg_has_role(oid,(SELECT relowner FROM pg_class WHERE oid='public.audit_logs'::regclass),'USAGE')
  LOOP
    IF pg_has_role(r,'renote_audit_scheduler','MEMBER') OR pg_has_role(r,'renote_audit_purge_owner','MEMBER') THEN
      RAISE EXCEPTION 'Untrusted role must not reach audit maintenance roles';
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
    'renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL AND (has_function_privilege(r,fn,'EXECUTE')
      OR pg_has_role(r,'renote_audit_purge_owner','MEMBER') OR pg_has_role(r,'renote_audit_scheduler','MEMBER')) THEN
      RAISE EXCEPTION 'Application role must not reach audit maintenance';
    END IF;
  END LOOP;
  IF NOT has_function_privilege('renote_audit_scheduler',fn,'EXECUTE')
    OR has_table_privilege('renote_audit_scheduler','public.audit_logs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege('renote_audit_scheduler','public.audit_logs','SELECT,INSERT,UPDATE,REFERENCES')
    OR NOT has_table_privilege('renote_audit_purge_owner','public.audit_logs','DELETE')
    OR has_table_privilege('renote_audit_purge_owner','public.audit_logs','SELECT,INSERT,UPDATE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege('renote_audit_purge_owner','public.audit_logs','INSERT,UPDATE,REFERENCES')
    OR has_column_privilege('renote_audit_purge_owner','public.audit_logs','actor_user_id','SELECT')
    OR has_column_privilege('renote_audit_purge_owner','public.audit_logs','summary','SELECT') THEN
    RAISE EXCEPTION 'Audit maintenance table privileges do not match';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='actor_user_id' AND attnotnull)
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass
      AND conname='audit_logs_actor_user_fk' AND confrelid='public.users'::regclass AND confdeltype='n' AND convalidated) THEN
    RAISE EXCEPTION 'Audit withdrawal foreign key does not match';
  END IF;
END $audit_lifecycle$;

-- inactive request foundation must stay browser-context-only after re-hardening.
DO $bot_requests$
DECLARE r text; col text; guard text;
BEGIN
  IF to_regclass('public.bot_requests') IS NULL THEN RETURN; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL AND
      (has_any_column_privilege(r,'public.bot_requests','SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(r,'public.bot_requests','DELETE,TRUNCATE,TRIGGER')) THEN
      RAISE EXCEPTION '% has access to private Bot requests',r;
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    IF has_table_privilege(r,'public.bot_requests','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION '% has excess Bot request table privileges',r;
    END IF;
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid='public.bot_requests'::regclass AND attnum>0 AND NOT attisdropped LOOP
      -- owner review columns are writable only through the restrictive owner-browser branch and trigger.
      IF has_column_privilege(r,'public.bot_requests',col,'UPDATE') AND col NOT IN ('state','cancelled_at','completed_at','result_id','result_status','result_version',
        'owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id') THEN
        RAISE EXCEPTION '% can overwrite immutable request data',r;
      END IF;
      IF has_column_privilege(r,'public.bot_requests',col,'INSERT') AND col IN
        ('state','created_at','expires_at','cancelled_at','completed_at','result_id','result_status','result_version') THEN
        RAISE EXCEPTION '% can forge request outcome/time',r;
      END IF;
    END LOOP;
    FOREACH guard IN ARRAY ARRAY['browser','transition','source','connection'] LOOP
      IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
        AND policyname=r||'_requests_'||guard AND permissive='RESTRICTIVE') THEN
        RAISE EXCEPTION '% lacks restrictive request policy',r;
      END IF;
    END LOOP;
    IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
      AND policyname=r||'_requests_transition' AND permissive='RESTRICTIVE'
      AND with_check LIKE '%completed%' AND with_check LIKE '%expired%' AND with_check LIKE '%bot%'
      AND with_check NOT LIKE '%state=''pending''%') THEN
      RAISE EXCEPTION '% completion transition is not bot-only',r;
    END IF;
  END LOOP;
END $bot_requests$;
-- Muse exchange is optional on a base upgrade DB, but an installed extension must be complete.
DO $muse_mcp$
DECLARE r text; fn oid := to_regprocedure('public.prepare_bot_request_creation()');
BEGIN
  IF fn IS NULL AND NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.bot_requests')
    AND attname='requester_connection_id' AND NOT attisdropped) THEN RETURN; END IF;
  IF fn IS NULL OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=fn AND prosecdef AND pronargs=0
    AND prorettype='boolean'::regtype AND proconfig @> ARRAY['search_path=pg_catalog']::text[]) THEN
    RAISE EXCEPTION 'Muse request helper is missing or unsafe';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc h JOIN pg_roles r ON r.oid=h.proowner
    JOIN pg_class t ON t.oid=to_regclass('public.bot_requests')
    WHERE h.oid=fn AND NOT t.relforcerowsecurity AND (h.proowner=t.relowner OR r.rolbypassrls OR r.rolsuper)) THEN
    RAISE EXCEPTION 'Muse request helper owner cannot bypass the supported RLS boundary';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.bot_requests')
    AND conname='bot_requests_requester_check' AND convalidated AND position('source_snapshot' IN pg_get_constraintdef(oid))>0) THEN
    RAISE EXCEPTION 'Bot-created request attachment boundary is missing';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.oid=fn AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
    RAISE EXCEPTION 'PUBLIC can execute Muse request helper';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL AND has_function_privilege(r,fn,'EXECUTE') THEN
      RAISE EXCEPTION '% can execute private Muse request helper',r;
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    IF NOT has_function_privilege(r,fn,'EXECUTE')
      OR NOT has_column_privilege(r,'public.bot_requests','requester_connection_id','INSERT')
      OR has_column_privilege(r,'public.bot_requests','requester_connection_id','UPDATE')
      OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bot_requests'
        AND policyname=r||'_requests_requester' AND permissive='RESTRICTIVE' AND cmd='INSERT') THEN
      RAISE EXCEPTION '% Muse request privileges/policy drifted',r;
    END IF;
  END LOOP;
END $muse_mcp$;
SELECT 'security exposure check passed' AS status;


-- Private Document sheets keep an owner guard under standalone generic RLS reapplication.
DO $sheet_checks$
BEGIN
 IF to_regclass('public.document_sheets') IS NULL THEN RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.document_sheets'::regclass AND relrowsecurity AND relforcerowsecurity)
 OR NOT EXISTS(SELECT 1 FROM pg_policy WHERE polrelid='public.document_sheets'::regclass AND polname='sheet_owner_guard' AND NOT polpermissive AND polcmd='*') THEN
  RAISE EXCEPTION 'document_sheets requires forced owner-bound RLS';
 END IF;
 IF NOT has_table_privilege('renote_prod_workers_reader','public.document_sheets','SELECT')
 OR NOT has_table_privilege('renote_prod_workers_writer','public.document_sheets','SELECT')
 OR NOT has_column_privilege('renote_prod_workers_writer','public.document_sheets','data','UPDATE')
 OR NOT has_column_privilege('renote_prod_workers_writer','public.documents','content_format','INSERT')
 OR has_table_privilege('renote_prod_workers_writer','public.document_sheets','INSERT')
 OR has_table_privilege('renote_prod_workers_writer','public.document_sheets','UPDATE')
 OR has_table_privilege('renote_prod_workers_writer','public.document_sheets','DELETE')
 OR has_column_privilege('renote_prod_workers_writer','public.document_sheets','user_id','UPDATE')
 OR has_column_privilege('renote_prod_workers_writer','public.document_sheets','document_id','UPDATE')
 OR has_column_privilege('renote_prod_workers_writer','public.documents','content_format','UPDATE') THEN
  RAISE EXCEPTION 'document_sheets privileges must stay at the intended columns';
 END IF;
END $sheet_checks$;

-- style settings stay private even under repeated generic hardening.
DO $style$
DECLARE r text; fn regprocedure;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.bot_style_settings') AND relrowsecurity AND relforcerowsecurity)
    OR (SELECT count(*) FROM pg_policy WHERE polrelid=to_regclass('public.bot_style_settings') AND NOT polpermissive
      AND polname IN ('style_owner_guard','style_read_guard','style_insert_guard','style_update_guard','style_delete_guard'))<>5 THEN
    RAISE EXCEPTION 'bot_style_settings requires forced owner/actor RLS';
  END IF;
  FOREACH r IN ARRAY ARRAY['workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(r) IS NOT NULL AND has_any_column_privilege(r,'public.bot_style_settings','SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'reader can access bot_style_settings';
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    IF NOT has_table_privilege(r,'public.bot_style_settings','SELECT')
      OR NOT has_column_privilege(r,'public.bot_style_settings','style_document_id','UPDATE')
      OR NOT has_column_privilege(r,'public.bot_style_settings','metrics_sheet_id','UPDATE')
      OR has_column_privilege(r,'public.bot_style_settings','user_id','UPDATE')
      OR has_table_privilege(r,'public.bot_style_settings','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'style settings writer grants are not minimal';
    END IF;
  END LOOP;
  FOREACH fn IN ARRAY ARRAY[to_regprocedure('public.read_bot_style_feedback()'),to_regprocedure('public.read_bot_style_metrics()'),to_regprocedure('public.release_bot_style_reference()')] LOOP
    IF fn IS NULL OR NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles o ON o.oid=p.proowner WHERE p.oid=fn AND p.prosecdef
      AND (o.rolsuper OR o.rolbypassrls) AND p.proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']::text[]) THEN
      RAISE EXCEPTION 'style definer helper missing or unsafe search_path';
    END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
      IF to_regrole(r) IS NOT NULL AND has_function_privilege(r,fn,'EXECUTE') THEN RAISE EXCEPTION 'non-writer can execute style helper'; END IF;
    END LOOP;
  END LOOP;
END $style$;
