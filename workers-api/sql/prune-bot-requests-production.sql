-- retention. Owner applies this after create-bot-requests-production.sql
-- and create-bot-request-wakeups-production.sql. Applying this file does not
-- enable a flag, secret, or routine.
-- The worker passes the cutoff; the function enforces at least 30 days. Finished rows
-- older than that cutoff are deleted: completed uses completed_at, cancelled
-- uses cancelled_at, and expired uses expires_at. Pending rows are also deleted
-- once their execution deadline is older than the cutoff, without a later
-- browser create. Other pending rows stay, including the exact cutoff boundary.
-- CHECK constraints require the instruction and, once completed, the result
-- fields, so the saved body and result are removed by deleting the row.
-- The writer role has no DELETE on the table. This SECURITY DEFINER function
-- is the only prune path. Wake reservations are removed when they are older
-- than the cutoff and the request is not a retained pending row, and also when the
-- parent row is deleted in this same call. The second case counts a reservation
-- recorded after completion, which ON DELETE CASCADE would otherwise drop
-- without adding it to deleted_wakeups. A missing wake table is skipped so this
-- file can be applied before that table exists.
BEGIN;
CREATE OR REPLACE FUNCTION public.prune_bot_requests(p_cutoff timestamptz)
RETURNS TABLE (deleted_requests bigint, deleted_wakeups bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  request_count bigint := 0;
  wakeup_count bigint := 0;
BEGIN
  IF p_cutoff IS NULL THEN
    RAISE EXCEPTION 'cutoff is required' USING ERRCODE = '22004';
  END IF;
  IF p_cutoff > clock_timestamp() - interval '30 days' THEN
    RAISE EXCEPTION 'cutoff must be at least 30 days old' USING ERRCODE = '22023';
  END IF;
  IF to_regclass('public.bot_requests') IS NULL THEN
    RETURN QUERY SELECT 0::bigint, 0::bigint;
    RETURN;
  END IF;

  IF to_regclass('public.bot_request_wakeups') IS NOT NULL THEN
    EXECUTE $sql$
      WITH removed AS (
        DELETE FROM public.bot_request_wakeups AS w
        WHERE NOT EXISTS (
            SELECT 1 FROM public.bot_requests AS live
            WHERE live.id = w.request_id AND live.state = 'pending' AND live.expires_at >= $1
          )
          AND (
            w.updated_at < $1
            OR EXISTS (
              SELECT 1 FROM public.bot_requests AS due
              WHERE due.id = w.request_id
                AND (
                  (due.state = 'completed' AND due.completed_at < $1)
                  OR (due.state = 'cancelled' AND due.cancelled_at < $1)
                  OR (due.state IN ('pending', 'expired') AND due.expires_at < $1)
                )
            )
          )
        RETURNING 1
      )
      SELECT count(*) FROM removed
    $sql$ INTO wakeup_count USING p_cutoff;
  END IF;

  WITH removed AS (
    DELETE FROM public.bot_requests
    WHERE (state = 'completed' AND completed_at < p_cutoff)
       OR (state = 'cancelled' AND cancelled_at < p_cutoff)
       OR (state IN ('pending', 'expired') AND expires_at < p_cutoff)
    RETURNING 1
  )
  SELECT count(*) INTO request_count FROM removed;

  RETURN QUERY SELECT request_count, wakeup_count;
END;
$$;

DO $$
DECLARE
  api_role text;
BEGIN
  REVOKE ALL ON FUNCTION public.prune_bot_requests(timestamptz) FROM PUBLIC;
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader','renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.prune_bot_requests(timestamptz) FROM %I', api_role);
    END IF;
  END LOOP;
  FOREACH api_role IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(api_role) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.prune_bot_requests(timestamptz) TO %I', api_role);
    END IF;
  END LOOP;
END $$;

-- Fail the apply if the function is missing, a writer cannot execute it, an API
-- role still can, or a writer gained DELETE on the request table.
DO $$
DECLARE
  api_role text;
  writer_role text;
BEGIN
  IF to_regprocedure('public.prune_bot_requests(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'public.prune_bot_requests(timestamptz) is missing';
  END IF;
  IF to_regclass('public.bot_requests') IS NULL THEN
    RAISE EXCEPTION 'public.bot_requests must exist before prune-bot-requests-production.sql';
  END IF;
  FOREACH writer_role IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
    IF to_regrole(writer_role) IS NOT NULL THEN
      IF NOT has_function_privilege(writer_role, 'public.prune_bot_requests(timestamptz)', 'EXECUTE') THEN
        RAISE EXCEPTION 'worker writer % is missing EXECUTE on prune_bot_requests', writer_role;
      END IF;
      IF has_table_privilege(writer_role, 'public.bot_requests', 'DELETE') THEN
        RAISE EXCEPTION 'worker writer % must not have DELETE on bot_requests', writer_role;
      END IF;
    END IF;
  END LOOP;
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role','workers_reader','renote_prod_workers_reader'] LOOP
    IF to_regrole(api_role) IS NOT NULL
       AND has_function_privilege(api_role, 'public.prune_bot_requests(timestamptz)', 'EXECUTE') THEN
      RAISE EXCEPTION 'role % unexpectedly keeps EXECUTE on prune_bot_requests', api_role;
    END IF;
  END LOOP;
END $$;
COMMIT;
