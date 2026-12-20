-- 重複 policy は renote_workers_writer_all と同じ中身なので、戻す必要があるのは原則 reader の SELECT だけ。
-- CI の upgrade 検査では流さない（ファイル名が -production.sql ではない）。冪等。

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'withdrawal_storage_cleanups'
      AND policyname = 'renote_prod_workers_writer_all'
  ) THEN
    CREATE POLICY renote_prod_workers_writer_all ON public.withdrawal_storage_cleanups
      FOR ALL TO renote_prod_workers_writer USING (true) WITH CHECK (true);
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
    GRANT SELECT ON TABLE public.withdrawal_storage_cleanups TO renote_prod_workers_reader;
  END IF;
END $$;

COMMIT;
