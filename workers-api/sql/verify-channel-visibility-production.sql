-- Read only. Expect one row with true in every column.
SELECT
  EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='channels'
    AND column_name='visibility' AND is_nullable='NO' AND column_default='''invite_only''::text') AS column_ready,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.channels'::regclass
    AND conname='channels_visibility_check' AND convalidated) AS values_limited,
  (SELECT count(*) > 0 AND bool_and(has_column_privilege(oid,'public.channels','visibility','INSERT')
      AND has_column_privilege(oid,'public.channels','visibility','UPDATE'))
    FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer')) AS writer_ready,
  (SELECT count(*) > 0 AND bool_and(has_column_privilege(oid,'public.channels','visibility','SELECT'))
    FROM pg_roles WHERE rolname IN ('workers_reader','renote_prod_workers_reader')) AS reader_ready,
  NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated')
    AND has_column_privilege(oid,'public.channels','visibility','SELECT,INSERT,UPDATE')) AS api_roles_denied;
