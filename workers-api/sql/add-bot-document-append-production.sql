-- Bot append (append_sheet_rows / append_document_section). Owner applies STG -> production, then
-- verify-bot-document-append-production.sql. Apply after the existing chain (Bot requests, Muse,
-- refresh-reuse audit and Document sheets). Reapplying is safe and never narrows an installed set.
-- Rebuilding bot_connections_scopes_check, the bot_write_receipts CHECKs and the audit_logs CHECKs
-- takes short ACCESS EXCLUSIVE locks on those three tables. Run it in a quiet window.
-- This file does not turn MCP_DOCUMENT_APPEND_ENABLED on and does not add documents:append to any
-- existing connection (owners re-consent). There is no down script once a consent stores
-- documents:append or an append receipt/audit row exists: the narrower CHECKs would fail.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
DO $append$
DECLARE
  tool_col smallint; status_col smallint; action_col smallint; summary_col smallint;
  c record; r text; old_payload text; action_check text; payload_check text;
BEGIN
  IF to_regclass('public.bot_connections') IS NULL OR to_regclass('public.bot_write_receipts') IS NULL
    OR to_regclass('public.audit_logs') IS NULL OR to_regclass('public.document_sheets') IS NULL
    OR to_regclass('public.bot_requests') IS NULL THEN
    RAISE EXCEPTION 'Apply the Bot connection, write, request and Document sheet SQL first';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.bot_requests'::regclass
    AND attname='requester_connection_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Apply add-muse-mcp-production.sql first';
  END IF;

  -- 1. Consent scopes: the seven installed scopes plus documents:append.
  LOCK TABLE public.bot_connections IN ACCESS EXCLUSIVE MODE;
  ALTER TABLE public.bot_connections DROP CONSTRAINT IF EXISTS bot_connections_scopes_check;
  ALTER TABLE public.bot_connections ADD CONSTRAINT bot_connections_scopes_check CHECK (
    cardinality(scopes) BETWEEN 1 AND 8 AND array_position(scopes,NULL) IS NULL
    AND scopes <@ ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update','bot_requests:read','documents:read','bot_requests:create','documents:append']::text[]);

  -- 2. Receipts: discover the tool CHECKs by column (generated names differ by environment).
  LOCK TABLE public.bot_write_receipts IN ACCESS EXCLUSIVE MODE;
  SELECT attnum INTO STRICT tool_col FROM pg_attribute WHERE attrelid='public.bot_write_receipts'::regclass AND attname='tool' AND NOT attisdropped;
  SELECT attnum INTO STRICT status_col FROM pg_attribute WHERE attrelid='public.bot_write_receipts'::regclass AND attname='status' AND NOT attisdropped;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid='public.bot_write_receipts'::regclass AND contype='c'
      AND (tool_col=ANY(conkey) OR status_col=ANY(conkey))) <> 2 THEN
    RAISE EXCEPTION 'bot_write_receipts tool/status CHECK constraints are ambiguous';
  END IF;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.bot_write_receipts'::regclass AND contype='c'
    AND (tool_col=ANY(conkey) OR status_col=ANY(conkey)) LOOP
    EXECUTE format('ALTER TABLE public.bot_write_receipts DROP CONSTRAINT %I',c.conname);
  END LOOP;
  ALTER TABLE public.bot_write_receipts
    ADD CONSTRAINT bot_write_receipts_tool_check CHECK (tool IN ('create_document_draft','set_task_status','append_sheet_rows','append_document_section')),
    ADD CONSTRAINT bot_write_receipts_check CHECK ((tool='create_document_draft' AND status='draft')
      OR (tool='set_task_status' AND status IN ('pending','in_progress'))
      OR (tool IN ('append_sheet_rows','append_document_section') AND status='draft'));

  -- 3. Audit: keep every installed shape byte-for-byte and add the two append shapes beside it.
  LOCK TABLE public.audit_logs IN ACCESS EXCLUSIVE MODE;
  SELECT attnum INTO STRICT action_col FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='action' AND NOT attisdropped;
  SELECT attnum INTO STRICT summary_col FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='summary' AND NOT attisdropped;
  SELECT conname INTO STRICT action_check FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND contype='c' AND conkey=ARRAY[action_col];
  SELECT conname,pg_get_expr(conbin,conrelid) INTO STRICT payload_check,old_payload
    FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND contype='c' AND summary_col=ANY(conkey);
  IF position('bot.refresh_reuse_revoked' in old_payload)=0 THEN
    RAISE EXCEPTION 'Apply bot-refresh-reuse-production.sql first';
  END IF;
  IF position('bot.sheet_rows_appended' in old_payload)=0 THEN
    EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I, DROP CONSTRAINT %I',action_check,payload_check);
    ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_action_check CHECK(action IN('bot.document_draft_created',
      'bot.task_status_changed','bot.refresh_reuse_revoked','bot.sheet_rows_appended','bot.document_appended'));
    EXECUTE format($check$ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_bot_payload_check CHECK(coalesce(
      (action IN('bot.document_draft_created','bot.task_status_changed','bot.refresh_reuse_revoked') AND (%s))
      OR (action IN('bot.sheet_rows_appended','bot.document_appended') AND target_type='document'
        AND target_id IS NOT NULL AND source='api'
        AND jsonb_typeof(summary)='object'
        AND jsonb_typeof(summary->'connection_id')='string'
        AND summary->>'connection_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND jsonb_typeof(summary->'changed')='boolean'
        AND ((result='success'
            AND ((action='bot.sheet_rows_appended' AND summary->'changed'='true'::jsonb
                AND jsonb_typeof(summary->'row_count')='number'
                AND (CASE WHEN jsonb_typeof(summary->'row_count')='number'
                  THEN (summary->>'row_count')::numeric IN (1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20) END)
                AND summary - ARRAY['connection_id','changed','row_count']='{}'::jsonb)
              OR (action='bot.document_appended' AND summary->'changed'='true'::jsonb
                AND jsonb_typeof(summary->'appended_bytes')='number'
                AND (CASE WHEN jsonb_typeof(summary->'appended_bytes')='number'
                  THEN (summary->>'appended_bytes')::numeric BETWEEN 1 AND 17408
                    AND (summary->>'appended_bytes')::numeric=trunc((summary->>'appended_bytes')::numeric) END)
                AND summary - ARRAY['connection_id','changed','appended_bytes']='{}'::jsonb)))
          OR (result='denied' AND summary->'changed'='false'::jsonb
            AND summary->>'reason'='target_unavailable'
            AND summary - ARRAY['connection_id','changed','reason']='{}'::jsonb))),false))$check$,old_payload);
  END IF;

  -- 4. Writer roles: the restrictive action allowlist gains the two append actions (the CHECKs above still bind).
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.audit_logs',r||'_audit_write_actions');
    EXECUTE format('CREATE POLICY %I ON public.audit_logs AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
      (action IN(''bot.document_draft_created'',''bot.task_status_changed'',''bot.sheet_rows_appended'',''bot.document_appended''))',
      r||'_audit_write_actions',r);
    -- 5. Sheet rows: a Bot actor reaches only its owner's sheets, through a live grant that holds documents:append,
    -- and can never create a sheet. Browser saves (actor unset or 'browser') are unchanged.
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.document_sheets',r||'_sheet_bot_append');
    EXECUTE format($sql$CREATE POLICY %I ON public.document_sheets AS RESTRICTIVE FOR ALL TO %I
      USING (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' OR EXISTS(
        SELECT 1 FROM public.bot_connections b JOIN public.users u ON u.id=b.user_id
        WHERE b.id::text=current_setting('renote.bot_connection_id',true) AND b.user_id=document_sheets.user_id
          AND u.supabase_id=b.supabase_subject AND b.supabase_subject::text=current_setting('renote.bot_subject',true)
          AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp() AND b.scopes @> ARRAY['documents:append']::text[]))
      WITH CHECK (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot' OR EXISTS(
        SELECT 1 FROM public.bot_connections b JOIN public.users u ON u.id=b.user_id
        WHERE b.id::text=current_setting('renote.bot_connection_id',true) AND b.user_id=document_sheets.user_id
          AND u.supabase_id=b.supabase_subject AND b.supabase_subject::text=current_setting('renote.bot_subject',true)
          AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp() AND b.scopes @> ARRAY['documents:append']::text[]))$sql$,
      r||'_sheet_bot_append',r);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.document_sheets',r||'_sheet_bot_no_insert');
    EXECUTE format($sql$CREATE POLICY %I ON public.document_sheets AS RESTRICTIVE FOR INSERT TO %I
      WITH CHECK (current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot')$sql$,r||'_sheet_bot_no_insert',r);
  END LOOP;
END $append$;
COMMIT;
