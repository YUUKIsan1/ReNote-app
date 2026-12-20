-- / foundation. Owner-only bootstrap; safe to reapply after generic hardening.
-- NOT authorization to enable writes. Audit retention/withdrawal policy must be settled first.
BEGIN;
DO $bootstrap$
DECLARE r text; tbl text; cols text; pol record; trigger_state "char";
BEGIN
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;

  CREATE TABLE IF NOT EXISTS public.audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_user_id bigint NOT NULL, -- Intentionally no FK; #868 withdrawal policy remains a release gate.
    action text NOT NULL CHECK (action IN ('bot.document_draft_created','bot.task_status_changed')),
    target_type text NOT NULL CONSTRAINT audit_logs_bot_target_type_check CHECK (target_type IN ('document','task','project')),
    target_id bigint NOT NULL CHECK (target_id>0),
    summary jsonb NOT NULL,
    request_id uuid NOT NULL,
    source text NOT NULL CHECK (source IN ('web','api','cron','admin')),
    result text NOT NULL CHECK (result IN ('success','denied','failed')),
    CONSTRAINT audit_logs_bot_payload_check CHECK (coalesce((jsonb_typeof(summary)='object'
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
          OR (action='bot.document_draft_created' AND target_type IN ('project','document')))))),false))
  );
  CREATE INDEX IF NOT EXISTS audit_logs_occurred_at_idx ON public.audit_logs(occurred_at);
  CREATE TABLE IF NOT EXISTS public.bot_write_receipts (
    connection_id uuid NOT NULL REFERENCES public.bot_connections(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    tool text NOT NULL CHECK (tool IN ('create_document_draft','set_task_status')),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    target_id bigint NOT NULL CHECK (target_id>0),
    status text NOT NULL,
    version text NOT NULL CHECK (length(version) BETWEEN 1 AND 64),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(connection_id,request_id),
    CHECK ((tool='create_document_draft' AND status='draft')
      OR (tool='set_task_status' AND status IN ('pending','in_progress')))
  );
  FOREACH tbl IN ARRAY ARRAY['audit_logs','bot_write_receipts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tbl);
    SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
      WHERE attrelid=format('public.%I',tbl)::regclass AND attnum>0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',tbl);
    EXECUTE format('REVOKE ALL (%s) ON public.%I FROM PUBLIC',cols,tbl);
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
      'renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON public.%I FROM %I',tbl,r);
        EXECUTE format('REVOKE ALL (%s) ON public.%I FROM %I',cols,tbl,r);
      END IF;
    END LOOP;
    -- Remove generic table policies too; neither table is a general CRUD surface.
    FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename=tbl LOOP
      EXECUTE format('DROP POLICY %I ON public.%I',pol.policyname,tbl);
    END LOOP;
    FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        IF tbl='audit_logs' THEN
          EXECUTE format('GRANT INSERT(actor_user_id,action,target_type,target_id,summary,request_id,source,result) ON public.audit_logs TO %I',r);
          EXECUTE format('CREATE POLICY %I ON public.audit_logs FOR INSERT TO %I WITH CHECK(true)',r||'_audit_allow',r);
          EXECUTE format('CREATE POLICY %I ON public.audit_logs AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
            (action IN(''bot.document_draft_created'',''bot.task_status_changed'',''bot.sheet_rows_appended'',''bot.document_appended''))',r||'_audit_write_actions',r);
          EXECUTE format($sql$CREATE POLICY %I ON public.audit_logs AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
            (EXISTS (SELECT 1 FROM public.users u WHERE u.id=actor_user_id
              AND u.supabase_id::text=current_setting('renote.bot_subject',true))
             AND EXISTS (SELECT 1 FROM public.bot_connections b WHERE b.id=(summary->>'connection_id')::uuid
               AND b.user_id=actor_user_id AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()))$sql$,r||'_audit_insert',r);
        ELSE
          EXECUTE format('GRANT SELECT ON public.bot_write_receipts TO %I',r);
          EXECUTE format('GRANT INSERT(connection_id,request_id,tool,fingerprint,target_id,status,version) ON public.bot_write_receipts TO %I',r);
          EXECUTE format('CREATE POLICY %I ON public.bot_write_receipts FOR SELECT TO %I USING(true)',r||'_receipt_read',r);
          EXECUTE format('CREATE POLICY %I ON public.bot_write_receipts FOR INSERT TO %I WITH CHECK(true)',r||'_receipt_insert',r);
          EXECUTE format($sql$CREATE POLICY %I ON public.bot_write_receipts AS RESTRICTIVE FOR ALL TO %I
            USING (EXISTS (SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()))
            WITH CHECK (EXISTS (SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()))$sql$,r||'_receipt_subject',r);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  -- Lifecycle's SECURITY DEFINER owner is not an app writer. Restore its
  -- fixed maintenance policies after the blanket policy reset above.
  IF to_regprocedure('public.prune_audit_logs()') IS NOT NULL
     AND to_regrole('renote_audit_purge_owner') IS NOT NULL THEN
    CREATE POLICY audit_purge_select ON public.audit_logs FOR SELECT TO renote_audit_purge_owner USING(true);
    CREATE POLICY audit_purge_delete ON public.audit_logs FOR DELETE TO renote_audit_purge_owner
      USING(occurred_at < clock_timestamp()-interval '365 days');
  END IF;
  IF to_regprocedure('public.flush_bot_refresh_reuse_audit(uuid)') IS NOT NULL
     AND to_regrole('renote_bot_oauth_audit_owner') IS NOT NULL THEN
    CREATE POLICY reuse_audit_allow ON public.audit_logs FOR INSERT TO renote_bot_oauth_audit_owner WITH CHECK(true);
    CREATE POLICY reuse_audit_insert ON public.audit_logs AS RESTRICTIVE FOR INSERT TO renote_bot_oauth_audit_owner
      WITH CHECK(action='bot.refresh_reuse_revoked');
  END IF;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $bootstrap$;
COMMIT;
