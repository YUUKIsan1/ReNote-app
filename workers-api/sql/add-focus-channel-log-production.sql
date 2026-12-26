-- Apply before the Workers update. Existing sessions have no declaration or note.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.focus_sessions
  ADD COLUMN IF NOT EXISTS intention text,
  ADD COLUMN IF NOT EXISTS completion_note text,
  ADD COLUMN IF NOT EXISTS channel_log_hidden boolean NOT NULL DEFAULT false;

DO $migration$
DECLARE r text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.focus_sessions'::regclass AND conname='focus_sessions_intention_check') THEN
    ALTER TABLE public.focus_sessions ADD CONSTRAINT focus_sessions_intention_check CHECK (char_length(btrim(intention)) BETWEEN 1 AND 60);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.focus_sessions'::regclass AND conname='focus_sessions_completion_note_check') THEN
    ALTER TABLE public.focus_sessions ADD CONSTRAINT focus_sessions_completion_note_check CHECK (char_length(btrim(completion_note)) BETWEEN 1 AND 60);
  END IF;
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(r) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT(intention), UPDATE(intention, completion_note, channel_log_hidden) ON public.focus_sessions TO %I',r);
    END IF;
  END LOOP;
END $migration$;
COMMIT;
