-- Read only. Expect one row with all flags true.
WITH privileges AS (
  SELECT rolname, col,
    has_column_privilege(oid,'public.focus_sessions',col,'SELECT') AS readable,
    has_column_privilege(oid,'public.focus_sessions',col,'INSERT') AS insertable,
    has_column_privilege(oid,'public.focus_sessions',col,'UPDATE') AS updatable
  FROM pg_roles CROSS JOIN unnest(ARRAY['intention','completion_note','channel_log_hidden']) AS col
  WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer','workers_reader','renote_prod_workers_reader','anon','authenticated')
)
SELECT
  (SELECT count(*)=3 FROM information_schema.columns WHERE table_schema='public' AND table_name='focus_sessions'
    AND ((column_name IN ('intention','completion_note') AND data_type='text' AND is_nullable='YES')
      OR (column_name='channel_log_hidden' AND data_type='boolean' AND is_nullable='NO' AND column_default='false'))) AS columns_ready,
  (SELECT count(*)=2 FROM pg_constraint WHERE conrelid='public.focus_sessions'::regclass AND contype='c' AND convalidated
    AND conname IN ('focus_sessions_intention_check','focus_sessions_completion_note_check')) AS length_checks,
  (SELECT count(*)>0 AND bool_and(readable AND updatable AND insertable=(col='intention'))
    FROM privileges WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')) AS writers_ready,
  (SELECT count(*)>0 AND bool_and(readable AND NOT insertable AND NOT updatable)
    FROM privileges WHERE rolname IN ('workers_reader','renote_prod_workers_reader')) AS readers_ready,
  NOT EXISTS (SELECT FROM privileges WHERE rolname IN ('anon','authenticated') AND (readable OR insertable OR updatable)) AS api_roles_denied;
