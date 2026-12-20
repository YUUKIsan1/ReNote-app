-- run as owner BEFORE enabling the Bot OAuth binding. No credentials are stored.
-- Shared production/staging bootstrap; safe to reapply after generic RLS hardening.
BEGIN;
DO $bootstrap$
DECLARE r text; columns text; trigger_state "char";
BEGIN
  -- Generic CREATE TABLE policies also run for CREATE TABLE IF NOT EXISTS.
  -- Suppress only this known trigger; this transaction supplies explicit RLS
  -- and grants. Any failure rolls back both the DDL and trigger state.
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger
    WHERE evtname = 'renote_rls_on_create_table';
  IF FOUND THEN
    ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE;
  END IF;

CREATE TABLE IF NOT EXISTS public.bot_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  supabase_subject uuid NOT NULL,
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 2048),
  client_name text CONSTRAINT bot_connections_client_name_check CHECK
    (client_name IS NULL OR (char_length(client_name) BETWEEN 1 AND 64 AND client_name !~ '[[:cntrl:]]')),
  redirect_host text CONSTRAINT bot_connections_redirect_host_check CHECK
    (redirect_host IS NULL OR (char_length(redirect_host) BETWEEN 1 AND 253
      AND translate(redirect_host,'[]','') ~ '^[a-z0-9.:-]+$')),
  provider_grant_id text NOT NULL UNIQUE CHECK (length(provider_grant_id) BETWEEN 1 AND 256),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 4 AND
    scopes <@ ARRAY['tasks:read','resume:read','documents:draft:create','tasks:status:update']::text[]),
  consent_version integer NOT NULL DEFAULT 1 CHECK (consent_version > 0),
  authorized_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL CHECK (expires_at > authorized_at),
  revoked_at timestamptz CHECK (revoked_at >= authorized_at)
);
CREATE INDEX IF NOT EXISTS bot_connections_user_id_idx ON public.bot_connections(user_id);
ALTER TABLE public.bot_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bot_connections FROM PUBLIC;

  SELECT string_agg(quote_ident(attname), ', ') INTO columns FROM pg_attribute
    WHERE attrelid = 'public.bot_connections'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE ALL (%s) ON TABLE public.bot_connections FROM PUBLIC', columns);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
    'renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.bot_connections FROM %I', r);
      EXECUTE format('REVOKE ALL (%s) ON TABLE public.bot_connections FROM %I', columns, r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON TABLE public.bot_connections TO %I', r);
      EXECUTE format('GRANT INSERT (id,user_id,supabase_subject,client_id,provider_grant_id,scopes,consent_version,expires_at,client_name,redirect_host) ON public.bot_connections TO %I', r);
      EXECUTE format('GRANT UPDATE (revoked_at) ON public.bot_connections TO %I', r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_connections', r || '_bot_allow');
      EXECUTE format('CREATE POLICY %I ON public.bot_connections FOR ALL TO %I USING (true) WITH CHECK (true)', r || '_bot_allow', r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_connections', r || '_bot_subject');
      EXECUTE format($sql$CREATE POLICY %I ON public.bot_connections AS RESTRICTIVE FOR ALL TO %I
        USING (supabase_subject::text = current_setting('renote.bot_subject', true)
          AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = user_id AND u.supabase_id = supabase_subject))
        WITH CHECK (supabase_subject::text = current_setting('renote.bot_subject', true)
          AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = user_id AND u.supabase_id = supabase_subject))$sql$, r || '_bot_subject', r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.bot_connections', r || '_bot_revoke');
      EXECUTE format('CREATE POLICY %I ON public.bot_connections AS RESTRICTIVE FOR UPDATE TO %I USING (revoked_at IS NULL) WITH CHECK (revoked_at IS NOT NULL)', r || '_bot_revoke', r);
    END IF;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL; -- Missing or already disabled: preserve the original state.
  END CASE;
END $bootstrap$;
COMMIT;
