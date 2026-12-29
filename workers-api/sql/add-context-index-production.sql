-- Apply after add-bot-context-pack-production.sql, before enabling semantic search.
-- Preserve existing protection cleanup triggers and all receipts. No source text is stored here.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';

-- A revision is also the vector ID prefix. Keep old revisions until their entire
-- reserved range has been removed, including writes whose acknowledgements were lost.
CREATE TABLE IF NOT EXISTS public.context_index_jobs (
  revision uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id bigint NOT NULL, kind text NOT NULL CHECK(kind IN ('document','memo','task')),
  source_id bigint NOT NULL, action text NOT NULL CHECK(action IN ('index','delete')),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','ready','failed')),
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease uuid, next_at timestamptz NOT NULL DEFAULT clock_timestamp(), attempts integer NOT NULL DEFAULT 0,
  position integer NOT NULL DEFAULT 0, reserved integer NOT NULL DEFAULT 0,
  source_version text, spans integer[] NOT NULL DEFAULT '{}', failed_at timestamptz,
  CHECK (position BETWEEN 0 AND reserved AND attempts BETWEEN 0 AND 5)
);
CREATE UNIQUE INDEX IF NOT EXISTS context_index_current ON public.context_index_jobs(owner_id,kind,source_id) WHERE action='index';
CREATE INDEX IF NOT EXISTS context_index_dispatch ON public.context_index_jobs(next_at,revision) WHERE state='pending';
CREATE INDEX IF NOT EXISTS context_index_owner ON public.context_index_jobs(owner_id,kind,source_id);
CREATE TABLE IF NOT EXISTS public.context_index_progress (
  kind text PRIMARY KEY CHECK(kind IN ('document','memo','task')),
  last_id bigint NOT NULL DEFAULT 0, until_id bigint NOT NULL
);
-- Retain provenance across request retention, without retaining the prompt or any text.
CREATE TABLE IF NOT EXISTS public.context_index_links (
  owner_id bigint NOT NULL, child_kind text NOT NULL, child_id bigint NOT NULL,
  parent_kind text NOT NULL, parent_id bigint NOT NULL,
  CHECK ((child_kind='document' AND parent_kind IN ('document','task')) OR
         (child_kind='task' AND parent_kind='memo')),
  PRIMARY KEY(owner_id,child_kind,child_id,parent_kind,parent_id)
);
CREATE INDEX IF NOT EXISTS context_index_children ON public.context_index_links(owner_id,parent_kind,parent_id);

ALTER TABLE public.context_index_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.context_index_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.context_index_links ENABLE ROW LEVEL SECURITY;

-- The worker may lease and finish jobs, never change their owner, identity or provenance.
-- Restrictive gates survive reapplication of the generic production RLS policies.
DO $grants$
DECLARE tbl text; r text; gate text; cols text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['context_index_jobs','context_index_progress','context_index_links'] LOOP
    SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
      WHERE attrelid=('public.'||tbl)::regclass AND attnum>0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',tbl);
    EXECUTE format('REVOKE ALL (%s) ON public.%I FROM PUBLIC',cols,tbl);
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON public.%I FROM %I',tbl,r);
        EXECUTE format('REVOKE ALL (%s) ON public.%I FROM %I',cols,tbl,r);
        IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
          EXECUTE format('GRANT SELECT ON public.%I TO %I',tbl,r);
          EXECUTE format('GRANT INSERT(owner_id,kind,source_id,action),UPDATE(action,state,lease,next_at,attempts,position,reserved,source_version,spans,failed_at),DELETE ON public.context_index_jobs TO %I',r);
          EXECUTE format('GRANT UPDATE(last_id) ON public.context_index_progress TO %I',r);
        END IF;
      END IF;
    END LOOP;
    gate := $expr$(SELECT current_setting('renote.context_index_worker',true))='on'$expr$;
    EXECUTE format('DROP POLICY IF EXISTS index_access ON public.%I',tbl);
    EXECUTE format('DROP POLICY IF EXISTS renote_workers_writer_all ON public.%I',tbl);
    EXECUTE format('DROP POLICY IF EXISTS renote_workers_reader_select ON public.%I',tbl);
    -- Use the standard production policy name: a hardening pass replaces
    -- this permissive policy without adding a second one. The gates below remain.
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('renote_workers_writer','renote_prod_workers_writer') LOOP
      EXECUTE format($policy$CREATE POLICY %I ON public.%I TO %I
        USING (%s OR nullif((SELECT current_setting('renote.bot_subject',true)),'') IS NOT NULL)
        WITH CHECK (%s)$policy$,
        CASE WHEN r='renote_prod_workers_writer' THEN 'renote_workers_writer_all' ELSE 'index_access' END,
        tbl,r,gate,gate);
    END LOOP;
    EXECUTE format('DROP POLICY IF EXISTS index_read ON public.%I',tbl);
    EXECUTE format('CREATE POLICY index_read ON public.%I AS RESTRICTIVE FOR SELECT USING (%s%s)',tbl,gate,
      CASE WHEN tbl='context_index_progress' THEN '' ELSE
        $expr$ OR EXISTS(SELECT 1 FROM public.users u WHERE u.id=owner_id AND u.supabase_id::text=(SELECT current_setting('renote.bot_subject',true)))$expr$ END);
    EXECUTE format('DROP POLICY IF EXISTS index_insert ON public.%I',tbl);
    EXECUTE format('CREATE POLICY index_insert ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK(%s)',tbl,gate);
    EXECUTE format('DROP POLICY IF EXISTS index_update ON public.%I',tbl);
    EXECUTE format('CREATE POLICY index_update ON public.%I AS RESTRICTIVE FOR UPDATE USING(%s) WITH CHECK(%s)',tbl,gate,gate);
    EXECUTE format('DROP POLICY IF EXISTS index_delete ON public.%I',tbl);
    EXECUTE format('CREATE POLICY index_delete ON public.%I AS RESTRICTIVE FOR DELETE USING(%s)',tbl,gate);
  END LOOP;
