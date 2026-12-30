-- All columns must be true. Does not read personal settings.
WITH roles AS (
  SELECT oid,rolname IN ('renote_workers_writer','renote_prod_workers_writer') AS writer
  FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer',
    'anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
)
SELECT relrowsecurity AND EXISTS (SELECT FROM pg_policy WHERE polrelid=t.oid
  AND polname='assistant_owner' AND NOT polpermissive) AS guarded,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid=t.oid AND confrelid='public.users'::regclass
    AND confdeltype='c') AS removes_setting,
  NOT EXISTS (SELECT FROM roles r WHERE has_table_privilege(r.oid,t.oid,'SELECT')<>writer
    OR has_any_column_privilege(r.oid,t.oid,'SELECT')<>writer
    OR has_column_privilege(r.oid,t.oid,'enabled','UPDATE')<>writer
    OR has_column_privilege(r.oid,t.oid,'version','UPDATE')<>writer
    OR has_column_privilege(r.oid,t.oid,'user_id','UPDATE')
    OR has_column_privilege(r.oid,t.oid,'user_id','INSERT')<>writer
    OR has_column_privilege(r.oid,t.oid,'enabled','INSERT')<>writer
    OR has_column_privilege(r.oid,t.oid,'version','INSERT')
    OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')) AS limited_grants,
  to_regprocedure('public.context_document_visible(bigint,bigint)') IS NOT NULL
    AND to_regprocedure('public.context_task_visible(bigint,bigint)') IS NOT NULL AS protection_ready
FROM pg_class t WHERE t.oid='public.app_ai_settings'::regclass;
