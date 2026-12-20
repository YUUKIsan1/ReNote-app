-- Owner-only READ-ONLY readiness probe for . Outputs booleans, never row/credential values.
-- This verifies schema/privilege prerequisites, not the cron job or a real Bot write.
WITH objects AS (
  SELECT to_regclass('public.audit_logs') AS audit,
    to_regclass('public.bot_write_receipts') AS receipts,
    to_regrole('renote_prod_workers_writer') AS writer
)
SELECT
  (audit IS NOT NULL AND receipts IS NOT NULL AND writer IS NOT NULL) AS tables_ready,
  (EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=audit AND convalidated
      AND conname='audit_logs_bot_target_type_check' AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%project%')
    AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=audit AND convalidated
      AND conname='audit_logs_bot_payload_check' AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%target_unavailable%'
      AND pg_get_constraintdef(oid) LIKE '%denied%')) AS payload_checks_ready,
  (EXISTS(SELECT 1 FROM pg_class WHERE oid=audit AND relrowsecurity)
    AND EXISTS(SELECT 1 FROM pg_class WHERE oid=receipts AND relrowsecurity)) AS rls_ready,
  (EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='audit_logs'
      AND policyname='renote_prod_workers_writer_audit_insert' AND permissive='RESTRICTIVE'
      AND cmd='INSERT' AND 'renote_prod_workers_writer'=ANY(roles::text[]))
    AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='audit_logs'
      AND policyname='renote_prod_workers_writer_audit_write_actions' AND permissive='RESTRICTIVE'
      AND cmd='INSERT' AND 'renote_prod_workers_writer'=ANY(roles::text[]))
    AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bot_write_receipts'
      AND policyname='renote_prod_workers_writer_receipt_subject' AND permissive='RESTRICTIVE'
      AND cmd='ALL' AND 'renote_prod_workers_writer'=ANY(roles::text[]))) AS writer_policy_ready,
  coalesce((writer IS NOT NULL AND audit IS NOT NULL AND receipts IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['actor_user_id','action','target_type','target_id',
      'summary','request_id','source','result']) AS col(name)
      WHERE NOT has_column_privilege(writer,audit,col.name,'INSERT'))
    AND NOT has_any_column_privilege(writer,audit,'SELECT,UPDATE')
    AND NOT has_table_privilege(writer,audit,'DELETE,TRUNCATE')
    AND has_table_privilege(writer,receipts,'SELECT')
    AND has_column_privilege(writer,receipts,'request_id','INSERT')
    AND NOT has_any_column_privilege(writer,receipts,'UPDATE')
    AND NOT has_table_privilege(writer,receipts,'DELETE,TRUNCATE')),false) AS writer_privileges_ready,
  (EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=audit AND attname='actor_user_id'
      AND NOT attnotnull AND NOT attisdropped)
    AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=audit AND conname='audit_logs_actor_user_fk'
      AND convalidated AND contype='f' AND confdeltype='n' AND confrelid=to_regclass('public.users'))
    AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON p.proowner=r.oid
      WHERE p.oid=to_regprocedure('public.prune_audit_logs()') AND p.prosecdef
      AND r.rolname='renote_audit_purge_owner' AND NOT r.rolcanlogin AND NOT r.rolbypassrls AND NOT r.rolsuper)
    AND coalesce(has_function_privilege(to_regrole('renote_audit_scheduler'),
      to_regprocedure('public.prune_audit_logs()'),'EXECUTE'),false)) AS lifecycle_ready,
  (audit IS NOT NULL AND receipts IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN
      ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
      AND (has_any_column_privilege(r.oid,audit,'SELECT,INSERT,UPDATE')
        OR has_table_privilege(r.oid,audit,'DELETE,TRUNCATE')
        OR has_any_column_privilege(r.oid,receipts,'SELECT,INSERT,UPDATE')
        OR has_table_privilege(r.oid,receipts,'DELETE,TRUNCATE')))
    AND NOT EXISTS(SELECT 1 FROM pg_class c, LATERAL aclexplode(c.relacl) a
      WHERE c.oid IN(audit,receipts) AND a.grantee=0)
    AND NOT EXISTS(SELECT 1 FROM pg_attribute c, LATERAL aclexplode(c.attacl) a
      WHERE c.attrelid IN(audit,receipts) AND a.grantee=0)) AS api_access_blocked
FROM objects;
