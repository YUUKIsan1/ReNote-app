SELECT
  to_regclass('public.bot_refresh_reuse_outbox') IS NOT NULL AS outbox_ready,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.audit_logs_refresh_reuse_connection_unique')
    AND indisunique AND indisvalid) AS unique_ready,
  EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.flush_bot_refresh_reuse_audit(uuid)')
    AND prosecdef AND proowner=to_regrole('renote_bot_oauth_audit_owner')) AS function_ready,
  EXISTS(SELECT 1 FROM pg_roles WHERE rolname='renote_bot_oauth_audit_owner'
    AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit) AS role_ready,
  NOT EXISTS(
    SELECT 1 FROM pg_roles r WHERE r.rolname IN('renote_workers_writer','renote_prod_workers_writer')
    AND NOT EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='audit_logs'
      AND p.policyname=r.rolname||'_audit_write_actions' AND p.permissive='RESTRICTIVE' AND p.cmd='INSERT'
      AND r.rolname=ANY(p.roles::text[]))
  ) AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN('renote_workers_writer','renote_prod_workers_writer')) AS writer_policy_ready;
