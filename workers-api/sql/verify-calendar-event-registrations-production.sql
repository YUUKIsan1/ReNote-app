-- Read-only metadata. Expect RLS, valid constraints and no API role access.
SELECT c.relrowsecurity AS rls_enabled, NOT EXISTS (
  SELECT FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role') AND
    (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_sequence_privilege(r.oid,'public.calendar_event_registrations_id_seq','SELECT,USAGE,UPDATE'))
) AS api_roles_denied FROM pg_class c WHERE c.oid='public.calendar_event_registrations'::regclass;

SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
 WHERE table_schema='public' AND table_name='calendar_events'
 AND column_name IN ('registration_enabled','public_slug','capacity','location','online_url');
SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint
 WHERE conrelid IN ('public.calendar_events'::regclass,'public.calendar_event_registrations'::regclass);
SELECT indisvalid, pg_get_indexdef(indexrelid) FROM pg_index
 WHERE indrelid='public.calendar_event_registrations'::regclass;
SELECT grantee,table_name,privilege_type,string_agg(column_name,',' ORDER BY column_name) AS columns
 FROM information_schema.column_privileges WHERE table_schema='public'
 AND table_name IN ('calendar_event_registrations','calendar_events')
 AND grantee IN ('workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer')
 GROUP BY grantee,table_name,privilege_type ORDER BY 1,2,3;
