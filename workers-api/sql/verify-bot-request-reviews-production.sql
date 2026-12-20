-- read-only readiness snapshot. Booleans only; does not enable BOT_INBOX_ENABLED.
WITH target AS (SELECT to_regclass('public.bot_requests') AS oid),
writers AS (SELECT rolname FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')),
cols AS (SELECT unnest(ARRAY['owner_review','owner_reviewed_at','owner_review_note','owner_review_operation_id']) AS name)
SELECT
  ((SELECT count(*) FROM pg_attribute a, target t WHERE a.attrelid=t.oid AND NOT a.attisdropped
      AND a.attname IN (SELECT name FROM cols))=4
    AND EXISTS(SELECT 1 FROM pg_constraint c, target t WHERE c.conrelid=t.oid AND c.conname='bot_requests_owner_review_check'
      AND c.convalidated AND position('redo' IN pg_get_constraintdef(c.oid))>0)) AS review_storage_ready,
  EXISTS(SELECT 1 FROM pg_index i, target t WHERE i.indexrelid=to_regclass('public.bot_requests_owner_inbox_idx')
    AND i.indrelid=t.oid AND i.indisvalid AND pg_get_expr(i.indpred,i.indrelid) LIKE '%owner_review IS NULL%') AS inbox_index_ready,
  (EXISTS(SELECT 1 FROM writers) AND NOT EXISTS(SELECT 1 FROM writers w, target t, cols
      WHERE NOT has_column_privilege(w.rolname,t.oid,cols.name,'UPDATE'))
    AND NOT EXISTS(SELECT 1 FROM pg_roles r, target t, cols
      WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
        AND has_column_privilege(r.oid,t.oid,cols.name,'SELECT,INSERT,UPDATE,REFERENCES'))) AS review_grants_ready,
  (EXISTS(SELECT 1 FROM writers) AND NOT EXISTS(SELECT 1 FROM writers w WHERE NOT EXISTS(
      SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='bot_requests'
        AND p.policyname=w.rolname||'_requests_transition' AND p.permissive='RESTRICTIVE'
        AND p.qual LIKE '%owner_review IS NULL%' AND p.with_check LIKE '%owner_review IS NOT NULL%'
        AND p.with_check LIKE '%browser%')
      OR NOT EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='bot_requests'
        AND p.policyname=w.rolname||'_requests_browser' AND p.permissive='RESTRICTIVE'
        AND p.with_check LIKE '%owner_review IS NOT NULL%')
      OR NOT EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='bot_requests'
        AND p.policyname=w.rolname||'_requests_review' AND p.permissive='PERMISSIVE' AND p.cmd='UPDATE'
        AND p.qual LIKE '%owner_review IS NULL%'))) AS review_policy_ready,
  CASE WHEN to_regprocedure('public.guard_bot_request_review()') IS NULL THEN false ELSE
    EXISTS(SELECT 1 FROM pg_trigger g, target t WHERE g.tgrelid=t.oid AND g.tgname='bot_requests_review_guard'
      AND g.tgenabled='O' AND g.tgfoid=to_regprocedure('public.guard_bot_request_review()'))
    AND NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
      AND has_function_privilege(r.oid,'public.guard_bot_request_review()','EXECUTE')) END AS review_guard_ready;
