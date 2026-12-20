-- Owner applies on STG first. No data migration or changes to calendar_events.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $bootstrap$
DECLARE trigger_state "char"; t text; r text; cols text;
BEGIN
  -- Install the same policies on fresh and upgraded databases, including multi-FK tables.
  SELECT evtenabled INTO trigger_state FROM pg_event_trigger WHERE evtname='renote_rls_on_create_table';
  IF FOUND THEN ALTER EVENT TRIGGER renote_rls_on_create_table DISABLE; END IF;

-- The owner stays on calendar_lists. One additional seat per list.
CREATE TABLE IF NOT EXISTS public.calendar_list_memberships (
    calendar_list_id bigint NOT NULL REFERENCES public.calendar_lists(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (calendar_list_id, user_id),
    UNIQUE (calendar_list_id)
);
CREATE INDEX IF NOT EXISTS calendar_list_memberships_user_idx ON public.calendar_list_memberships (user_id);

CREATE TABLE IF NOT EXISTS public.calendar_list_invites (
    calendar_list_id bigint PRIMARY KEY REFERENCES public.calendar_lists(id) ON DELETE CASCADE,
    created_by_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

  FOREACH t IN ARRAY ARRAY['calendar_list_memberships','calendar_list_invites'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
      WHERE attrelid=('public.'||t)::regclass AND attnum>0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
    EXECUTE format('REVOKE ALL (%s) ON public.%I FROM PUBLIC',cols,t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
      IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
      EXECUTE format('REVOKE ALL ON public.%I FROM %I',t,r);
      EXECUTE format('REVOKE ALL (%s) ON public.%I FROM %I',cols,t,r);
      IF r IN ('workers_reader','renote_prod_workers_reader') THEN
        EXECUTE format('GRANT SELECT ON public.%I TO %I',t,r);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',r||'_calendar_read',t);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO %I USING(true)',r||'_calendar_read',t,r);
      ELSIF r IN ('renote_workers_writer','renote_prod_workers_writer') THEN
        EXECUTE format('GRANT SELECT, DELETE ON public.%I TO %I',t,r);
        EXECUTE format('GRANT INSERT(calendar_list_id,%s) ON public.%I TO %I',
          CASE WHEN t='calendar_list_memberships' THEN 'user_id' ELSE 'created_by_id,token' END,t,r);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',r||'_calendar_write',t);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO %I USING(true) WITH CHECK(true)',r||'_calendar_write',t,r);
      END IF;
    END LOOP;
    -- Fresh baseline tables were also covered by enable-rls-production.sql.
    EXECUTE format('DROP POLICY IF EXISTS renote_workers_writer_all ON public.%I',t);
    EXECUTE format('DROP POLICY IF EXISTS renote_workers_reader_select ON public.%I',t);
  END LOOP;
  -- Existing calendar writes include meet_candidates even for ordinary events.
  -- The creator's Google writeback stores only the external event id.
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(meet_candidates), UPDATE(meet_candidates,google_event_id) ON public.calendar_events TO %I',r);
    END IF;
  END LOOP;
  CASE trigger_state
    WHEN 'O' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE;
    WHEN 'A' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE ALWAYS;
    WHEN 'R' THEN ALTER EVENT TRIGGER renote_rls_on_create_table ENABLE REPLICA;
    ELSE NULL;
  END CASE;
END $bootstrap$;
COMMIT;
