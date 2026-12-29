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
    OR has_column_privilege(r.oid,t.oid,'subject','UPDATE')) AS private_grants
FROM pg_class t WHERE t.oid='public.bot_draft_checks'::regclass;
