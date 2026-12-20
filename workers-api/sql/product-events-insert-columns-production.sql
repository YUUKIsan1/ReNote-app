-- 表単位の INSERT を持ったまま。正本（grant-writer-production.sql / schema fingerprint）は
--   INSERT (user_id, anonymous_id, event_name, occurred_at, surface, properties, created_at)
-- の列単位だけ。grant-writer-production.sql は列単位を足すだけで表単位を外さないため、このファイルで直す。
-- Worker が書く列は src/events.ts の INSERT_PRODUCT_EVENT_SQL（created_at 以外の6列。created_at は
-- DEFAULT）で、7列の部分集合。id は bigserial の DEFAULT（sequence の USAGE は既存のまま）。
-- 触らないもの: SELECT、移行期間用の UPDATE(user_id, anonymous_id)（外すのは
-- product-events-column-update-revoke-production.sql の役目）、sequence、policy、STG の role。
-- 冪等: 何度流しても同じ状態になる。末尾で検証し、満たさなければ ROLLBACK される。
-- 適用後は create-product-events-production.sql の旧版を流さない（このPRで同ファイルも列単位に直した）。
-- 戻すとき: product-events-insert-columns-rollback.sql（表単位の INSERT を付け直す）。
-- → withdrawal-storage-cleanups-align-production.sql（同じ作業枠）→ add-documents-closed-at-production.sql（最後に単独）。

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.product_events') IS NULL THEN
    RAISE EXCEPTION 'public.product_events is missing; apply create-product-events-production.sql first';
  END IF;
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    -- 表単位の REVOKE は同じ種類の列単位の権限も外すので、REVOKE の後に7列を付け直す。
    REVOKE INSERT ON TABLE public.product_events FROM renote_prod_workers_writer;
    GRANT INSERT (user_id, anonymous_id, event_name, occurred_at, surface, properties, created_at)
      ON TABLE public.product_events TO renote_prod_workers_writer;
  END IF;
END $$;

-- 検証: 表単位の INSERT が無く、7列だけに INSERT がある（id には無い）。SELECT は残っている。
DO $$
DECLARE
  col text;
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
    WHERE c.oid = 'public.product_events'::regclass
      AND a.grantee = 'renote_prod_workers_writer'::regrole AND a.privilege_type = 'INSERT'
  ) THEN
    RAISE EXCEPTION 'worker writer still holds table-level INSERT on public.product_events';
  END IF;
  FOREACH col IN ARRAY ARRAY['user_id', 'anonymous_id', 'event_name', 'occurred_at', 'surface', 'properties', 'created_at'] LOOP
    IF NOT has_column_privilege('renote_prod_workers_writer', 'public.product_events', col, 'INSERT') THEN
      RAISE EXCEPTION 'worker writer is missing INSERT(%) on public.product_events', col;
    END IF;
  END LOOP;
  IF has_column_privilege('renote_prod_workers_writer', 'public.product_events', 'id', 'INSERT') THEN
    RAISE EXCEPTION 'worker writer must not INSERT public.product_events.id';
  END IF;
  IF NOT has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'SELECT') THEN
    RAISE EXCEPTION 'worker writer lost SELECT on public.product_events';
  END IF;
  IF has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'UPDATE')
     OR has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'DELETE') THEN
    RAISE EXCEPTION 'worker writer unexpectedly has table-level UPDATE/DELETE on public.product_events';
  END IF;
END $$;

COMMIT;
