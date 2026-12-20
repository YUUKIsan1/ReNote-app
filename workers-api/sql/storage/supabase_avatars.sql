-- Applied by AddAvatarStoragePolicies when the database has Supabase Storage.
-- Safe to run again from the Supabase SQL editor.

INSERT INTO storage.buckets (id, name, public)
VALUES ('avatars', 'avatars', true)
ON CONFLICT (id) DO UPDATE
SET public = true;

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

DROP POLICY IF EXISTS "Users upload their own avatar" ON storage.objects;
CREATE POLICY "Users upload their own avatar"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
  AND public.storage_uploads_allowed()
);

DROP POLICY IF EXISTS "Users update their own avatar" ON storage.objects;
CREATE POLICY "Users update their own avatar"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
)
WITH CHECK (
  bucket_id = 'avatars'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
  AND public.storage_uploads_allowed()
);

DROP POLICY IF EXISTS "Users delete their own avatar" ON storage.objects;
CREATE POLICY "Users delete their own avatar"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
);

-- Listing is restricted to the owner's own path. Public bucket URLs keep
-- serving image downloads regardless of this policy.
DROP POLICY IF EXISTS "Avatar images are publicly readable" ON storage.objects;
DROP POLICY IF EXISTS "Users read their own avatar objects" ON storage.objects;
CREATE POLICY "Users read their own avatar objects"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'avatars'
  AND split_part(name, '/', 1) = (SELECT auth.uid()::text)
);
