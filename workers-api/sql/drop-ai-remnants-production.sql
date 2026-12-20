-- PR-B (): drop the archived ai_* tables and vault/ai_summary columns.
-- Idempotent: safe to run before or after the backend migration deploys.
-- Apply in the Supabase SQL editor. The verification block at the end raises
-- if anything expected to be gone still exists.

BEGIN;

-- Dependents of ai_runs first (their FKs reference ai_runs).
DROP TABLE IF EXISTS public.ai_context_reads;
DROP TABLE IF EXISTS public.ai_knowledge_sources;

DROP TABLE IF EXISTS public.ai_memories;
DROP TABLE IF EXISTS public.ai_memory_builtin_type_label_overrides;
DROP TABLE IF EXISTS public.ai_memory_custom_types;
DROP TABLE IF EXISTS public.ai_research_intakes;
DROP TABLE IF EXISTS public.ai_runs;
DROP TABLE IF EXISTS public.ai_vault_embeddings;
DROP TABLE IF EXISTS public.ai_vault_settings;

ALTER TABLE public.documents
  DROP COLUMN IF EXISTS ai_summary,
  DROP COLUMN IF EXISTS vault_path,
  DROP COLUMN IF EXISTS vault_status,
  DROP COLUMN IF EXISTS vault_synced_at;

ALTER TABLE public.tasks
  DROP COLUMN IF EXISTS vault_path,
  DROP COLUMN IF EXISTS vault_status,
  DROP COLUMN IF EXISTS vault_synced_at;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'ai_context_reads', 'ai_knowledge_sources', 'ai_memories',
    'ai_memory_builtin_type_label_overrides', 'ai_memory_custom_types',
    'ai_research_intakes', 'ai_runs', 'ai_vault_embeddings', 'ai_vault_settings'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      RAISE EXCEPTION 'table public.% still exists', tbl;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'documents'
      AND column_name IN ('ai_summary', 'vault_path', 'vault_status', 'vault_synced_at')
  ) THEN
    RAISE EXCEPTION 'documents still has ai/vault columns';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tasks'
      AND column_name IN ('vault_path', 'vault_status', 'vault_synced_at')
  ) THEN
    RAISE EXCEPTION 'tasks still has vault columns';
  END IF;
END $$;

COMMIT;