END $grants$;

-- Invoker checks use the same owner as the parent query. Cycles end at UNION distinct.
CREATE OR REPLACE FUNCTION public.context_task_visible(uid bigint, tid bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM public.tasks t WHERE t.user_id=uid AND t.id=tid
    AND NOT EXISTS (SELECT FROM public.context_index_links l WHERE l.owner_id=uid AND l.child_kind='task'
      AND l.child_id=tid AND l.parent_kind='memo' AND NOT EXISTS (
        SELECT FROM public.memos m WHERE m.id=l.parent_id AND m.user_id=uid AND NOT m.protection_enabled))
    AND NOT t.source_memo_text_redacted AND (t.source_memo_id IS NULL OR EXISTS (
      SELECT 1 FROM public.memos m WHERE m.id=t.source_memo_id AND m.user_id=uid AND NOT m.protection_enabled)))
$$;
CREATE OR REPLACE FUNCTION public.context_document_visible(uid bigint, did bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH RECURSIVE ancestors(id) AS (
    SELECT did UNION SELECT l.parent_id FROM ancestors a JOIN public.context_index_links l
      ON l.owner_id=uid AND l.child_kind='document' AND l.child_id=a.id AND l.parent_kind='document'
  )
  SELECT NOT EXISTS (
    SELECT 1 FROM ancestors a LEFT JOIN public.documents d ON d.id=a.id AND d.user_id=uid
    WHERE d.id IS NULL OR d.protection_enabled OR d.closed_at IS NOT NULL OR d.content_format<>'page'
      OR (d.source_task_id IS NOT NULL AND NOT public.context_task_visible(uid,d.source_task_id))
      OR EXISTS(SELECT 1 FROM public.context_index_links l WHERE l.owner_id=uid AND l.child_kind='document' AND l.child_id=a.id
        AND l.parent_kind='task' AND NOT public.context_task_visible(uid,l.parent_id)))
$$;

-- Private helper. Called only by the trigger owner. Invalidate first so a stale
-- message can never publish to the current revision, even after a rollback/retry.
CREATE OR REPLACE FUNCTION public.context_index_change(uid bigint, k text, sid bigint, remove_source boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM public.context_index_jobs WHERE owner_id=uid AND kind=k AND source_id=sid AND reserved=0;
  UPDATE public.context_index_jobs SET action='delete', state='pending', queued_at=clock_timestamp(), lease=NULL, position=0,
    attempts=0, failed_at=NULL, next_at=clock_timestamp()
    WHERE owner_id=uid AND kind=k AND source_id=sid AND action='index';
  IF NOT remove_source OR NOT FOUND THEN
    INSERT INTO public.context_index_jobs(owner_id,kind,source_id,action)
      VALUES(uid,k,sid,CASE WHEN remove_source THEN 'delete' ELSE 'index' END);
  END IF;
END $$;

-- A trigger-only definer is required: normal writes cannot modify the job owner
-- or read another connection's request lineage. No caller-supplied SQL or roles.
CREATE OR REPLACE FUNCTION public.context_index_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE uid bigint; sid bigint; k text; remove_source boolean; child bigint; task_ids bigint[] := '{}';
BEGIN
  IF TG_TABLE_NAME IN ('users','withdrawn_users') THEN
    IF TG_TABLE_NAME='users' THEN uid:=OLD.id;
    ELSE SELECT id INTO uid FROM public.users WHERE supabase_id=NEW.supabase_id;
    END IF;
    DELETE FROM public.context_index_links WHERE owner_id=uid;
    UPDATE public.context_index_jobs SET action='delete',state='pending',queued_at=clock_timestamp(),position=0,lease=NULL,
      attempts=0,failed_at=NULL,next_at=clock_timestamp() WHERE owner_id=uid;
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME='bot_requests' THEN
    IF NEW.operation<>'create_document_draft' OR NEW.state<>'completed' OR NEW.result_id IS NULL THEN RETURN NULL; END IF;
    IF TG_OP='UPDATE' AND OLD.state='completed' AND OLD.result_id=NEW.result_id THEN RETURN NULL; END IF;
    uid:=NEW.user_id; sid:=NEW.result_id; k:='document';
    INSERT INTO public.context_index_links
      SELECT uid,'document',sid,'task',NEW.source_task_id WHERE NEW.source_task_id IS NOT NULL
      UNION SELECT uid,'document',sid,'document',id FROM unnest(array_append(NEW.reference_document_ids,NEW.source_document_id)) id
        WHERE id IS NOT NULL AND id<>sid
      ON CONFLICT DO NOTHING;
    remove_source:=NOT public.context_document_visible(uid,sid);
  ELSE
    k:=TG_ARGV[0];
    IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND OLD.user_id<>NEW.user_id) THEN
      PERFORM public.context_index_change(OLD.user_id,k,OLD.id,true);
    END IF;
    uid:=CASE WHEN TG_OP='DELETE' THEN OLD.user_id ELSE NEW.user_id END;
    sid:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
    -- The app unlinks a task before deleting its memo. Preserve a protected
    -- origin even when the live FK and the task's redaction flag are cleared.
    IF TG_OP='UPDATE' AND k='task' THEN
      IF OLD.source_memo_id IS NOT NULL AND OLD.source_memo_id IS DISTINCT FROM NEW.source_memo_id
          AND (OLD.source_memo_text_redacted OR NOT EXISTS (SELECT FROM public.memos
            WHERE user_id=uid AND id=OLD.source_memo_id AND NOT protection_enabled)) THEN
        INSERT INTO public.context_index_links VALUES(uid,k,sid,'memo',OLD.source_memo_id) ON CONFLICT DO NOTHING;
      END IF;
    ELSIF TG_OP='UPDATE' AND k='document' THEN
      IF OLD.source_task_id IS NOT NULL AND OLD.source_task_id IS DISTINCT FROM NEW.source_task_id
          AND NOT public.context_task_visible(uid,OLD.source_task_id) THEN
        INSERT INTO public.context_index_links VALUES(uid,k,sid,'task',OLD.source_task_id) ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    remove_source:=TG_OP='DELETE';
    IF NOT remove_source THEN
      IF k='document' THEN remove_source:=NOT public.context_document_visible(uid,sid);
      ELSIF k='memo' THEN remove_source:=NEW.protection_enabled;
      ELSE remove_source:=NOT public.context_task_visible(uid,sid);
      END IF;
    END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN PERFORM public.context_index_change(uid,k,sid,remove_source); END IF;
  -- Content edits change this revision only. Propagate changes in eligibility.
  IF TG_OP='UPDATE' AND TG_TABLE_NAME<>'bot_requests' THEN
    IF k='memo' THEN
      IF OLD.protection_enabled=NEW.protection_enabled AND OLD.user_id=NEW.user_id THEN RETURN NULL; END IF;
    ELSIF k='task' THEN
      IF OLD.source_memo_id IS NOT DISTINCT FROM NEW.source_memo_id
          AND OLD.source_memo_text_redacted=NEW.source_memo_text_redacted AND OLD.user_id=NEW.user_id THEN RETURN NULL; END IF;
    ELSIF k='document' THEN
      IF OLD.protection_enabled=NEW.protection_enabled AND OLD.user_id=NEW.user_id
          AND OLD.closed_at IS NOT DISTINCT FROM NEW.closed_at AND OLD.content_format=NEW.content_format
          AND OLD.source_task_id IS NOT DISTINCT FROM NEW.source_task_id THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF k='memo' THEN
    SELECT coalesce(array_agg(id),'{}') INTO task_ids FROM (
      SELECT id FROM public.tasks WHERE user_id=uid AND source_memo_id=sid
      UNION SELECT child_id FROM public.context_index_links WHERE owner_id=uid AND parent_kind='memo' AND parent_id=sid
    ) children;
    FOREACH child IN ARRAY task_ids LOOP
      PERFORM public.context_index_change(uid,'task',child,NOT public.context_task_visible(uid,child));
    END LOOP;
  ELSIF k='task' THEN task_ids:=ARRAY[sid]; END IF;
  FOR child IN
    WITH RECURSIVE affected(id) AS (
      (SELECT sid WHERE k='document'
       UNION SELECT id FROM public.documents WHERE user_id=uid AND source_task_id=ANY(task_ids)
       UNION SELECT child_id FROM public.context_index_links WHERE owner_id=uid AND parent_kind='task' AND parent_id=ANY(task_ids))
      UNION SELECT l.child_id FROM affected a JOIN public.context_index_links l
        ON l.owner_id=uid AND l.parent_kind='document' AND l.parent_id=a.id
    ) SELECT id FROM affected WHERE k<>'document' OR id<>sid ORDER BY id
  LOOP
    PERFORM public.context_index_change(uid,'document',child,NOT public.context_document_visible(uid,child));
  END LOOP;
  IF TG_OP='DELETE' THEN
    DELETE FROM public.context_index_links WHERE owner_id=uid AND child_kind=k AND child_id=sid;
  END IF;
  RETURN NULL;
END $$;

DO $permissions$
DECLARE f text; r text;
BEGIN
  FOREACH f IN ARRAY ARRAY['context_index_changed()','context_index_change(bigint,text,bigint,boolean)',
      'context_task_visible(bigint,bigint)','context_document_visible(bigint,bigint)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC',f);
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %I',f,r);
        IF r IN ('renote_workers_writer','renote_prod_workers_writer') AND f LIKE '%visible%' THEN
          EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO %I',f,r);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
END $permissions$;

CREATE OR REPLACE TRIGGER context_index_document AFTER INSERT OR UPDATE OR DELETE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.context_index_changed('document');
CREATE OR REPLACE TRIGGER context_index_memo AFTER INSERT OR UPDATE OR DELETE ON public.memos
  FOR EACH ROW EXECUTE FUNCTION public.context_index_changed('memo');
CREATE OR REPLACE TRIGGER context_index_task AFTER INSERT OR UPDATE OR DELETE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.context_index_changed('task');
CREATE OR REPLACE TRIGGER context_index_result AFTER INSERT OR UPDATE OF state,result_id ON public.bot_requests
  FOR EACH ROW EXECUTE FUNCTION public.context_index_changed();
CREATE OR REPLACE TRIGGER context_index_withdraw AFTER INSERT ON public.withdrawn_users
  FOR EACH ROW EXECUTE FUNCTION public.context_index_changed();
CREATE OR REPLACE TRIGGER context_index_user AFTER DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.context_index_changed();

-- Seed only provenance of retained requests here. Source content is never read
-- by the migration. Initial job creation runs incrementally in the dispatcher.
INSERT INTO public.context_index_links
  SELECT r.user_id,'document',r.result_id,p.kind,p.id FROM public.bot_requests r
  CROSS JOIN LATERAL (
    SELECT 'task' AS kind,r.source_task_id AS id
    UNION SELECT 'document',id FROM unnest(array_append(r.reference_document_ids,r.source_document_id)) id WHERE id<>r.result_id
  ) p WHERE r.operation='create_document_draft' AND r.state='completed' AND r.result_id IS NOT NULL AND p.id IS NOT NULL
  ON CONFLICT DO NOTHING;
INSERT INTO public.context_index_progress(kind,until_id)
  VALUES ('task',coalesce((SELECT max(id) FROM public.tasks),0)),
         ('document',coalesce((SELECT max(id) FROM public.documents),0)),
         ('memo',coalesce((SELECT max(id) FROM public.memos),0))
  ON CONFLICT DO NOTHING;
COMMIT;
