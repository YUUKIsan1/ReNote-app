-- owner-only migration. Apply connections -> writes -> audit lifecycle -> this file.
-- Apply to STG first. This does not enable writes or deploy a Worker.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
DO $migration$
DECLARE action_col smallint; type_col smallint; summary_col smallint;
  old_payload text; action_check text; type_check text; payload_check text;
  r text; p record; trigger_state "char";
BEGIN
  IF NOT pg_has_role(current_user,(SELECT relowner FROM pg_class WHERE oid='public.audit_logs'::regclass),'USAGE') THEN
    RAISE EXCEPTION 'Refresh reuse migration requires the audit table owner';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass
    AND conname='audit_logs_actor_user_fk' AND confdeltype='n' AND convalidated) THEN
    RAISE EXCEPTION 'Apply audit lifecycle before refresh reuse';
  END IF;
  LOCK TABLE public.audit_logs IN ACCESS EXCLUSIVE MODE;
  SELECT attnum INTO STRICT action_col FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='action';
  SELECT attnum INTO STRICT type_col FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='target_type';
  SELECT attnum INTO STRICT summary_col FROM pg_attribute WHERE attrelid='public.audit_logs'::regclass AND attname='summary';
  -- STRICT rejects missing or ambiguous legacy CHECKs instead of discarding unknown policies.
  SELECT conname INTO STRICT action_check FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND contype='c' AND conkey=ARRAY[action_col];
  SELECT conname INTO STRICT type_check FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND contype='c' AND conkey=ARRAY[type_col];
  SELECT conname,pg_get_expr(conbin,conrelid) INTO STRICT payload_check,old_payload
    FROM pg_constraint WHERE conrelid='public.audit_logs'::regclass AND contype='c' AND summary_col=ANY(conkey);
  IF position('bot.refresh_reuse_revoked' in old_payload)=0 THEN
    EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I, DROP CONSTRAINT %I, DROP CONSTRAINT %I',action_check,type_check,payload_check);
    ALTER TABLE public.audit_logs ALTER COLUMN target_id DROP NOT NULL;
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_action_check CHECK(action IN('bot.document_draft_created','bot.task_status_changed','bot.refresh_reuse_revoked')),
      ADD CONSTRAINT audit_logs_bot_target_type_check CHECK(target_type IN('document','task','project','bot_connection'));
    -- Preserve the original write payload predicate byte-for-byte. Only the new action gets a separate shape.
    EXECUTE format($check$ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_bot_payload_check CHECK(coalesce(
      (action IN('bot.document_draft_created','bot.task_status_changed') AND target_type IN('document','task','project')
        AND target_id IS NOT NULL AND (%s))
      OR (action='bot.refresh_reuse_revoked' AND target_type='bot_connection' AND target_id IS NULL
        AND source='api' AND result='success'
        AND jsonb_typeof(summary->'connection_id')='string'
        AND summary->>'connection_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND summary=jsonb_build_object('connection_id',summary->>'connection_id','changed',true)),false))$check$,old_payload);
  END IF;
  CREATE UNIQUE INDEX IF NOT EXISTS audit_logs_refresh_reuse_connection_unique
    ON public.audit_logs ((summary->>'connection_id')) WHERE action='bot.refresh_reuse_revoked';
  IF NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.audit_logs_refresh_reuse_connection_unique')
    AND indrelid='public.audit_logs'::regclass AND indisunique AND indisvalid AND indnkeyatts=1
    AND regexp_replace(pg_get_expr(indexprs,indrelid),'[()[:space:]]','','g')='summary->>''connection_id''::text'
    AND regexp_replace(pg_get_expr(indpred,indrelid),'[()[:space:]]','','g')='action=''bot.refresh_reuse_revoked''::text') THEN
    RAISE EXCEPTION 'Refresh audit uniqueness index does not match';
  END IF;
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  CREATE TABLE IF NOT EXISTS public.bot_refresh_reuse_outbox(
    connection_id uuid PRIMARY KEY,
    actor_user_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  -- No connection FK: withdrawal must not discard an already committed audit intent.
  ALTER TABLE public.bot_refresh_reuse_outbox ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.bot_refresh_reuse_outbox FROM PUBLIC;
  REVOKE ALL(connection_id,actor_user_id,occurred_at) ON public.bot_refresh_reuse_outbox FROM PUBLIC;
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='bot_refresh_reuse_outbox' LOOP
    EXECUTE format('DROP POLICY %I ON public.bot_refresh_reuse_outbox',p.policyname);
  END LOOP;
  IF to_regrole('renote_bot_oauth_audit_owner') IS NULL THEN
    CREATE ROLE renote_bot_oauth_audit_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='renote_bot_oauth_audit_owner' AND
    (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'OAuth audit owner attributes do not match';
  END IF;
  IF NOT pg_has_role(current_user,'renote_bot_oauth_audit_owner','USAGE') OR NOT pg_has_role(current_user,'renote_bot_oauth_audit_owner','SET') THEN
    EXECUTE format('GRANT renote_bot_oauth_audit_owner TO %I WITH INHERIT TRUE,SET TRUE',current_user);
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      IF pg_has_role(r,'renote_bot_oauth_audit_owner','MEMBER') THEN RAISE EXCEPTION 'App role must not reach OAuth audit owner'; END IF;
      EXECUTE format('REVOKE ALL ON public.bot_refresh_reuse_outbox FROM %I',r);
      EXECUTE format('REVOKE ALL(connection_id,actor_user_id,occurred_at) ON public.bot_refresh_reuse_outbox FROM %I',r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.audit_logs',r||'_audit_write_actions');
      EXECUTE format('CREATE POLICY %I ON public.audit_logs AS RESTRICTIVE FOR INSERT TO %I WITH CHECK
        (action IN(''bot.document_draft_created'',''bot.task_status_changed'',''bot.sheet_rows_appended'',''bot.document_appended''))',r||'_audit_write_actions',r);
      EXECUTE format('GRANT INSERT(connection_id,actor_user_id) ON public.bot_refresh_reuse_outbox TO %I',r);
      EXECUTE format('CREATE POLICY %I ON public.bot_refresh_reuse_outbox FOR INSERT TO %I WITH CHECK(true)',r||'_reuse_allow',r);
      EXECUTE format('CREATE POLICY %I ON public.bot_refresh_reuse_outbox AS RESTRICTIVE FOR INSERT TO %I WITH CHECK(
        EXISTS(SELECT 1 FROM public.bot_connections b WHERE b.id=connection_id AND b.user_id=actor_user_id
          AND b.supabase_subject::text=current_setting(''renote.bot_subject'',true) AND b.revoked_at IS NOT NULL))',r||'_reuse_enqueue',r);
    END IF;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND rolname<>'renote_bot_oauth_audit_owner'
    AND NOT pg_has_role(oid,(SELECT relowner FROM pg_class WHERE oid='public.audit_logs'::regclass),'USAGE') LOOP
    IF pg_has_role(r,'renote_bot_oauth_audit_owner','MEMBER') THEN
      RAISE EXCEPTION 'Untrusted role must not reach OAuth audit owner';
    END IF;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $migration$;

GRANT USAGE ON SCHEMA public TO renote_bot_oauth_audit_owner;
REVOKE ALL ON public.bot_refresh_reuse_outbox,public.audit_logs FROM renote_bot_oauth_audit_owner;
REVOKE ALL(connection_id,actor_user_id,occurred_at) ON public.bot_refresh_reuse_outbox FROM renote_bot_oauth_audit_owner;
REVOKE ALL(id,occurred_at,actor_user_id,action,target_type,target_id,summary,request_id,source,result) ON public.audit_logs FROM renote_bot_oauth_audit_owner;
GRANT SELECT,DELETE ON public.bot_refresh_reuse_outbox TO renote_bot_oauth_audit_owner;
GRANT INSERT(occurred_at,actor_user_id,action,target_type,target_id,summary,request_id,source,result) ON public.audit_logs TO renote_bot_oauth_audit_owner;
CREATE POLICY reuse_audit_read ON public.bot_refresh_reuse_outbox FOR SELECT TO renote_bot_oauth_audit_owner USING(true);
CREATE POLICY reuse_audit_delete ON public.bot_refresh_reuse_outbox FOR DELETE TO renote_bot_oauth_audit_owner USING(true);
DROP POLICY IF EXISTS reuse_audit_insert ON public.audit_logs;
DROP POLICY IF EXISTS reuse_audit_allow ON public.audit_logs;
CREATE POLICY reuse_audit_allow ON public.audit_logs FOR INSERT TO renote_bot_oauth_audit_owner WITH CHECK(true);
CREATE POLICY reuse_audit_insert ON public.audit_logs AS RESTRICTIVE FOR INSERT TO renote_bot_oauth_audit_owner WITH CHECK(action='bot.refresh_reuse_revoked');

CREATE OR REPLACE FUNCTION public.flush_bot_refresh_reuse_audit(connection uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog SET statement_timeout='2s' SET lock_timeout='2s'
AS $function$
  WITH queued AS(DELETE FROM public.bot_refresh_reuse_outbox WHERE connection_id=connection
    RETURNING connection_id,actor_user_id,occurred_at)
  INSERT INTO public.audit_logs(occurred_at,actor_user_id,action,target_type,target_id,summary,request_id,source,result)
  SELECT occurred_at,actor_user_id,'bot.refresh_reuse_revoked','bot_connection',NULL,
    jsonb_build_object('connection_id',connection_id::text,'changed',true),connection_id,'api','success' FROM queued
  ON CONFLICT DO NOTHING;
$function$;
GRANT CREATE ON SCHEMA public TO renote_bot_oauth_audit_owner;
ALTER FUNCTION public.flush_bot_refresh_reuse_audit(uuid) OWNER TO renote_bot_oauth_audit_owner;
REVOKE CREATE ON SCHEMA public FROM renote_bot_oauth_audit_owner;
REVOKE ALL ON FUNCTION public.flush_bot_refresh_reuse_audit(uuid) FROM PUBLIC;
DO $permissions$
DECLARE r text; g oid;
BEGIN
  FOR g IN SELECT DISTINCT a.grantee FROM pg_proc p,LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.oid='public.flush_bot_refresh_reuse_audit(uuid)'::regprocedure AND a.grantee<>to_regrole('renote_bot_oauth_audit_owner')::oid LOOP
    IF g=0 THEN REVOKE ALL ON FUNCTION public.flush_bot_refresh_reuse_audit(uuid) FROM PUBLIC;
    ELSE EXECUTE format('REVOKE ALL ON FUNCTION public.flush_bot_refresh_reuse_audit(uuid) FROM %I',pg_get_userbyid(g)); END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.flush_bot_refresh_reuse_audit(uuid) TO %I',r); END IF;
  END LOOP;
END $permissions$;
COMMIT;
