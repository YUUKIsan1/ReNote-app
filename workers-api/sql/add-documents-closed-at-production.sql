-- 背景: Render停止期間中に backend migration 20260927120000_add_closed_at_to_documents が
-- 本番DBへ適用されず、Workers の reader が参照する documents.closed_at が欠落し
-- SQLSTATE 42703 で一覧系APIが失敗していた。migration と同じ定義で列・indexを追加し、
-- writer の列単位権限（closed_at / ship_on）も揃える。冪等・末尾検証付き。
-- 型は正本（schema/baseline.sql、Rails の :datetime）と同じ timestamp(6) without time zone。
--   - timestamptz → timestamp(6): ALTER ... TYPE を1回だけ実行する（表の書き換えは1回。
--     index も同じ書き換えの中で作り直される）。値は UTC の時刻として写す。
--   - timestamp（精度なし）→ timestamp(6): PostgreSQL は書き換えなしで型の表記だけを変える。
--   - 既に timestamp(6) なら ALTER しない。
-- ALTER は documents に ACCESS EXCLUSIVE ロックを取るので、lock_timeout で待ちを短く切る
-- （取れなければ何も変えずに ROLLBACK される。アクセスの少ない時間に流し直す）。
-- statement_timeout は書き換えの上限。
-- 末尾で元migrationの version を schema_migrations に記録し、次回 db:migrate で
-- 同じ列の追加が duplicate_column(42701)とならないようにする。
-- 戻すとき: documents-closed-at-timestamptz-rollback.sql（これも表の書き換え1回）か PITR。
-- 深夜〜早朝（JST）に流す。流す前に documents の大きさ（pg_total_relation_size / 行数）を見て、
-- デプロイや db:migrate と重ならないことを確かめる。流した後は schema-fingerprint.sql を読み取り専用で

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS closed_at timestamp(6) without time zone;

-- 型の補正。精度まで format_type で判定する。
DO $$
DECLARE
  current_type text;
BEGIN
  SELECT format_type(a.atttypid, a.atttypmod) INTO current_type
  FROM pg_attribute a
  WHERE a.attrelid = 'public.documents'::regclass AND a.attname = 'closed_at' AND NOT a.attisdropped;
  IF current_type = 'timestamp(6) without time zone' THEN
    RETURN;
  ELSIF current_type LIKE 'timestamp% with time zone' THEN
    ALTER TABLE public.documents
      ALTER COLUMN closed_at TYPE timestamp(6) without time zone
      USING (closed_at AT TIME ZONE 'UTC');
  ELSIF current_type LIKE 'timestamp% without time zone' THEN
    ALTER TABLE public.documents
      ALTER COLUMN closed_at TYPE timestamp(6) without time zone;
  ELSE
    RAISE EXCEPTION 'public.documents.closed_at has unexpected type %', current_type;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS index_documents_on_user_id_and_closed_at
  ON public.documents (user_id, closed_at);

DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    GRANT INSERT (ship_on) ON TABLE public.documents TO renote_prod_workers_writer;
    GRANT UPDATE (closed_at, ship_on) ON TABLE public.documents TO renote_prod_workers_writer;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid = 'public.documents'::regclass AND a.attname = 'closed_at' AND NOT a.attisdropped
      AND format_type(a.atttypid, a.atttypmod) = 'timestamp(6) without time zone'
  ) THEN
    RAISE EXCEPTION 'public.documents.closed_at is missing or is not timestamp(6) without time zone';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'index_documents_on_user_id_and_closed_at'
  ) THEN
    RAISE EXCEPTION 'index_documents_on_user_id_and_closed_at is missing';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF NOT has_column_privilege('renote_prod_workers_writer', 'public.documents', 'ship_on', 'INSERT') THEN
      RAISE EXCEPTION 'worker writer is missing INSERT on public.documents.ship_on';
    END IF;
    IF NOT has_column_privilege('renote_prod_workers_writer', 'public.documents', 'closed_at', 'UPDATE') THEN
      RAISE EXCEPTION 'worker writer is missing UPDATE on public.documents.closed_at';
    END IF;
  END IF;
END $$;

-- 上の検証で定義が揃ったことを確認した後、元migrationの version を冪等に記録する。
-- 記録しないと次の db:migrate で add_column が duplicate_column(42701)で止まる。
DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version) VALUES ('20260927120000')
    ON CONFLICT (version) DO NOTHING;
    IF NOT EXISTS (
      SELECT 1 FROM public.schema_migrations WHERE version = '20260927120000'
    ) THEN
      RAISE EXCEPTION 'failed to record schema_migrations version 20260927120000';
    END IF;
  ELSE
    RAISE NOTICE 'public.schema_migrations does not exist; skipping migration version record';
  END IF;
END $$;

COMMIT;
