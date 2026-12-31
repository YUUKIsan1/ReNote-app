-- All values should be true. This reads the catalog only.
WITH roles AS (
  SELECT oid,rolname IN ('renote_workers_writer','renote_prod_workers_writer') AS writer
  FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer',
    'anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
), checks AS (
SELECT relrowsecurity AND EXISTS (SELECT FROM pg_policy WHERE polrelid=t.oid
  AND polname='usage_owner' AND NOT polpermissive) AS guarded,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid=t.oid AND confrelid='public.users'::regclass
    AND confdeltype='c') AS erased_with_owner,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid=t.oid AND contype='p'
    AND pg_get_constraintdef(oid)='PRIMARY KEY (user_id, day, kind)') AS unique_daily_key,
  (SELECT array_agg(attname::text ORDER BY attnum)=ARRAY['user_id','day','kind','calls','input_bytes','output_bytes','elapsed_ms']
    FROM pg_attribute WHERE attrelid=t.oid AND attnum>0 AND NOT attisdropped) AS totals_only,
  NOT EXISTS (SELECT FROM roles r WHERE has_table_privilege(r.oid,t.oid,'SELECT')<>writer
    OR has_any_column_privilege(r.oid,t.oid,'SELECT')<>writer
    OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES')
    OR EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped AND
      (has_column_privilege(r.oid,t.oid,a.attnum,'INSERT')<>writer OR
       has_column_privilege(r.oid,t.oid,a.attnum,'UPDATE')<>(writer AND a.attname IN ('calls','input_bytes','output_bytes','elapsed_ms'))))
    OR has_column_privilege(r.oid,'public.bot_draft_checks','usage_limited_on','UPDATE')<>writer) AS limited_grants
FROM pg_class t WHERE t.oid IN ('public.ai_usage_daily'::regclass,'public.ai_usage_request_pending'::regclass)
)
SELECT bool_and(guarded) AS guarded, bool_and(erased_with_owner) AS erased_with_owner,
  bool_and(unique_daily_key) AS unique_daily_key, bool_and(totals_only) AS totals_only,
  bool_and(limited_grants) AS limited_grants FROM checks;
