-- Read-only readiness snapshot. Values are booleans only; does not enable the feature.
WITH target AS (SELECT to_regclass('public.bot_requests') AS oid),
writers AS (SELECT rolname FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer'))
SELECT
  (t.oid IS NOT NULL) AS table_ready,
  coalesce((SELECT relrowsecurity FROM pg_class WHERE oid=t.oid),false) AS rls_ready,
  (t.oid IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
      AND (has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')))) AS private_grants_ready,
  (t.oid IS NOT NULL AND EXISTS(SELECT 1 FROM writers) AND NOT EXISTS(
    SELECT 1 FROM writers w CROSS JOIN unnest(ARRAY['browser','transition','source','connection']) g(name)
      WHERE NOT EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='bot_requests'
        AND p.policyname=w.rolname||'_requests_'||g.name AND p.permissive='RESTRICTIVE'))) AS restrictive_policies_ready,
  (t.oid IS NOT NULL AND EXISTS(SELECT 1 FROM writers) AND NOT EXISTS(
    SELECT 1 FROM writers w WHERE NOT has_table_privilege(w.rolname,t.oid,'SELECT')
      OR NOT has_column_privilege(w.rolname,t.oid,'instruction','INSERT')
      OR NOT has_column_privilege(w.rolname,t.oid,'state','UPDATE')
      OR NOT has_column_privilege(w.rolname,t.oid,'cancelled_at','UPDATE')
      OR NOT has_column_privilege(w.rolname,t.oid,'completed_at','UPDATE')
      OR NOT has_column_privilege(w.rolname,t.oid,'result_id','UPDATE')
      OR NOT has_column_privilege(w.rolname,t.oid,'result_status','UPDATE')
      OR NOT has_column_privilege(w.rolname,t.oid,'result_version','UPDATE')
      OR has_table_privilege(w.rolname,t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped AND
        ((a.attname NOT IN ('state','cancelled_at','completed_at','result_id','result_status','result_version','owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id') AND has_column_privilege(w.rolname,t.oid,a.attname,'UPDATE'))
          OR (a.attname IN ('state','created_at','expires_at','cancelled_at','completed_at','result_id','result_status','result_version')
            AND has_column_privilege(w.rolname,t.oid,a.attname,'INSERT')))))) AS writer_permissions_ready,
  ((SELECT count(*) FROM pg_constraint c WHERE c.conrelid=t.oid AND c.contype='f' AND c.confdeltype='c' AND c.convalidated
      AND c.confrelid IN (to_regclass('public.users'),to_regclass('public.bot_connections'),to_regclass('public.tasks'),to_regclass('public.documents'),to_regclass('public.projects')))=5) AS deletion_links_ready,
  EXISTS(SELECT 1 FROM pg_index i WHERE i.indexrelid=to_regclass('public.bot_requests_pending_connection_idx')
    AND i.indrelid=t.oid AND i.indisunique AND i.indisvalid AND pg_get_expr(i.indpred,i.indrelid) LIKE '%pending%') AS pending_limit_ready,
  EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=to_regclass('public.bot_connections')
    AND c.conname='bot_connections_scopes_check' AND c.convalidated
    AND position('bot_requests:read' IN pg_get_constraintdef(c.oid))>0) AS scope_storage_ready,
  (t.oid IS NOT NULL AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='bot_requests_outcome_check' AND c.conrelid=t.oid
      AND c.convalidated AND position('expired' IN pg_get_constraintdef(c.oid))>0)
    AND EXISTS(SELECT 1 FROM writers w JOIN pg_policies p ON p.policyname=w.rolname||'_requests_transition'
      WHERE p.permissive='RESTRICTIVE' AND p.with_check LIKE '%completed%' AND p.with_check LIKE '%expired%' AND p.with_check LIKE '%bot%')) AS completion_ready,
  COALESCE((
    SELECT p.prosecdef
      AND EXISTS (SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=pg_catalog, public%')
      AND EXISTS (SELECT 1 FROM writers)
      AND NOT EXISTS (
        SELECT 1 FROM writers w
        WHERE NOT has_function_privilege(w.rolname, p.oid, 'EXECUTE')
           OR has_table_privilege(w.rolname, 'public.bot_requests', 'DELETE'))
      AND NOT EXISTS (
        SELECT 1 FROM pg_roles r
        WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
          AND has_function_privilege(r.oid, p.oid, 'EXECUTE'))
    FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.prune_bot_requests(timestamptz)')
  ), false) AS retention_ready
FROM target t;
