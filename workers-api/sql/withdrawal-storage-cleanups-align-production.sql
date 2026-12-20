-- 本番にだけあるもの:
--   1. permissive policy renote_prod_workers_writer_all（TO renote_prod_workers_writer, USING/CHECK true）
--      … create-withdrawal-storage-cleanups-production.sql の旧版が作った。auto-RLS の
--        renote_workers_writer_all と同じ role・同じ中身なので、消しても writer の効き目は変わらない。
--   2. renote_prod_workers_reader の SELECT … 表を作ったときの default privileges 由来。
--      Worker がこの表を使うのは writer の接続（HYPERDRIVE_WRITER）だけ
--      （src/account-writes.ts、src/withdrawal-storage-cleanup.ts、src/bot-connections.ts の accountContext）。
-- このファイルは 1 を DROP し、2 を REVOKE して、末尾で検証する。冪等（何度流しても同じ）。
-- 安全のため、renote_workers_writer_all（TO renote_prod_workers_writer, ALL, true/true）が
-- そのとおりにあることを先に確かめ、無い・中身が違うときは何も変えずに止まる。
-- 触らないもの: renote_workers_reader_select policy（正本にもある。GRANT が無いので効かない）、
-- STG の role（renote_workers_writer / workers_reader）の GRANT と policy、他の表。
-- 本番と STG は同じ DB なので、このファイルの変更は STG から見ても同じ。ただし STG の role の状態は変えない。
-- 補足: STG の renote_workers_writer はこの表に GRANT（SELECT/INSERT/UPDATE/DELETE）はあるが、
-- permissive policy が無いので、今も RLS で行を読み書きできない（旧版 create ファイルの名前衝突。
-- create-withdrawal-storage-cleanups-production.sql の冒頭を参照）。このファイルはそれを直さない。
-- → add-documents-closed-at-production.sql。3-2 と同じ作業枠で、3-2 の後に流す。
-- 戻すとき: withdrawal-storage-cleanups-align-rollback.sql。

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.withdrawal_storage_cleanups') IS NULL THEN
    RAISE EXCEPTION 'public.withdrawal_storage_cleanups is missing';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'withdrawal_storage_cleanups'
        AND policyname = 'renote_workers_writer_all' AND permissive = 'PERMISSIVE' AND cmd = 'ALL'
        AND roles = ARRAY['renote_prod_workers_writer']::name[] AND qual = 'true' AND with_check = 'true'
    ) THEN
      RAISE EXCEPTION 'renote_workers_writer_all (FOR ALL TO renote_prod_workers_writer USING true WITH CHECK true) is missing or differs; not dropping the duplicate';
    END IF;
    DROP POLICY IF EXISTS renote_prod_workers_writer_all ON public.withdrawal_storage_cleanups;
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.withdrawal_storage_cleanups FROM renote_prod_workers_reader;
  END IF;
END $$;

DO $$
DECLARE
  r text;
  p text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'withdrawal_storage_cleanups'
      AND policyname = 'renote_prod_workers_writer_all'
  ) THEN
    RAISE EXCEPTION 'renote_prod_workers_writer_all still exists on public.withdrawal_storage_cleanups';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
      IF NOT has_table_privilege('renote_prod_workers_writer', 'public.withdrawal_storage_cleanups', p) THEN
        RAISE EXCEPTION 'worker writer is missing % on public.withdrawal_storage_cleanups', p;
      END IF;
    END LOOP;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'withdrawal_storage_cleanups'
        AND policyname = 'renote_workers_writer_all' AND roles = ARRAY['renote_prod_workers_writer']::name[]
    ) THEN
      RAISE EXCEPTION 'worker writer lost its permissive policy on public.withdrawal_storage_cleanups';
    END IF;
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL
     AND has_any_column_privilege('renote_prod_workers_reader', 'public.withdrawal_storage_cleanups', 'SELECT') THEN
    RAISE EXCEPTION 'worker reader still holds SELECT on public.withdrawal_storage_cleanups';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(r) IS NOT NULL
       AND has_any_column_privilege(r, 'public.withdrawal_storage_cleanups', 'SELECT, INSERT, UPDATE, REFERENCES') THEN
      RAISE EXCEPTION 'API role % holds privileges on public.withdrawal_storage_cleanups', r;
    END IF;
  END LOOP;
END $$;

COMMIT;
