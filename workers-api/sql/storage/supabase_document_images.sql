-- Applied by AddDocumentImagesStorage when the database has Supabase Storage.
-- Safe to run again from the Supabase SQL editor.
-- パス: <auth.uid>/obsidian/<sha256>.<ext>。表示は公開 URL（このポリシーを通らない）。
-- 一覧・書き込み・削除は本人のパスだけ。UPDATE（上書き）は許可しない。

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('document-images', 'document-images', true, 5242880,
        ARRAY['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = true,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

-- 値を変えるときは document_images_quota_bytes と workers-api/src/import-quota.ts の imageBytes を合わせる。
-- NULL を返すと上限なし（サブスクで外すための入口。今は全員 20MB）。
CREATE OR REPLACE FUNCTION public.document_images_quota_bytes()
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT 20971520::bigint
$$;

-- 指定した利用者がこのバケットに保存した画像の合計バイト数。
-- 利用者本人（authenticated）は自分の分だけ（document_images_used_bytes()）、Workers は users.supabase_id で読む。
CREATE OR REPLACE FUNCTION public.document_images_used_bytes_for(owner_uid uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(SUM(COALESCE((o.metadata->>'size')::bigint, 0)), 0)::bigint
  FROM storage.objects o
  WHERE o.bucket_id = 'document-images'
    AND split_part(o.name, '/', 1) = owner_uid::text
$$;

CREATE OR REPLACE FUNCTION public.document_images_used_bytes()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.document_images_used_bytes_for((SELECT auth.uid()))
$$;

-- INSERT ポリシーから呼ぶ。同じ利用者の同時アップロードで上限を超えないよう、利用者ごとの
-- advisory lock（トランザクション終了まで）で直列にしてから合計を読む（review）。
-- VOLATILE な plpgsql なので、ロック取得後の SELECT は先に終わった同時アップロードの行も見える。
-- new_size（metadata.size）が分かるときは「合計＋今回 ≦ 上限」、分からないときは「既存の合計 < 上限」。
CREATE OR REPLACE FUNCTION public.document_images_can_insert(new_size bigint)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  owner_uid uuid := auth.uid();
  quota bigint := public.document_images_quota_bytes();
  used bigint;
BEGIN
  IF owner_uid IS NULL THEN
    RETURN false;
  END IF;
  IF quota IS NULL THEN
    RETURN true;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('document-images-quota:' || owner_uid::text, 0));
  used := public.document_images_used_bytes_for(owner_uid);
  IF new_size IS NULL THEN
    RETURN used < quota;
  END IF;
  RETURN used + new_size <= quota;
END;
$$;

REVOKE ALL ON FUNCTION public.document_images_quota_bytes() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.document_images_used_bytes() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.document_images_used_bytes_for(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.document_images_can_insert(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.document_images_quota_bytes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.document_images_used_bytes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.document_images_can_insert(bigint) TO authenticated;
-- Workers（Data API は停止中なので、残り容量は Workers が返す）。実在する環境のロールだけに付ける（review）。
-- 本番: renote_prod_workers_reader / renote_prod_workers_writer（workers-api/sql/grant-*-production.sql）
-- staging: workers_reader / workers_writer、ローカル・CI: renote_workers_reader / renote_workers_writer
DO $grant$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'renote_prod_workers_reader', 'renote_prod_workers_writer',
    'workers_reader', 'workers_writer',
    'renote_workers_reader', 'renote_workers_writer'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.document_images_used_bytes_for(uuid) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.document_images_quota_bytes() TO %I', role_name);
    END IF;
  END LOOP;
END
$grant$;

-- / 退会を始めた（または退会済みの）利用者は Storage に書き込めない。
-- 退会フローは最初に withdrawal_storage_cleanups へ記録してから Storage → DB → auth の順に消すので、
-- 記録後のアップロードは拒否され、取りこぼしが生まれない。退会処理と同じ advisory lock で直列化し、
-- 記録の commit 前に判定を通ったアップロードは、Storage 削除の一覧より前に確定する。
CREATE OR REPLACE FUNCTION public.storage_uploads_allowed()
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  owner_uid uuid := auth.uid();
  blocked boolean := false;
BEGIN
  IF owner_uid IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('storage-upload:' || owner_uid::text, 0));
  IF to_regclass('public.withdrawal_storage_cleanups') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.withdrawal_storage_cleanups WHERE supabase_id = $1)'
      INTO blocked USING owner_uid;
    IF blocked THEN RETURN false; END IF;
  END IF;
  IF to_regclass('public.withdrawn_users') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.withdrawn_users WHERE supabase_id = $1)'
      INTO blocked USING owner_uid;
    IF blocked THEN RETURN false; END IF;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.storage_uploads_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.storage_uploads_allowed() TO authenticated;

DROP POLICY IF EXISTS "Users upload their own document images" ON storage.objects;
CREATE POLICY "Users upload their own document images"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'document-images'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
  AND split_part(name, '/', 2) = 'obsidian'
  AND lower(name) ~ '^[0-9a-f-]{36}/obsidian/[0-9a-f]{64}\.(png|jpg|gif|webp)$'
  -- 退会を始めた利用者は書き込めない（）。
  AND public.storage_uploads_allowed()
  -- 容量の上限（利用者ごとに直列化して判定。サイズが分からないときは「既存の合計 < 上限」で1枚まで）。
  AND public.document_images_can_insert(NULLIF(metadata->>'size', '')::bigint)
);

DROP POLICY IF EXISTS "Users delete their own document images" ON storage.objects;
CREATE POLICY "Users delete their own document images"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'document-images'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
);

DROP POLICY IF EXISTS "Users read their own document image objects" ON storage.objects;
CREATE POLICY "Users read their own document image objects"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'document-images'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
);
