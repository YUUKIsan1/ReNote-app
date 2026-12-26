BEGIN READ ONLY;
SELECT column_name,data_type,is_nullable,identity_generation,column_default FROM information_schema.columns
 WHERE table_schema='public' AND table_name='document_revisions' ORDER BY ordinal_position;
SELECT conname,convalidated,pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.document_revisions'::regclass;
SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='document_revisions';
SELECT relrowsecurity,relforcerowsecurity,relacl FROM pg_class WHERE oid='public.document_revisions'::regclass;
SELECT policyname,permissive,roles,cmd,qual,with_check FROM pg_policies
 WHERE schemaname='public' AND tablename='document_revisions' ORDER BY policyname;
SELECT r.rolname,a.attname,
 has_column_privilege(r.oid,a.attrelid,a.attnum,'SELECT') AS can_read,
 has_column_privilege(r.oid,a.attrelid,a.attnum,'INSERT') AS can_insert,
 has_column_privilege(r.oid,a.attrelid,a.attnum,'UPDATE') AS can_update,
 has_table_privilege(r.oid,a.attrelid,'DELETE') AS can_delete
FROM pg_roles r CROSS JOIN pg_attribute a WHERE a.attrelid='public.document_revisions'::regclass
 AND a.attnum>0 AND NOT a.attisdropped AND r.rolname IN ('anon','authenticated','service_role','workers_reader',
 'renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer') ORDER BY r.rolname,a.attnum;
SELECT tgname,tgenabled,pg_get_triggerdef(t.oid),p.prosecdef,p.proconfig,p.proacl,pg_get_functiondef(p.oid)
FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal
 AND (t.tgrelid='public.document_revisions'::regclass OR (t.tgrelid='public.documents'::regclass AND tgname='clear_protected_document'));
COMMIT;
