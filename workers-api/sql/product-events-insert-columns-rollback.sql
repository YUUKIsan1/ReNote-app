-- 列単位の7列の INSERT は表単位に含まれるので、そのまま残しても動きは変わらない。
-- CI の upgrade 検査では流さない（ファイル名が -production.sql ではない）。冪等。

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    GRANT INSERT ON TABLE public.product_events TO renote_prod_workers_writer;
    IF NOT has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'INSERT') THEN
      RAISE EXCEPTION 'failed to restore table-level INSERT on public.product_events';
    END IF;
  END IF;
END $$;

COMMIT;
