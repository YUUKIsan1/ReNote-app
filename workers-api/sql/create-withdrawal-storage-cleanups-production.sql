-- / 退会の開始記録テーブル。Idempotent（何度流してもよい）。
-- 適用順（すべて Workers のデプロイ前）:
--   1. このファイル
--   2. workers-api/sql/storage/supabase_avatars.sql          （storage_uploads_allowed() と書き込み拒否つきポリシー）
--   3. workers-api/sql/storage/supabase_document_images.sql  （同上）
-- 退会フローは最初にこの表へ記録し、以後その uid の document-images / avatars への INSERT/UPDATE を拒否する。
--     renote_workers_writer_all と同じ中身の renote_prod_workers_writer_all が重複して付き、
--   - STG の renote_workers_writer 向けの名前 renote_workers_writer_all は、auto-RLS が
--     renote_prod_workers_writer 向けに作った policy と名前が衝突して作られなかった
--     （NOT EXISTS の判定が名前だけを見ていたため）。STG の writer は GRANT はあるが policy が無いので、
--     RLS でこの表の行を読み書きできない。
-- 今の版は、正本（schema fingerprint / enable-rls-production.sql）と同じく
-- renote_workers_writer_all（TO renote_prod_workers_writer）だけを、無いときに作る。
-- STG の writer 用の policy は作らない。本番と STG は同じ DB で、STG の writer は users / tasks などの
-- 表を新しく作ったときだけ、default privileges が reader に付ける SELECT を外す
-- （Worker はこの表を writer でしか使わない）。既にある表の reader の権限や、旧版が作った
-- policy はこのファイルでは変えない。直すのは withdrawal-storage-cleanups-align-production.sql。
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- 表をこの実行で新しく作るかどうかを、トランザクション内だけの設定に覚えておく。
SELECT set_config('renote.withdrawal_storage_cleanups_created',
  (to_regclass('public.withdrawal_storage_cleanups') IS NULL)::text, true);

CREATE TABLE IF NOT EXISTS public.withdrawal_storage_cleanups (
  supabase_id uuid PRIMARY KEY,
  withdrawn_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attempts integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  attempt_id uuid,
  lease_until timestamptz
);

-- 同じ subject の退会を 1 本ずつにする試行 ID とリース期限（review）。
ALTER TABLE public.withdrawal_storage_cleanups ADD COLUMN IF NOT EXISTS attempt_id uuid;
ALTER TABLE public.withdrawal_storage_cleanups ADD COLUMN IF NOT EXISTS lease_until timestamptz;

-- 旧版（途中）で追加した列。今の設計では使わない。
ALTER TABLE public.withdrawal_storage_cleanups DROP COLUMN IF EXISTS auth_deleted_at;

ALTER TABLE public.withdrawal_storage_cleanups ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.withdrawal_storage_cleanups FROM %I', r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer', 'renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.withdrawal_storage_cleanups TO %I', r);
    END IF;
  END LOOP;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'withdrawal_storage_cleanups' AND policyname = 'renote_workers_writer_all'
  ) THEN
    CREATE POLICY renote_workers_writer_all ON public.withdrawal_storage_cleanups
      FOR ALL TO renote_prod_workers_writer USING (true) WITH CHECK (true);
  END IF;
  IF to_regrole('renote_prod_workers_reader') IS NOT NULL
     AND current_setting('renote.withdrawal_storage_cleanups_created') = 'true' THEN
    REVOKE ALL ON TABLE public.withdrawal_storage_cleanups FROM renote_prod_workers_reader;
  END IF;
END $$;

-- 作っていないこと（既にある分は align ファイルで消す）。
DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT has_table_privilege('renote_prod_workers_writer', 'public.withdrawal_storage_cleanups', 'DELETE') THEN
      RAISE EXCEPTION 'worker writer is missing DELETE on public.withdrawal_storage_cleanups';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'withdrawal_storage_cleanups'
        AND permissive = 'PERMISSIVE' AND cmd = 'ALL' AND roles @> ARRAY['renote_prod_workers_writer']::name[]
    ) THEN
      RAISE EXCEPTION 'worker writer has no permissive policy on public.withdrawal_storage_cleanups';
    END IF;
  END IF;
  IF current_setting('renote.withdrawal_storage_cleanups_created') = 'true' AND EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'withdrawal_storage_cleanups'
      AND policyname = 'renote_prod_workers_writer_all'
  ) THEN
    RAISE EXCEPTION 'renote_prod_workers_writer_all must not be created';
  END IF;
END $$;

COMMIT;

-- Verify:
--   SELECT has_table_privilege('renote_prod_workers_writer', 'public.withdrawal_storage_cleanups', 'DELETE');  -- true
--   SELECT has_table_privilege('authenticated', 'public.withdrawal_storage_cleanups', 'SELECT');              -- false
--   SELECT has_table_privilege('renote_prod_workers_reader', 'public.withdrawal_storage_cleanups', 'SELECT'); -- false（align 適用後）
