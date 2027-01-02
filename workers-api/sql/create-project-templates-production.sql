-- Apply after add-content-protection-production.sql, before Workers.
BEGIN;
DO $bootstrap$
DECLARE previous_state "char";
BEGIN
  SELECT evtenabled INTO previous_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
  CREATE TABLE IF NOT EXISTS public.project_templates (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    source_project_id bigint UNIQUE REFERENCES public.projects(id) ON DELETE SET NULL,
    public_slug text NOT NULL UNIQUE CHECK (public_slug ~ '^[1-9A-HJ-NP-Za-km-z]{24}$'),
    is_published boolean NOT NULL DEFAULT false,
    clone_count integer NOT NULL DEFAULT 0 CHECK (clone_count >= 0),
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
    description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
    category text CHECK (char_length(category) <= 40),
    tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 5 AND NOT jsonb_path_exists(to_jsonb(tags), '$[*] ? (@ like_regex ".{25}" flag "s")')),
    snapshot jsonb NOT NULL,
    source_document_ids bigint[] NOT NULL DEFAULT '{}',
    published_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT template_snapshot_check CHECK (
      jsonb_typeof(snapshot)='object' AND snapshot ?& ARRAY['tasks','documents','ai_prompts']
      AND snapshot - ARRAY['tasks','documents','ai_prompts']='{}'::jsonb
      AND jsonb_array_length(snapshot->'tasks') <= 50
      AND jsonb_array_length(snapshot->'documents') = cardinality(source_document_ids)
      AND cardinality(source_document_ids) <= 20 AND jsonb_array_length(snapshot->'ai_prompts') <= 10
      AND (NOT is_published OR jsonb_array_length(snapshot->'tasks') + cardinality(source_document_ids)
           + jsonb_array_length(snapshot->'ai_prompts') > 0))
  );
  -- Older snapshots have no task identities. Never infer them from titles or descriptions.
  ALTER TABLE public.project_templates ADD COLUMN IF NOT EXISTS source_task_ids bigint[] NOT NULL DEFAULT '{}'
    CONSTRAINT project_templates_task_ids_check CHECK (cardinality(source_task_ids) <= 50);
  -- Sharing an existing link never implies permission to list it.
  ALTER TABLE public.project_templates ADD COLUMN IF NOT EXISTS is_listed boolean NOT NULL DEFAULT false;
  IF previous_state='O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
  ELSIF previous_state='A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
  ELSIF previous_state='R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
  END IF;
END $bootstrap$;
CREATE INDEX IF NOT EXISTS project_templates_user_idx ON public.project_templates(user_id);
CREATE INDEX IF NOT EXISTS project_templates_gallery_new_idx
  ON public.project_templates(published_at DESC, public_slug DESC) WHERE is_published AND is_listed;
CREATE INDEX IF NOT EXISTS project_templates_gallery_popular_idx
  ON public.project_templates(clone_count DESC, public_slug DESC) WHERE is_published AND is_listed;
ALTER TABLE public.project_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_templates FORCE ROW LEVEL SECURITY;

-- Also withdraw listing consent on automatic unpublish and ON DELETE SET NULL.
CREATE OR REPLACE FUNCTION public.reset_template_listing() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT NEW.is_published OR NEW.source_project_id IS NULL THEN
    NEW.is_listed := false;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reset_template_listing() FROM PUBLIC;
DROP TRIGGER IF EXISTS reset_template_listing ON public.project_templates;
CREATE TRIGGER reset_template_listing BEFORE INSERT OR UPDATE OF is_published,source_project_id,is_listed
  ON public.project_templates FOR EACH ROW EXECUTE FUNCTION public.reset_template_listing();

-- Keep the parallel ID array and document array aligned, even for identical titles.
CREATE OR REPLACE FUNCTION public.remove_protected_template_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
  UPDATE public.project_templates
    SET snapshot=jsonb_set(snapshot,'{documents}',(snapshot->'documents') - (array_position(source_document_ids,NEW.id)-1)),
        source_document_ids=array_remove(source_document_ids,NEW.id),
        is_published=is_published AND (cardinality(source_document_ids)>1 OR
          jsonb_array_length(snapshot->'tasks')>0 OR jsonb_array_length(snapshot->'ai_prompts')>0),
        updated_at=clock_timestamp()
  WHERE user_id=NEW.user_id AND NEW.id=ANY(source_document_ids);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.remove_protected_template_document() FROM PUBLIC;
DROP TRIGGER IF EXISTS remove_protected_template_document ON public.documents;
CREATE TRIGGER remove_protected_template_document AFTER UPDATE OF protection_enabled ON public.documents
  FOR EACH ROW WHEN (NEW.protection_enabled AND NOT OLD.protection_enabled)
  EXECUTE FUNCTION public.remove_protected_template_document();

DO $security$
DECLARE r text; p text; grantee text;
  own constant text := $q$user_id=nullif(current_setting('renote.template_user',true),'')::bigint$q$;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='project_templates' LOOP
    EXECUTE format('DROP POLICY %I ON public.project_templates',p);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
      'renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF r <> 'PUBLIC' AND to_regrole(r) IS NULL THEN CONTINUE; END IF;
    grantee := CASE WHEN r='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r) END;
    EXECUTE format('REVOKE ALL ON public.project_templates FROM %s',grantee);
    EXECUTE format('REVOKE ALL(id,user_id,source_project_id,public_slug,is_published,is_listed,clone_count,title,description,category,tags,snapshot,source_document_ids,source_task_ids,published_at,created_at,updated_at) ON public.project_templates FROM %s',grantee);
    EXECUTE format('REVOKE ALL ON SEQUENCE public.project_templates_id_seq FROM %s',grantee);
    EXECUTE format('REVOKE ALL ON FUNCTION public.remove_protected_template_document() FROM %s',grantee);
    IF r IN ('PUBLIC','anon','authenticated','service_role') THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT ON public.project_templates TO %I',r);
    EXECUTE format('CREATE POLICY %I ON public.project_templates FOR SELECT TO %I USING (is_published OR %s)',r||'_read',r,own);
    IF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
      EXECUTE format('GRANT DELETE, INSERT(user_id,source_project_id,public_slug,title,description,category,tags,snapshot,source_document_ids,source_task_ids,is_published,is_listed,published_at),
        UPDATE(title,description,category,tags,snapshot,source_document_ids,source_task_ids,is_published,is_listed,published_at,updated_at,clone_count)
        ON public.project_templates TO %I',r);
      EXECUTE format('CREATE POLICY %I ON public.project_templates FOR INSERT TO %I WITH CHECK (%s)',r||'_insert',r,own);
      EXECUTE format('CREATE POLICY %I ON public.project_templates FOR DELETE TO %I USING (%s)',r||'_delete',r,own);
      EXECUTE format($q$CREATE POLICY %I ON public.project_templates FOR UPDATE TO %I
        USING (%s OR (is_published AND public_slug=current_setting('renote.clone_slug',true)))$q$,r||'_update',r,own);
    END IF;
  END LOOP;
END $security$;
COMMIT;
