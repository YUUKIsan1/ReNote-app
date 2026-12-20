-- Bot-only trusted public keys. Apply as owner; does not enable Bot OAuth or passkeys.
-- Shared production/staging bootstrap; safe to reapply after generic RLS hardening.
BEGIN;
DO $bootstrap$
DECLARE tab text; r text; columns text; trigger_state "char";
BEGIN
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;
CREATE TABLE IF NOT EXISTS public.bot_passkey_accounts (
  user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  supabase_subject uuid NOT NULL,
  rp_id text NOT NULL CHECK(length(rp_id) BETWEEN 1 AND 253),
  bootstrapped_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS public.bot_passkey_credentials (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  supabase_subject uuid NOT NULL,
  rp_id text NOT NULL CHECK(length(rp_id) BETWEEN 1 AND 253),
  credential_id text NOT NULL UNIQUE CHECK(length(credential_id) BETWEEN 1 AND 1400 AND credential_id ~ '^[A-Za-z0-9_-]+$'),
  public_key bytea NOT NULL CHECK(octet_length(public_key) BETWEEN 1 AND 4096),
  counter bigint NOT NULL CHECK(counter BETWEEN 0 AND 4294967295),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at timestamptz CHECK(revoked_at >= created_at)
);
CREATE INDEX IF NOT EXISTS bot_passkey_credentials_user_id_idx ON public.bot_passkey_credentials(user_id);
  FOREACH tab IN ARRAY ARRAY['bot_passkey_accounts','bot_passkey_credentials'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',tab);
    SELECT string_agg(quote_ident(attname), ', ') INTO columns FROM pg_attribute
      WHERE attrelid = ('public.'||tab)::regclass AND attnum>0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC',columns,tab);
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader',
      'renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',tab,r);
        EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM %I',columns,tab,r);
      END IF;
    END LOOP;
    FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        EXECUTE format('GRANT SELECT ON public.%I TO %I',tab,r);
        IF tab='bot_passkey_accounts' THEN
          EXECUTE format('GRANT INSERT(user_id,supabase_subject,rp_id) ON public.%I TO %I',tab,r);
        ELSE
          EXECUTE format('GRANT INSERT(id,user_id,supabase_subject,rp_id,credential_id,public_key,counter) ON public.%I TO %I',tab,r);
          EXECUTE format('GRANT UPDATE(counter,revoked_at) ON public.%I TO %I',tab,r);
          EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',r||'_passkey_update',tab);
          EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE TO %I USING(revoked_at IS NULL) WITH CHECK(true)',r||'_passkey_update',tab,r);
        END IF;
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',r||'_passkey_allow',tab);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO %I USING(true) WITH CHECK(true)',r||'_passkey_allow',tab,r);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',r||'_passkey_subject',tab);
        EXECUTE format($sql$CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO %I
          USING(supabase_subject::text=current_setting('renote.bot_subject',true)
            AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject))
          WITH CHECK(supabase_subject::text=current_setting('renote.bot_subject',true)
            AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=user_id AND u.supabase_id=supabase_subject))$sql$,r||'_passkey_subject',tab,r);
      END IF;
    END LOOP;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL; -- Missing or already disabled: preserve the original state.
  END CASE;
END $bootstrap$;
COMMIT;
