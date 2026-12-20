-- Read only. Expect two nullable bigint columns, validated FKs with SET NULL,
-- a validated exclusive-target check and two valid partial indexes.
SELECT attname, format_type(atttypid,atttypmod) AS column_type, NOT attnotnull AS nullable
FROM pg_attribute WHERE attrelid='public.memos'::regclass AND NOT attisdropped
  AND attname IN ('calendar_list_id','calendar_event_id');
SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
FROM pg_constraint WHERE conrelid='public.memos'::regclass
  AND conname IN ('memos_calendar_list_fk','memos_calendar_event_fk','memos_one_calendar_target');
SELECT indisvalid, pg_get_indexdef(indexrelid) AS definition FROM pg_index
WHERE indrelid='public.memos'::regclass AND indexrelid IN
  (to_regclass('public.memos_by_calendar_list'),to_regclass('public.memos_by_calendar_event'));
-- Only Workers writers may insert both keys and move list notes. API roles have no access.
SELECT r.rolname, c.relrowsecurity AS rls_enabled,
  has_column_privilege(r.oid,c.oid,a.attnum,'SELECT') AS can_read,
  a.attname, has_column_privilege(r.oid,c.oid,a.attnum,'INSERT') AS can_insert,
  has_column_privilege(r.oid,c.oid,a.attnum,'UPDATE') AS can_update,
  has_table_privilege(r.oid,c.oid,'DELETE') AS can_delete
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
WHERE c.oid='public.memos'::regclass AND a.attname IN ('calendar_list_id','calendar_event_id')
  AND r.rolname IN ('anon','authenticated','renote_workers_writer','renote_prod_workers_writer')
ORDER BY r.rolname,a.attname;
