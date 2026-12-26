BEGIN READ ONLY;
WITH expected AS (
  SELECT 'documents' AS rel, unnest(ARRAY['protection_enabled','excerpt_ciphertext','protection_key_version','protected_at']) AS col
  UNION ALL SELECT 'tasks', 'source_memo_text_redacted'
  UNION ALL SELECT 'memos', unnest(ARRAY['protection_enabled','protection_label','memo_text_ciphertext','protection_key_version','protected_at'])
)
SELECT rel, col, c.data_type, c.is_nullable, c.column_default, r.rolname,
  has_column_privilege(r.oid,t.oid,a.attnum,'UPDATE') AS can_update,
  has_column_privilege(r.oid,t.oid,a.attnum,'SELECT') AS can_read, t.relrowsecurity
FROM expected LEFT JOIN information_schema.columns c ON c.table_schema='public' AND c.table_name=rel AND c.column_name=col
JOIN pg_class t ON t.oid=to_regclass('public.'||rel)
LEFT JOIN pg_attribute a ON a.attrelid=t.oid AND a.attname=col
CROSS JOIN pg_roles r WHERE r.rolname IN ('anon','authenticated','renote_workers_writer','renote_prod_workers_writer')
ORDER BY rel,col,r.rolname;
SELECT conname,convalidated,pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid IN ('public.documents'::regclass,'public.memos'::regclass)
  AND conname IN ('documents_protection_check','memos_protection_check');
SELECT tgname,tgenabled FROM pg_trigger WHERE tgfoid='public.clear_protected_content_copies()'::regprocedure;
COMMIT;
