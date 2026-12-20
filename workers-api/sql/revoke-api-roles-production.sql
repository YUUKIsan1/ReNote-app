-- 本番Supabase: PostgREST の API ロール（anon / authenticated / service_role）から
-- public schema の表・sequence・関数の権限を外す（手順6の前提）。
--   * anon keeps privileges on sequence public.documents_id_seq
--     （STG の bootstrap には sequence の REVOKE があるが、本番用 SQL に無かった）
--   * service_role keeps privileges on public.product_events
--     （enable-rls-production.sql は anon / authenticated だけ外していた）
--   * anon keeps EXECUTE on public.document_images_quota_bytes
-- 関数は anon と service_role だけから外す。authenticated には
-- backend/db/supabase_document_images.sql / supabase_avatars.sql が Storage の RLS 用に
-- 意図して EXECUTE を付けている（storage.objects の policy が利用者として呼ぶ）。
-- その許可リストは workers-api/sql/ci/security-exposure-check.sql の検査3にある。
-- Supabase SQL editor（postgres として実行）か、owner の管理接続で適用する。何度実行してもよい。
-- Workers のロール（renote_prod_workers_*）と PUBLIC の権限には触らない。

BEGIN;

-- 1. sequence（documents_id_seq など）。新しく作る sequence も同じ。
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;

-- 2. 表・view（product_events など）。service_role も含めて3ロールすべて。
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;

-- 3. 関数。anon と service_role だけ（authenticated の Storage RLS 用 GRANT は残す）。
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM anon, service_role;

-- PostgREST の schema cache を更新する（enable-rls-production.sql と同じ）。
NOTIFY pgrst, 'reload schema';

COMMIT;

-- 確認: workers-api/sql/ci/security-exposure-check.sql を最後まで実行し、
-- 'security exposure check passed' が返ること。
