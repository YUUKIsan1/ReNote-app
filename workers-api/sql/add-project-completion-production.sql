-- . Owner applies BEFORE deploying the Worker that writes completed_at.
-- Existing rows remain NULL. Do not derive Project completion from Task counts.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS completed_at timestamp(6) without time zone;

-- Both deployments use column-scoped writes; no table-level UPDATE is added.
DO $completion$
DECLARE writer_role text;
BEGIN
  FOREACH writer_role IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(writer_role) IS NOT NULL THEN
      EXECUTE format('GRANT UPDATE (completed_at) ON TABLE public.projects TO %I', writer_role);
    END IF;
  END LOOP;
END $completion$;
COMMIT;
