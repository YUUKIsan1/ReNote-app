-- . Run after create-calendar-list-sharing-production.sql.
BEGIN;
ALTER TABLE public.memos
  ADD COLUMN IF NOT EXISTS calendar_list_id bigint,
  ADD COLUMN IF NOT EXISTS calendar_event_id bigint;

DO $migration$
DECLARE r text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.memos'::regclass AND conname='memos_calendar_list_fk') THEN
    ALTER TABLE public.memos ADD CONSTRAINT memos_calendar_list_fk
      FOREIGN KEY (calendar_list_id) REFERENCES public.calendar_lists(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.memos'::regclass AND conname='memos_calendar_event_fk') THEN
    ALTER TABLE public.memos ADD CONSTRAINT memos_calendar_event_fk
      FOREIGN KEY (calendar_event_id) REFERENCES public.calendar_events(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.memos'::regclass AND conname='memos_one_calendar_target') THEN
    ALTER TABLE public.memos ADD CONSTRAINT memos_one_calendar_target
      CHECK (calendar_list_id IS NULL OR calendar_event_id IS NULL);
  END IF;

  -- Only list deletion reassigns a target. SET NULL runs through the FK.
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(calendar_list_id,calendar_event_id), UPDATE(calendar_list_id) ON public.memos TO %I',r);
    END IF;
  END LOOP;
END $migration$;

CREATE INDEX IF NOT EXISTS memos_by_calendar_list ON public.memos (calendar_list_id, created_at DESC, id DESC)
  WHERE calendar_list_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS memos_by_calendar_event ON public.memos (calendar_event_id, created_at DESC, id DESC)
  WHERE calendar_event_id IS NOT NULL;
COMMIT;
