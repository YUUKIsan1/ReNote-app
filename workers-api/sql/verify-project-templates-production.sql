-- Read only. Expect one row with all flags true.
WITH roles AS (
  SELECT rolname, has_table_privilege(oid,'public.project_templates','SELECT') AS readable,
    has_table_privilege(oid,'public.project_templates','DELETE') AS deletable,
    has_table_privilege(oid,'public.project_templates','TRUNCATE,TRIGGER,REFERENCES') AS extra,
    has_sequence_privilege(oid,'public.project_templates_id_seq','SELECT,USAGE,UPDATE') AS sequence_access,
    has_function_privilege(oid,'public.remove_protected_template_document()','EXECUTE') AS trigger_access,
    has_any_column_privilege(oid,'public.project_templates','SELECT,INSERT,UPDATE,REFERENCES') AS any_col,
    has_any_column_privilege(oid,'public.project_templates','INSERT,UPDATE') AS writable,
    (SELECT bool_and(
      has_column_privilege(r.oid,attrelid,attnum,'INSERT')=(attname NOT IN ('id','clone_count','created_at','updated_at'))
      AND has_column_privilege(r.oid,attrelid,attnum,'UPDATE')=(attname NOT IN ('id','user_id','source_project_id','public_slug','created_at')))
      FROM pg_attribute WHERE attrelid='public.project_templates'::regclass AND attnum>0 AND NOT attisdropped) AS column_grants,
    (SELECT count(*) FROM pg_policy WHERE polrelid='public.project_templates'::regclass AND r.oid=ANY(polroles)) AS policies
  FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
      'renote_workers_writer','renote_prod_workers_writer')
)
SELECT
  (SELECT count(*)=17 FROM information_schema.columns WHERE table_schema='public' AND table_name='project_templates'
    AND column_name IN ('id','user_id','source_project_id','public_slug','is_published','is_listed','clone_count','title','description',
      'category','tags','snapshot','source_document_ids','source_task_ids','published_at','created_at','updated_at')) AS columns_ready,
  (SELECT count(*) FILTER (WHERE contype='c')=8 AND bool_or(conname='project_templates_task_ids_check')
    AND bool_or(confrelid='public.projects'::regclass AND confdeltype='n')
    AND bool_or(confrelid='public.users'::regclass AND confdeltype='c')
    FROM pg_constraint WHERE conrelid='public.project_templates'::regclass AND convalidated) AS constraints_ready,
  (SELECT count(*) FILTER (WHERE indisunique)=3 AND bool_or(indexrelid='public.project_templates_user_idx'::regclass)
    FROM pg_index WHERE indrelid='public.project_templates'::regclass AND indisvalid) AS indexes_ready,
  (SELECT count(*)=2 FROM pg_index WHERE indrelid='public.project_templates'::regclass AND indisvalid
    AND indexrelid IN ('public.project_templates_gallery_new_idx'::regclass,'public.project_templates_gallery_popular_idx'::regclass)) AS gallery_indexes,
  EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.project_templates'::regclass AND tgenabled IN ('O','A')
    AND tgname='reset_template_listing' AND tgfoid='public.reset_template_listing()'::regprocedure) AS gallery_reset,
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.project_templates'::regclass) AS forced_rls,
  (SELECT count(*)>0 AND bool_and(readable AND deletable AND column_grants AND policies=4 AND NOT extra)
    FROM roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')) AS writers_ready,
  (SELECT count(*)>0 AND bool_and(readable AND NOT writable AND NOT deletable AND NOT extra AND policies=1)
    FROM roles WHERE rolname IN ('workers_reader','renote_prod_workers_reader')) AS readers_ready,
  NOT EXISTS (SELECT FROM roles WHERE rolname IN ('anon','authenticated','service_role')
    AND (any_col OR deletable OR extra OR sequence_access OR trigger_access OR policies>0)) AS api_roles_denied,
  EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.documents'::regclass AND tgenabled IN ('O','A')
    AND tgname='remove_protected_template_document' AND tgfoid='public.remove_protected_template_document()'::regprocedure
    AND pg_get_triggerdef(oid) LIKE '%AFTER UPDATE OF protection_enabled%') AS trigger_ready;
