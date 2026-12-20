-- read-only readiness snapshot. Booleans only; does not enable BOT_REQUEST_OVERNIGHT_ENABLED.
WITH target AS (SELECT to_regclass('public.bot_requests') AS oid),
writers AS (SELECT rolname FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer'))
SELECT
  EXISTS(SELECT 1 FROM pg_constraint c, target t WHERE c.conrelid=t.oid AND c.conname='bot_requests_timing_check'
    AND c.convalidated AND position('''overnight''' IN pg_get_constraintdef(c.oid))>0
    AND position('''deadline''' IN pg_get_constraintdef(c.oid))>0) AS timing_ready,
  EXISTS(SELECT 1 FROM pg_constraint c, target t WHERE c.conrelid=t.oid AND c.conname='bot_requests_reply_mode_check'
    AND c.convalidated AND position('''overnight''' IN pg_get_constraintdef(c.oid))>0) AS reply_ready,
  EXISTS(SELECT 1 FROM pg_index i, target t WHERE i.indexrelid=to_regclass('public.bot_requests_pending_connection_idx')
    AND i.indrelid=t.oid AND i.indisunique AND i.indisvalid
    AND pg_get_expr(i.indpred,i.indrelid) LIKE '%pending%' AND pg_get_expr(i.indpred,i.indrelid) LIKE '%<>%overnight%') AS pending_limit_ready,
  EXISTS(SELECT 1 FROM pg_index i, target t WHERE i.indexrelid=to_regclass('public.bot_requests_overnight_queue_idx')
    AND i.indrelid=t.oid AND i.indisvalid AND pg_get_expr(i.indpred,i.indrelid) LIKE '%= ''overnight''%') AS queue_index_ready,
  CASE WHEN to_regprocedure('public.guard_bot_request_overnight_queue()') IS NULL THEN false ELSE
    EXISTS(SELECT 1 FROM pg_trigger g, target t WHERE g.tgrelid=t.oid AND g.tgname='bot_requests_overnight_queue_guard'
      AND g.tgenabled='O' AND g.tgfoid=to_regprocedure('public.guard_bot_request_overnight_queue()'))
    AND EXISTS(SELECT 1 FROM writers)
    AND NOT EXISTS(SELECT 1 FROM writers w WHERE NOT has_function_privilege(w.rolname,'public.guard_bot_request_overnight_queue()','EXECUTE'))
    AND NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
      AND has_function_privilege(r.oid,'public.guard_bot_request_overnight_queue()','EXECUTE')) END AS queue_guard_ready;
