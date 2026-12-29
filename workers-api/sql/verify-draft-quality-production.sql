-- Run as migration owner. All values must be true.
WITH roles AS (
  SELECT oid,rolname IN ('renote_workers_writer','renote_prod_workers_writer') AS writer
  FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer',
    'anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
)
SELECT relrowsecurity AND EXISTS (SELECT FROM pg_policy WHERE polrelid=t.oid
    AND polname='draft_boundary' AND NOT polpermissive) AS guarded,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid=t.oid AND confrelid='public.bot_requests'::regclass
    AND confdeltype='c') AS prunes_with_request,
  to_regclass('public.draft_checks_due') IS NOT NULL AS dispatch_ready,
  NOT EXISTS (SELECT FROM roles r WHERE has_any_column_privilege(r.oid,t.oid,'SELECT')<>writer
    OR has_any_column_privilege(r.oid,t.oid,'UPDATE')<>writer
    OR has_any_column_privilege(r.oid,t.oid,'INSERT')<>writer
    OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')
    OR has_column_privilege(r.oid,t.oid,'connection_id','UPDATE')
    OR has_column_privilege(r.oid,t.oid,'request_id','UPDATE')
    OR has_column_privilege(r.oid,t.oid,'subject','UPDATE')) AS private_grants,
  (SELECT relrowsecurity AND EXISTS(SELECT FROM pg_policy WHERE polrelid=d.oid
    AND polname='delivery_boundary' AND NOT polpermissive)
    AND NOT EXISTS (SELECT FROM roles r WHERE has_any_column_privilege(r.oid,d.oid,'SELECT')<>writer
      OR has_any_column_privilege(r.oid,d.oid,'INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r.oid,d.oid,'DELETE,TRUNCATE,TRIGGER')
      OR has_column_privilege(r.oid,'public.bot_requests','source_attachment','INSERT')<>writer
      OR has_column_privilege(r.oid,'public.bot_requests','source_attachment','UPDATE')
      OR has_function_privilege(r.oid,'public.count_draft_deliveries()','EXECUTE'))
    FROM pg_class d WHERE d.oid='public.bot_draft_deliveries'::regclass) AS private_delivery_totals,
  (SELECT count(*)=2 FROM pg_trigger WHERE tgfoid='public.count_draft_deliveries()'::regprocedure
    AND tgenabled='O' AND ((tgrelid='public.bot_requests'::regclass AND tgname='draft_delivery_start')
      OR (tgrelid='public.context_request_sources'::regclass AND tgname='draft_delivery_count'))) AS delivery_triggers
FROM pg_class t WHERE t.oid='public.bot_draft_checks'::regclass;
