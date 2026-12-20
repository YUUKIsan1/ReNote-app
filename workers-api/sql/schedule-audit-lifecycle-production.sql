-- Owner-only, explicit opt-in AFTER lifecycle deployment and isolated QA.
-- Confirm the Supabase project in the SQL editor. Never install pg_cron here.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
DO $preflight$
BEGIN
  IF NOT pg_has_role(current_user,(SELECT relowner FROM pg_class WHERE oid='public.audit_logs'::regclass),'USAGE') THEN
    RAISE EXCEPTION 'Audit schedule requires the protected table owner';
  END IF;
  IF to_regrole('renote_audit_scheduler') IS NULL
    OR NOT pg_has_role(current_user,'renote_audit_scheduler','SET') THEN
    RAISE EXCEPTION 'Audit schedule owner cannot set scheduler role';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron')
    OR to_regprocedure('cron.schedule(text,text,text)') IS NULL
    OR coalesce(current_setting('cron.timezone',true),'') NOT IN ('GMT','UTC','Etc/UTC') THEN
    RAISE EXCEPTION 'Audit schedule requires verified pg_cron with UTC time';
  END IF;
  IF to_regprocedure('public.prune_audit_logs()') IS NULL
    OR NOT has_function_privilege('renote_audit_scheduler','public.prune_audit_logs()','EXECUTE') THEN
    RAISE EXCEPTION 'Audit lifecycle must be verified before scheduling';
  END IF;
END $preflight$;

DO $application_roles$
BEGIN
  -- STG need not contain production roles. Check each existing app role by OID
  -- rather than resolving an optional role name through pg_has_role(text,...).
  IF EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader',
      'renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer')
      AND (has_function_privilege(r.oid,'public.prune_audit_logs()','EXECUTE')
        OR pg_has_role(r.oid,'renote_audit_purge_owner','MEMBER')
        OR pg_has_role(r.oid,'renote_audit_scheduler','MEMBER'))
  ) THEN
    RAISE EXCEPTION 'Application role must not reach audit maintenance';
  END IF;
END $application_roles$;

-- The cron job belongs to this protected owner; its command immediately drops
-- to the dedicated NOLOGIN execution role. It carries no credential or actor ID.
-- pg_cron supplies the transaction. Explicit BEGIN/COMMIT breaks background
-- worker execution; SET LOCAL also works in libpq's implicit query transaction.
DO $schedule$
DECLARE v_job_id bigint;
BEGIN
  IF EXISTS(SELECT 1 FROM cron.job j WHERE j.jobname='renote-audit-retention-daily' AND j.username<>current_user) THEN
    RAISE EXCEPTION 'Audit schedule is already owned by another role';
  END IF;
  SELECT cron.schedule('renote-audit-retention-daily','17 0 * * *',
    'SET LOCAL ROLE renote_audit_scheduler; SET LOCAL statement_timeout=''10s''; SET LOCAL lock_timeout=''2s''; SELECT * FROM public.prune_audit_logs();') INTO v_job_id;
  IF NOT EXISTS(SELECT 1 FROM cron.job j WHERE j.jobid=v_job_id AND j.database=current_database() AND j.username=current_user AND j.active) THEN
    RAISE EXCEPTION 'Audit schedule target does not match';
  END IF;
END $schedule$;
COMMIT;
