-- Read only, run as the migration owner. All flags should be true.
WITH tables AS (
  SELECT oid,relname,relrowsecurity FROM pg_class WHERE relnamespace='public'::regnamespace
    AND relname IN ('context_index_jobs','context_index_links','context_index_progress')
), roles AS (
  SELECT oid,rolname IN ('renote_workers_writer','renote_prod_workers_writer') AS writer
  FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer',
    'anon','authenticated','service_role','workers_reader','renote_prod_workers_reader')
), expected(t,n) AS (
  VALUES ('documents','context_index_document'),('memos','context_index_memo'),('tasks','context_index_task'),
    ('bot_requests','context_index_result'),('withdrawn_users','context_index_withdraw'),('users','context_index_user')
)
SELECT
  (EXISTS (SELECT FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid='public.bot_requests'::regclass AND a.attname='context_delivery_tracked'
      AND a.attnotnull AND pg_get_expr(d.adbin,d.adrelid)='false')
   AND NOT EXISTS (SELECT FROM roles r WHERE
      has_column_privilege(r.oid,'public.bot_requests','context_delivery_tracked','INSERT')<>writer
      OR has_column_privilege(r.oid,'public.bot_requests','context_delivery_tracked','UPDATE'))) AS delivery_tracking_ready,
  (SELECT relrowsecurity AND EXISTS(SELECT FROM pg_policy WHERE polrelid=t.oid AND polname='request_guard' AND NOT polpermissive)
     AND NOT EXISTS (SELECT FROM roles r WHERE has_any_column_privilege(r.oid,t.oid,'SELECT,UPDATE,REFERENCES')
       OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')
       OR has_any_column_privilege(r.oid,t.oid,'INSERT')<>writer)
   FROM pg_class t WHERE t.oid='public.context_request_sources'::regclass) AS receipts_private,
  (SELECT count(*)=3 AND bool_and(relrowsecurity AND (SELECT count(*)=4 FROM pg_policy p
    WHERE p.polrelid=t.oid AND NOT p.polpermissive AND p.polname IN ('index_read','index_insert','index_update','index_delete')))
    FROM tables t) AS private_tables,
  NOT EXISTS (SELECT FROM roles r CROSS JOIN tables t WHERE NOT writer AND
    (has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER'))) AS api_and_readers_denied,
  NOT EXISTS (SELECT FROM roles r WHERE
    has_function_privilege(r.oid,'public.context_index_changed()','EXECUTE') OR
    has_function_privilege(r.oid,'public.context_index_change(bigint,text,bigint,boolean)','EXECUTE') OR
    has_function_privilege(r.oid,'public.context_source_document_visible(bigint,bigint,boolean)','EXECUTE')<>writer OR
    has_function_privilege(r.oid,'public.context_document_visible(bigint,bigint)','EXECUTE')<>writer OR
    has_function_privilege(r.oid,'public.context_task_visible(bigint,bigint)','EXECUTE')<>writer) AS helpers_private,
  (SELECT count(*)>0 AND bool_and(has_table_privilege(r.oid,t.oid,'SELECT')
    AND NOT has_table_privilege(r.oid,t.oid,'TRUNCATE,TRIGGER,REFERENCES')
    AND has_table_privilege(r.oid,t.oid,'DELETE')=(t.relname='context_index_jobs')
    AND has_column_privilege(r.oid,t.oid,a.attnum,'INSERT')=(t.relname='context_index_jobs'
      AND a.attname IN ('owner_id','kind','source_id','action'))
    AND has_column_privilege(r.oid,t.oid,a.attnum,'UPDATE')=((t.relname='context_index_jobs'
      AND a.attname IN ('action','state','lease','next_at','attempts','position','reserved','source_version','spans','failed_at','uncertain','written','rechecking','checked_through','deletion_pending'))
      OR (t.relname='context_index_progress' AND a.attname='last_id')))
    FROM roles r CROSS JOIN tables t JOIN pg_attribute a ON a.attrelid=t.oid
    WHERE writer AND a.attnum>0 AND NOT a.attisdropped) AS writer_ready,
  NOT EXISTS (SELECT FROM expected e WHERE NOT EXISTS (SELECT FROM pg_trigger
    WHERE tgrelid=('public.'||e.t)::regclass AND tgname=e.n AND tgenabled IN ('O','A')
      AND tgfoid='public.context_index_changed()'::regprocedure)) AS triggers_ready,
  (SELECT count(*)=2 FROM pg_trigger WHERE tgenabled IN ('O','A')
    AND tgfoid='public.clear_protected_content_copies()'::regprocedure
    AND (tgrelid,tgname) IN (('public.documents'::regclass,'clear_protected_document'),
      ('public.memos'::regclass,'clear_protected_memo'))) AS cleanup_preserved,
  (SELECT count(*)=3 AND bool_and(last_id BETWEEN 0 AND until_id) FROM public.context_index_progress) AS cursors_ready,
  NOT EXISTS (SELECT FROM public.bot_requests r WHERE r.state='pending' AND (
    (r.source_task_id IS NOT NULL AND NOT public.context_task_visible(r.user_id,r.source_task_id))
    OR (r.source_document_id IS NOT NULL AND NOT public.context_source_document_visible(r.user_id,r.source_document_id)))) AS pending_sources_visible,
  NOT EXISTS (SELECT FROM public.context_index_jobs j WHERE action='index' AND (
    (kind='document' AND NOT public.context_document_visible(owner_id,source_id)) OR
    (kind='task' AND NOT public.context_task_visible(owner_id,source_id)) OR
    (kind='memo' AND NOT EXISTS (SELECT FROM public.memos m WHERE m.id=j.source_id
      AND m.user_id=j.owner_id AND NOT m.protection_enabled)))) AS protected_sources_excluded;

-- Monitor backlog and terminal failures without exposing users, inputs or vector IDs.
SELECT action,count(*) FILTER (WHERE state='pending' AND NOT rechecking) AS pending,
  count(*) FILTER (WHERE state='pending' AND rechecking) AS periodic_rechecks,
  count(*) FILTER (WHERE state='pending' AND deletion_pending) AS awaiting_removal,
  max(clock_timestamp()-queued_at) FILTER (WHERE state='pending' AND NOT rechecking) AS oldest_pending,
  count(*) FILTER (WHERE state='failed') AS failed
FROM public.context_index_jobs WHERE state<>'ready' GROUP BY action ORDER BY action;
