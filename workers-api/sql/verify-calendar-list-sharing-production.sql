-- Read only. Expect both tables, RLS true, no API role access. No account or token values.
SELECT c.relname, c.relrowsecurity AS rls_enabled,
       NOT EXISTS (
         SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated')
           AND (has_table_privilege(oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             OR has_any_column_privilege(oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
       ) AS api_roles_denied,
       (SELECT count(*) FROM pg_constraint WHERE conrelid=c.oid AND contype='f' AND convalidated) = 2 AS both_fks,
       EXISTS (SELECT FROM pg_constraint WHERE conrelid=c.oid AND contype='p') AS primary_key,
       EXISTS (SELECT FROM pg_constraint WHERE conrelid=c.oid AND contype='u') AS unique_key
FROM pg_class c WHERE c.oid IN ('public.calendar_list_memberships'::regclass,'public.calendar_list_invites'::regclass);

-- Readers: SELECT only. Writers: SELECT, DELETE and column-level INSERT only.
SELECT c.relname, r.rolname, has_table_privilege(r.oid,c.oid,'SELECT') AS can_read,
       has_table_privilege(r.oid,c.oid,'DELETE') AS can_delete,
       has_any_column_privilege(r.oid,c.oid,'INSERT') AS can_insert,
       has_any_column_privilege(r.oid,c.oid,'UPDATE') AS can_update,
       has_column_privilege(r.oid,'public.calendar_events','meet_candidates','INSERT')
         AND has_column_privilege(r.oid,'public.calendar_events','meet_candidates','UPDATE')
         AND has_column_privilege(r.oid,'public.calendar_events','google_event_id','UPDATE') AS event_writer_ready
FROM pg_class c CROSS JOIN pg_roles r
WHERE c.oid IN ('public.calendar_list_memberships'::regclass,'public.calendar_list_invites'::regclass)
  AND r.rolname IN ('workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer');
