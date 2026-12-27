-- Apply after the production chain, before Workers and frontend.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
DO $bootstrap$
DECLARE trigger_state "char";
BEGIN
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  CREATE TABLE IF NOT EXISTS public.document_review_shares (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_id bigint NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    share_slug text NOT NULL UNIQUE CHECK (share_slug ~ '^[A-Za-z0-9]{24}$'),
    is_active boolean NOT NULL DEFAULT true,
    allow_comments boolean NOT NULL DEFAULT true,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS public.document_review_comments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    share_id bigint NOT NULL REFERENCES public.document_review_shares(id) ON DELETE CASCADE,
    document_id bigint NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    section_key text NOT NULL CHECK (char_length(section_key)<=64 AND (section_key='doc' OR section_key ~ '^b:[0-9a-f]{16}:[0-9]{1,3}$')),
    section_excerpt text NOT NULL DEFAULT '' CHECK (char_length(section_excerpt)<=120),
    author_user_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
    author_name text NOT NULL,
    body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status='resolved')=(resolved_at IS NOT NULL))
  );
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $bootstrap$;

-- Replace the original 40-character check on installations upgrading in place.
ALTER TABLE public.document_review_comments DROP CONSTRAINT IF EXISTS document_review_comments_author_name_check;
ALTER TABLE public.document_review_comments ADD CONSTRAINT document_review_comments_author_name_check
  CHECK (char_length(btrim(author_name)) BETWEEN 1 AND CASE WHEN author_user_id IS NULL THEN 40 ELSE 80 END);

-- The FK's ON DELETE SET NULL must also erase the stored profile name.
CREATE OR REPLACE FUNCTION public.anonymize_document_review_author() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  NEW.author_name := '退会したユーザー';
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.anonymize_document_review_author() FROM PUBLIC;
DROP TRIGGER IF EXISTS anonymize_document_review_author ON public.document_review_comments;
CREATE TRIGGER anonymize_document_review_author BEFORE UPDATE OF author_user_id ON public.document_review_comments
  FOR EACH ROW WHEN (OLD.author_user_id IS NOT NULL AND NEW.author_user_id IS NULL)
  EXECUTE FUNCTION public.anonymize_document_review_author();

CREATE UNIQUE INDEX IF NOT EXISTS document_review_shares_active_idx ON public.document_review_shares(document_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS document_review_shares_user_idx ON public.document_review_shares(user_id);
CREATE INDEX IF NOT EXISTS document_review_comments_document_idx ON public.document_review_comments(document_id,created_at,id);
CREATE INDEX IF NOT EXISTS document_review_comments_share_idx ON public.document_review_comments(share_id);
CREATE INDEX IF NOT EXISTS document_review_comments_author_idx ON public.document_review_comments(author_user_id);
ALTER TABLE public.document_review_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_review_shares FORCE ROW LEVEL SECURITY;
ALTER TABLE public.document_review_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_review_comments FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.guard_document_review_share() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
  IF NEW.is_active AND NOT EXISTS (SELECT 1 FROM public.documents d
      WHERE d.id=NEW.document_id AND d.user_id=NEW.user_id AND NOT d.protection_enabled AND d.content_format='page' FOR UPDATE) THEN
    RAISE EXCEPTION 'document review unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_document_review_share ON public.document_review_shares;
CREATE TRIGGER guard_document_review_share BEFORE INSERT OR UPDATE ON public.document_review_shares
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_review_share();
CREATE OR REPLACE FUNCTION public.clear_protected_content_copies() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET row_security=off AS $$
BEGIN
  IF TG_RELID='public.documents'::regclass THEN
    UPDATE public.document_review_shares SET is_active=false,updated_at=clock_timestamp() WHERE document_id=NEW.id;
    DELETE FROM public.document_review_comments WHERE document_id=NEW.id;
    DELETE FROM public.document_revisions WHERE document_id = NEW.id AND user_id = NEW.user_id;
    UPDATE public.bot_requests SET source_snapshot=NULL
      WHERE user_id=NEW.user_id AND source_document_id=NEW.id AND source_snapshot IS NOT NULL;
  ELSIF TG_RELID='public.memos'::regclass THEN
    UPDATE public.bot_requests SET source_snapshot=NULL
      WHERE user_id=NEW.user_id AND source_snapshot IS NOT NULL AND source_task_id IN
        (SELECT id FROM public.tasks WHERE source_memo_id=NEW.id AND user_id=NEW.user_id);
    -- Keep the deduplication key, but never replay the original body.
    UPDATE public.idempotency_keys SET body=jsonb_build_object('memo',jsonb_build_object(
      'id',NEW.id::text,'memo_text',NEW.protection_label,'protection_label',NEW.protection_label,
      'protection_enabled',true,'locked',true,'status',NEW.status,'created_at',NEW.created_at))::text
      WHERE user_id=NEW.user_id AND path='/api/v1/memos' AND method='POST'
        AND body::jsonb #>> '{memo,id}'=NEW.id::text;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.clear_protected_content_copies() FROM PUBLIC;


DO $security$
DECLARE r text; t text; cols text; grantee text; p text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_review_shares','document_review_comments'] LOOP
    SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
      WHERE attrelid=('public.'||t)::regclass AND attnum>0 AND NOT attisdropped;
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename=t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I',p,t);
    END LOOP;
    FOREACH r IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF r<>'PUBLIC' AND to_regrole(r) IS NULL THEN CONTINUE; END IF;
      grantee:=CASE WHEN r='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r) END;
      EXECUTE format('REVOKE ALL ON public.%I FROM %s',t,grantee);
      EXECUTE format('REVOKE ALL(%s) ON public.%I FROM %s',cols,t,grantee);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %s',t||'_id_seq',grantee);
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_document_review_share(), public.clear_protected_content_copies(), public.anonymize_document_review_author() FROM %s',grantee);
      IF r IN ('PUBLIC','anon','authenticated','service_role') THEN CONTINUE; END IF;
      EXECUTE format('GRANT SELECT ON public.%I TO %I',t,r);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO %I USING(true)',r||'_review_read',t,r);
      IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
        IF t='document_review_shares' THEN
          EXECUTE format('GRANT INSERT(document_id,user_id,share_slug,allow_comments,expires_at), UPDATE(is_active,allow_comments,expires_at,updated_at) ON public.%I TO %I',t,r);
        ELSE
          EXECUTE format('GRANT INSERT(share_id,document_id,section_key,section_excerpt,author_user_id,author_name,body), UPDATE(status,resolved_at), DELETE ON public.%I TO %I',t,r);
          EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO %I USING(true)',r||'_review_delete',t,r);
        END IF;
        EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO %I WITH CHECK(true)',r||'_review_insert',t,r);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO %I USING(true) WITH CHECK(true)',r||'_review_update',t,r);
      END IF;
    END LOOP;
    EXECUTE format($sql$CREATE POLICY review_no_bot_read ON public.%I AS RESTRICTIVE FOR SELECT TO PUBLIC
      USING(current_setting('renote.bot_request_actor',true) IS DISTINCT FROM 'bot')$sql$,t);
  END LOOP;
END $security$;
COMMIT;
