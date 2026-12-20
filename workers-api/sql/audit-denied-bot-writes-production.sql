-- . Owner-only migration; apply STG then production before Release/Worker deploy.
-- No role, RLS, retention, or actor lifecycle changes. Existing success/failed shapes are preserved.
BEGIN;
DO $migration$
DECLARE
  type_att smallint; summary_att smallint;
  type_checks integer; summary_checks integer;
  c record;
BEGIN
  LOCK TABLE public.audit_logs IN ACCESS EXCLUSIVE MODE;
  SELECT attnum INTO STRICT type_att FROM pg_attribute
    WHERE attrelid='public.audit_logs'::regclass AND attname='target_type' AND NOT attisdropped;
  SELECT attnum INTO STRICT summary_att FROM pg_attribute
    WHERE attrelid='public.audit_logs'::regclass AND attname='summary' AND NOT attisdropped;
  SELECT count(*) FILTER (WHERE conkey=ARRAY[type_att]),
         count(*) FILTER (WHERE summary_att=ANY(conkey))
    INTO type_checks,summary_checks
    FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND contype='c';
  IF type_checks <> 1 OR summary_checks <> 1 THEN
    RAISE EXCEPTION 'audit_logs CHECK constraints are ambiguous';
  END IF;
  -- Discover both legacy and current constraint names; do not assume generated names.
  FOR c IN SELECT conname FROM pg_constraint
    WHERE conrelid='public.audit_logs'::regclass AND contype='c'
      AND (conkey=ARRAY[type_att] OR summary_att=ANY(conkey))
  LOOP
    EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I',c.conname);
  END LOOP;
  ALTER TABLE public.audit_logs
    ADD CONSTRAINT audit_logs_bot_target_type_check CHECK (target_type IN ('document','task','project')),
    ADD CONSTRAINT audit_logs_bot_payload_check CHECK (coalesce((jsonb_typeof(summary)='object'
      AND jsonb_typeof(summary->'connection_id')='string'
      AND (summary->>'connection_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND jsonb_typeof(summary->'changed')='boolean'
      AND summary ?& ARRAY['connection_id','changed']
      AND ((result <> 'denied'
        AND ((action='bot.document_draft_created' AND target_type='document'
          AND summary - ARRAY['connection_id','changed']='{}'::jsonb)
        OR (action='bot.task_status_changed' AND target_type='task'
          AND summary ?& ARRAY['from_status','to_status']
          AND summary->>'from_status' IN ('pending','in_progress')
          AND summary->>'to_status' IN ('pending','in_progress')
          AND summary - ARRAY['connection_id','changed','from_status','to_status']='{}'::jsonb)))
      OR (result='denied' AND summary->'changed'='false'::jsonb
        AND summary->>'reason'='target_unavailable'
        AND summary - ARRAY['connection_id','changed','reason']='{}'::jsonb
        AND ((action='bot.task_status_changed' AND target_type='task')
          OR (action='bot.document_draft_created' AND target_type IN ('project','document')))))),false));
END $migration$;
COMMIT;
