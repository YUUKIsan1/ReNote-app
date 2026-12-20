-- 値は UTC の時刻として timestamptz に写す（timestamp(6) にしたときの逆）。
-- 戻したあとは add-documents-closed-at-production.sql を流さない（また timestamp(6) になる）。
-- CI の upgrade 検査では流さない（ファイル名が -production.sql ではない）。冪等。

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE
  current_type text;
BEGIN
  SELECT format_type(a.atttypid, a.atttypmod) INTO current_type
  FROM pg_attribute a
  WHERE a.attrelid = 'public.documents'::regclass AND a.attname = 'closed_at' AND NOT a.attisdropped;
  IF current_type IS NULL THEN
    RAISE EXCEPTION 'public.documents.closed_at is missing';
  ELSIF current_type LIKE 'timestamp% without time zone' THEN
    ALTER TABLE public.documents
      ALTER COLUMN closed_at TYPE timestamp with time zone
      USING (closed_at AT TIME ZONE 'UTC');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid = 'public.documents'::regclass AND a.attname = 'closed_at' AND NOT a.attisdropped
      AND a.atttypid = 'timestamp with time zone'::regtype
  ) THEN
    RAISE EXCEPTION 'public.documents.closed_at is not timestamp with time zone';
  END IF;
END $$;

COMMIT;
