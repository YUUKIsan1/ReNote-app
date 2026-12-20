-- read-only readiness booleans. No IDs, content or setting values.
WITH target AS (SELECT to_regclass('public.bot_style_settings') AS oid),
writers AS (SELECT rolname FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')),
helpers(name,fn,writer_exec) AS (VALUES
  ('feedback',to_regprocedure('public.read_bot_style_feedback()'),true),
  ('metrics',to_regprocedure('public.read_bot_style_metrics()'),true),
  ('release',to_regprocedure('public.release_bot_style_reference()'),false)),
helper_checks AS (SELECT h.name,
  (h.fn IS NOT NULL AND EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=h.fn AND p.prosecdef
    AND p.proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']::text[]
    AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))
    AND NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
      AND has_function_privilege(r.oid,h.fn,'EXECUTE'))
    AND EXISTS(SELECT 1 FROM writers)
    AND NOT EXISTS(SELECT 1 FROM writers w WHERE has_function_privilege(w.rolname,h.fn,'EXECUTE') IS DISTINCT FROM h.writer_exec)) AS ready
  FROM helpers h)
SELECT
  EXISTS(SELECT 1 FROM pg_class c,target t WHERE c.oid=t.oid AND c.relrowsecurity AND c.relforcerowsecurity) AS style_storage_ready,
  (SELECT count(*)=3 FROM pg_constraint c,target t WHERE c.conrelid=t.oid AND c.contype='f'
    AND ((c.confrelid=to_regclass('public.users') AND c.confdeltype='c')
      OR (c.confrelid=to_regclass('public.documents') AND c.confdeltype='n'))) AS style_foreign_keys_ready,
  (EXISTS(SELECT 1 FROM writers) AND NOT EXISTS(SELECT 1 FROM writers w,target t WHERE
    NOT has_table_privilege(w.rolname,t.oid,'SELECT')
    OR NOT has_column_privilege(w.rolname,t.oid,'style_document_id','UPDATE')
    OR NOT has_column_privilege(w.rolname,t.oid,'metrics_sheet_id','UPDATE')
    OR has_column_privilege(w.rolname,t.oid,'user_id','UPDATE')
    OR has_table_privilege(w.rolname,t.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER'))
    AND NOT EXISTS(SELECT 1 FROM pg_roles r,target t WHERE
      r.rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
      AND has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS style_grants_ready,
  (SELECT count(*)=5 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='bot_style_settings'
    AND p.permissive='RESTRICTIVE' AND p.policyname IN ('style_owner_guard','style_read_guard','style_insert_guard','style_update_guard','style_delete_guard')) AS style_policies_ready,
  (EXISTS(SELECT 1 FROM pg_trigger g,target t WHERE g.tgrelid=t.oid AND g.tgname='bot_style_settings_guard' AND g.tgenabled='O'
    AND g.tgfoid=to_regprocedure('public.guard_bot_style_settings()'))
    AND EXISTS(SELECT 1 FROM pg_trigger g WHERE g.tgrelid=to_regclass('public.documents') AND g.tgname='documents_release_bot_style'
      AND g.tgenabled='O' AND g.tgfoid=to_regprocedure('public.release_bot_style_reference()'))) AS style_guards_ready,
  (SELECT ready FROM helper_checks WHERE name='feedback') AS style_feedback_ready,
  (SELECT ready FROM helper_checks WHERE name='metrics') AS style_metrics_ready,
  (SELECT ready FROM helper_checks WHERE name='release') AS style_release_ready,
  (SELECT count(*)=3 AND coalesce(bool_and(r.rolsuper OR r.rolbypassrls),false)
    FROM helpers h JOIN pg_proc p ON p.oid=h.fn JOIN pg_roles r ON r.oid=p.proowner) AS style_definer_owners_ready;
