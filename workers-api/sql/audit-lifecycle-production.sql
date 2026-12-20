-- owner-only audit lifecycle. Apply after create-bot-writes-production.sql.
-- Does not enable Bot writes or register a scheduler. Confirm orphan counts first.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $migration$
DECLARE r text; orphan_count bigint;
BEGIN
  IF NOT pg_has_role(current_user,(SELECT relowner FROM pg_class WHERE oid='public.audit_logs'::regclass),'USAGE')
    OR current_user IN ('renote_audit_purge_owner','renote_audit_scheduler') THEN
    RAISE EXCEPTION 'Audit lifecycle requires the protected table owner';
  END IF;
  SELECT count(*) INTO orphan_count FROM public.audit_logs a
    WHERE a.actor_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=a.actor_user_id);
  IF orphan_count > 1000 THEN
    RAISE EXCEPTION 'Audit lifecycle requires a bounded owner backfill';
  END IF;
  ALTER TABLE public.audit_logs ALTER COLUMN actor_user_id DROP NOT NULL;
  UPDATE public.audit_logs a SET actor_user_id=NULL
    WHERE a.actor_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=a.actor_user_id);
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND conname='audit_logs_actor_user_fk') THEN
    ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_actor_user_fk
      FOREIGN KEY(actor_user_id) REFERENCES public.users(id) ON DELETE SET NULL NOT VALID;
  END IF;
  ALTER TABLE public.audit_logs VALIDATE CONSTRAINT audit_logs_actor_user_fk;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.audit_logs'::regclass
    AND c.conname='audit_logs_actor_user_fk' AND c.contype='f' AND c.confrelid='public.users'::regclass
    AND c.confdeltype='n' AND c.convalidated
    AND c.conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='actor_user_id')]::smallint[]
    AND c.confkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.users'::regclass AND attname='id')]::smallint[]) THEN
    RAISE EXCEPTION 'Audit actor foreign key does not match';
  END IF;
  FOREACH r IN ARRAY ARRAY['renote_audit_purge_owner','renote_audit_scheduler'] LOOP
    IF to_regrole(r) IS NULL THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',r);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r AND
      (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls)) THEN
      RAISE EXCEPTION 'Audit maintenance role attributes do not match';
    END IF;
  END LOOP;
  -- A managed DB owner may have CREATEROLE without being a superuser. PG16
  -- role creators can initially hold ADMIN only, so make its maintenance
  -- ownership/SET capabilities explicit. This owner already controls all rows.
  IF NOT pg_has_role(current_user,'renote_audit_purge_owner','USAGE')
    OR NOT pg_has_role(current_user,'renote_audit_purge_owner','SET') THEN
    EXECUTE format('GRANT renote_audit_purge_owner TO %I WITH INHERIT TRUE,SET TRUE',current_user);
  END IF;
  IF NOT pg_has_role(current_user,'renote_audit_scheduler','SET') THEN
    EXECUTE format('GRANT renote_audit_scheduler TO %I WITH INHERIT FALSE,SET TRUE',current_user);
  END IF;
END $migration$;

GRANT USAGE ON SCHEMA public TO renote_audit_purge_owner,renote_audit_scheduler;
REVOKE ALL ON public.audit_logs FROM renote_audit_purge_owner,renote_audit_scheduler;
REVOKE ALL (id,occurred_at,actor_user_id,action,target_type,target_id,summary,request_id,source,result)
  ON public.audit_logs FROM renote_audit_purge_owner,renote_audit_scheduler;
GRANT SELECT(id,occurred_at),DELETE ON public.audit_logs TO renote_audit_purge_owner;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_purge_select ON public.audit_logs;
DROP POLICY IF EXISTS audit_purge_delete ON public.audit_logs;
CREATE POLICY audit_purge_select ON public.audit_logs FOR SELECT TO renote_audit_purge_owner USING(true);
CREATE POLICY audit_purge_delete ON public.audit_logs FOR DELETE TO renote_audit_purge_owner
  USING(occurred_at < clock_timestamp()-interval '365 days');

CREATE OR REPLACE FUNCTION public.prune_audit_logs()
RETURNS TABLE(deleted bigint,has_more boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
SET timezone = 'UTC'
SET lock_timeout = '2s'
AS $function$
DECLARE cutoff timestamptz := clock_timestamp()-interval '365 days';
BEGIN
  IF NOT pg_try_advisory_xact_lock(868365) THEN
    RAISE LOG 'audit_retention.busy';
    RETURN QUERY SELECT 0::bigint,true;
    RETURN;
  END IF;
  WITH expired AS (
    SELECT id FROM public.audit_logs WHERE occurred_at<cutoff ORDER BY occurred_at,id LIMIT 1000
  ), removed AS (
    DELETE FROM public.audit_logs a USING expired e WHERE a.id=e.id AND a.occurred_at<cutoff RETURNING 1
  ) SELECT count(*) INTO deleted FROM removed;
  SELECT EXISTS(SELECT 1 FROM public.audit_logs WHERE occurred_at<cutoff) INTO has_more;
  RAISE LOG 'audit_retention.completed deleted=% has_more=%',deleted,has_more;
  RETURN NEXT;
EXCEPTION WHEN OTHERS THEN
  RAISE LOG 'audit_retention.failed';
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='Audit retention failed';
END $function$;

-- Temporary schema CREATE is needed for ownership transfer on non-superuser
-- owner sessions. It is revoked in this same transaction, before visibility.
GRANT CREATE ON SCHEMA public TO renote_audit_purge_owner;
ALTER FUNCTION public.prune_audit_logs() OWNER TO renote_audit_purge_owner;
REVOKE CREATE ON SCHEMA public FROM renote_audit_purge_owner;
REVOKE ALL ON FUNCTION public.prune_audit_logs() FROM PUBLIC;
DO $permissions$
DECLARE r text; grantee oid;
BEGIN
  -- CREATE OR REPLACE retains old/default ACLs: remove every unexpected
  -- grantee, not just the app roles known to this repository.
  FOR grantee IN SELECT DISTINCT a.grantee FROM pg_proc p,
    LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.oid='public.prune_audit_logs()'::regprocedure
      AND a.grantee NOT IN (to_regrole('renote_audit_purge_owner')::oid,to_regrole('renote_audit_scheduler')::oid)
  LOOP
    IF grantee=0 THEN REVOKE ALL ON FUNCTION public.prune_audit_logs() FROM PUBLIC;
    ELSE EXECUTE format('REVOKE ALL ON FUNCTION public.prune_audit_logs() FROM %I',pg_get_userbyid(grantee)); END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
    'renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.prune_audit_logs() FROM %I',r);
      IF pg_has_role(r,'renote_audit_scheduler','MEMBER') OR pg_has_role(r,'renote_audit_purge_owner','MEMBER') THEN
        RAISE EXCEPTION 'Application role must not reach audit maintenance roles';
      END IF;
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
END $permissions$;
GRANT EXECUTE ON FUNCTION public.prune_audit_logs() TO renote_audit_scheduler;
COMMIT;
