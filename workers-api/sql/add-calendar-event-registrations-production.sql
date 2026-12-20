BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.calendar_events
    ADD COLUMN IF NOT EXISTS registration_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS public_slug text,
    ADD COLUMN IF NOT EXISTS capacity integer,
    ADD COLUMN IF NOT EXISTS location text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS online_url text NOT NULL DEFAULT '';

DO $migration$
DECLARE trigger_state "char";
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.calendar_events'::regclass AND conname='calendar_events_public_slug_key') THEN
    ALTER TABLE public.calendar_events ADD CONSTRAINT calendar_events_public_slug_key UNIQUE (public_slug);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.calendar_events'::regclass AND conname='calendar_events_capacity_check') THEN
    ALTER TABLE public.calendar_events ADD CONSTRAINT calendar_events_capacity_check CHECK (capacity >= 1);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.calendar_events'::regclass AND conname='calendar_events_online_url_check') THEN
    ALTER TABLE public.calendar_events ADD CONSTRAINT calendar_events_online_url_check CHECK (online_url = '' OR online_url ~ '^https://[^[:space:]]+$');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.calendar_events'::regclass AND conname='calendar_events_public_slug_check') THEN
    ALTER TABLE public.calendar_events ADD CONSTRAINT calendar_events_public_slug_check CHECK (NOT registration_enabled OR public_slug IS NOT NULL);
  END IF;
  -- The event trigger can see multiple DDL entries for an identity table.
  -- Install the narrower policies below and restore the original trigger mode.
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;

CREATE TABLE IF NOT EXISTS public.calendar_event_registrations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    calendar_event_id bigint NOT NULL REFERENCES public.calendar_events(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'canceled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (calendar_event_id, user_id)
);
CREATE INDEX IF NOT EXISTS calendar_event_registered_idx ON public.calendar_event_registrations (calendar_event_id, updated_at)
    WHERE status = 'registered';
CREATE INDEX IF NOT EXISTS calendar_event_registrations_user_idx ON public.calendar_event_registrations (user_id);
ALTER TABLE public.calendar_event_registrations ENABLE ROW LEVEL SECURITY;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $migration$;
DROP POLICY IF EXISTS renote_workers_writer_all ON public.calendar_event_registrations;
DROP POLICY IF EXISTS renote_workers_reader_select ON public.calendar_event_registrations;

-- Explicit grants also replace any broader CREATE TABLE default privileges.
DO $grants$
DECLARE r text; grantee text;
BEGIN
  FOREACH r IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF r <> 'PUBLIC' AND to_regrole(r) IS NULL THEN CONTINUE; END IF;
    grantee := CASE WHEN r='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(r) END;
    EXECUTE format('REVOKE ALL ON public.calendar_event_registrations FROM %s',grantee);
    EXECUTE format('REVOKE ALL (id,calendar_event_id,user_id,status,created_at,updated_at) ON public.calendar_event_registrations FROM %s',grantee);
    EXECUTE format('REVOKE ALL ON SEQUENCE public.calendar_event_registrations_id_seq FROM %s',grantee);
    IF r IN ('workers_reader','renote_prod_workers_reader') THEN
      EXECUTE format('GRANT SELECT ON public.calendar_event_registrations TO %I',r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.calendar_event_registrations',r||'_registration_read');
      EXECUTE format('CREATE POLICY %I ON public.calendar_event_registrations FOR SELECT TO %I USING(true)',r||'_registration_read',r);
      -- Do not let the generic read policy expose unpublished rows to a
      -- reader receiving calendar column access for the first time.
      IF NOT has_table_privilege(r,'public.calendar_events','SELECT') THEN
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.calendar_events',r||'_published_only');
        EXECUTE format('CREATE POLICY %I ON public.calendar_events AS RESTRICTIVE FOR SELECT TO %I USING(registration_enabled)',r||'_published_only',r);
      END IF;
      EXECUTE format('GRANT SELECT(id,user_id,title,description,start_at,end_at,location,capacity,public_slug,registration_enabled) ON public.calendar_events TO %I',r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.calendar_events',r||'_published_events');
      EXECUTE format('CREATE POLICY %I ON public.calendar_events FOR SELECT TO %I USING(registration_enabled)',r||'_published_events',r);
    ELSIF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
      EXECUTE format('GRANT SELECT, DELETE, INSERT(calendar_event_id,user_id), UPDATE(status,updated_at) ON public.calendar_event_registrations TO %I',r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.calendar_event_registrations',r||'_registration_write');
      EXECUTE format('CREATE POLICY %I ON public.calendar_event_registrations FOR ALL TO %I USING(true) WITH CHECK(true)',r||'_registration_write',r);
      EXECUTE format('GRANT UPDATE(registration_enabled,public_slug,capacity,location,online_url) ON public.calendar_events TO %I',r);
    END IF;
  END LOOP;
END $grants$;
COMMIT;
